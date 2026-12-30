import path from 'node:path'
import postcss, {
  type AtRule,
  type ChildNode,
  type Container,
  type Declaration,
  type Root,
  type Rule,
  type Source,
} from 'postcss'
import type { Loaded } from './imports.js'
import {
  ancestors,
  assertSelector,
  assertTopLevel,
  fail,
  isReference,
  unquote,
  VALID_NAME,
  type Warn,
} from './nodes.js'
import {
  canMatchElement,
  findSelectorError,
  hasNesting,
  isCompound,
  isRelative,
  isSpecific,
  plainElement,
  resolveSelector,
  splitPseudoElement,
} from './selectors.js'
import { candidatesOf, type Utilities } from './utilities.js'

type LayerName = 'traits' | 'connections' | 'states'

interface Trait {
  name: string
  node: AtRule
  /** Styles for the adopting element itself. */
  body: ChildNode[]
  /** Named `@slot`s and `@state`s. */
  parts: Map<string, AtRule>
  /** Traits that everyone who adopts this one gets as well. */
  nested: Nested[]
  /** The definition as written, to recognize a file that is imported twice. */
  text: string
}

/** An `@adopt` inside of a `@trait`. */
interface Nested {
  node: AtRule
  /** What contains it, and has the last word about its own properties. */
  container: Container
  /** The slot it is in, if any. */
  slot: string | null
  /** Rules and at-rules between the trait or slot and the `@adopt`. */
  path: (AtRule | Rule)[]
}

interface Condition {
  name: string
  params: string
}

/** Where an `@adopt` or `@connect` was found. */
interface Site {
  node: AtRule
  selectors: string[]
  /** At-rules around the rule, e.g. `@media … { .card { @adopt … } }`. */
  outer: Condition[]
  /** At-rules inside of the rule, e.g. `.card { @media … { @adopt … } }`. */
  inner: Condition[]
  /** What the component sets right next to the at-rule, see `keyOf`. */
  own: Set<string>
  reference: boolean
}

interface Adoption {
  site: Site
  trait: Trait
  bindings: Map<string, string>
}

interface Styles {
  /** Nested rules and at-rules around the declaration. */
  path: string
  decl: Declaration
  /** The utility it comes from. */
  utility: string | null
  /** All properties of that utility. */
  related: string[]
}

/** Selectors that receive the same styles under the same conditions. */
interface Target {
  selector: string
  site: Site
}

const TRAIT_SYNTAX = /^(trait|adopt|connect)$/

/** Utilities that have a say in our warnings. */
export function collectCandidates(roots: Root[]): Set<string> {
  let candidates = new Set<string>()
  for (let root of roots) {
    root.walkAtRules('apply', (node) => {
      let parents = ancestors(node)
      let relevant = parents.some(
        (parent) =>
          (parent.type === 'atrule' && parent.name === 'trait') ||
          (parent.type === 'rule' && (hasAdoption(parent) || styledElements(parent).length > 0)),
      )
      if (relevant) candidatesOf(node.params).forEach((name) => candidates.add(name))
    })
  }
  return candidates
}

function hasAdoption(rule: Rule) {
  return rule.nodes.some((node) => node.type === 'atrule' && TRAIT_SYNTAX.test(node.name))
}

export function expandTraits(
  root: Root,
  { references, layers, unlayered }: Loaded,
  utilities: Utilities,
  warn: Warn,
) {
  let traits = new Map<string, Trait>()
  let adoptions: Adoption[] = []
  let connections: { site: Site; trait: Trait; marked: boolean }[] = []

  // Definitions can come after their use, so collect all of them first.
  let uses: { node: AtRule; reference: boolean }[] = []
  for (let source of [...references, root]) {
    source.walkAtRules(TRAIT_SYNTAX, (node) => {
      if (node.name === 'trait') defineTrait(node, traits)
      else uses.push({ node, reference: source !== root })
    })
  }

  let sorted = sortTraits(traits)

  for (let { node, reference } of uses) {
    let site = readSite(node, reference, utilities)
    if (node.name === 'connect') {
      let [, name, marked] = node.params.trim().match(/^(.*?)(\s+marked)?$/s)!
      connections.push({ site, trait: findTrait(name!, node, traits), marked: Boolean(marked) })
    } else {
      adoptions.push(...readAdoptions(site, traits, utilities))
    }
  }

  let output: Record<LayerName, ChildNode[]> = { traits: [], connections: [], states: [] }
  let conflicts = new ConflictDetector(root, utilities, traits)

  for (let trait of sorted) {
    let own = adoptions.filter((a) => a.trait === trait && !a.site.reference)

    let emit = (layer: LayerName, body: ChildNode[], targets: Target[], source?: Source) => {
      if (!body.some((node) => node.type !== 'comment')) return
      output[layer].push(...buildRules(body, targets, null, source))
      conflicts.add(layer, trait, body, targets)
    }

    emit(
      'traits',
      trait.body,
      own.flatMap(({ site }) => site.selectors.map((selector) => ({ selector, site }))),
      trait.node.source,
    )

    for (let [name, part] of trait.parts) {
      emit(
        part.name === 'slot' ? 'traits' : 'states',
        part.nodes ?? [],
        own.flatMap(({ site, bindings }) => {
          let binding = bindings.get(name)!
          if (binding === 'none') return []
          return resolveBinding(binding, part, site).map((selector) => ({ selector, site }))
        }),
        part.source,
      )
    }
  }

  for (let { site, trait, marked } of connections) {
    if (marked) {
      if (site.reference) continue
      let selector = `[data-trait~='${trait.name}']`
      let anywhere = { ...site, outer: [], inner: [] }
      let targets = [{ selector, site: anywhere }]
      output.connections.push(...buildRules(site.node.nodes ?? [], targets, site, site.node.source))
      continue
    }

    let targets = adoptions
      // A pair that lives entirely in a referenced file is part of that file's output.
      .filter((a) => a.trait === trait && !(site.reference && a.site.reference))
      .flatMap((a) => a.site.selectors.map((selector) => ({ selector, site: a.site })))
    output.connections.push(...buildRules(site.node.nodes ?? [], targets, site, site.node.source))
  }

  conflicts.report(warn)

  // Component styles have to lose against connections and states, and can't as
  // long as they are outside of a layer.
  let moved = new Set(uses.map(({ node, reference }) => (reference ? null : outermost(node))))
  moved.delete(null)
  warnAboutLayers([...references, ...unlayered, root], root, moved as Set<Rule>, utilities, warn)

  for (let rule of moved) {
    if (!rule) continue
    let layer = postcss.atRule({ name: 'layer', params: 'components', source: rule.source })
    rule.replaceWith(layer)
    layer.append(rule)
  }

  root.walkAtRules(TRAIT_SYNTAX, (node) => removeWithEmptyParents(node))

  let used = (Object.keys(output) as LayerName[]).filter((name) => output[name].length > 0)
  for (let name of used) {
    let layer = postcss.atRule({ name: 'layer', params: name, source: output[name][0]!.source })
    layer.append(output[name])
    root.append(layer)
  }

  if (uses.some(({ reference }) => !reference)) {
    insertLayerOrder(root, layers)
  }
}

function defineTrait(node: AtRule, traits: Map<string, Trait>) {
  let name = node.params.trim()
  if (!VALID_NAME.test(name)) fail(node, `Invalid trait name \`${name}\`.`)

  assertTopLevel(node)

  let trait: Trait = {
    name,
    node,
    body: [],
    parts: new Map(),
    nested: [], // Formatting a node makes PostCSS remember its style for the whole file.
    text: node.clone().toString(),
  }
  trait.nested = takeNested(node)

  for (let child of node.nodes ?? []) {
    if (child.type !== 'atrule' || (child.name !== 'slot' && child.name !== 'state')) {
      trait.body.push(child)
      continue
    }

    let part = child.params.trim()
    if (!VALID_NAME.test(part)) fail(child, `Invalid ${child.name} name \`${part}\`.`)
    if (trait.parts.has(part)) fail(child, `\`${part}\` is declared twice in \`@trait ${name}\`.`)
    trait.parts.set(part, child)
  }

  node.walkAtRules(/^(slot|state)$/, (child) => {
    if (child.parent !== node) {
      fail(child, `\`@${child.name}\` has to be directly inside \`@trait\`.`)
    }
  })

  // The same file can be imported more than once.
  let existing = traits.get(name)
  if (!existing) {
    traits.set(name, trait)
  } else if (existing.text !== trait.text) {
    fail(node, `Trait \`${name}\` is defined more than once, with different styles.`)
  }
}

/** Read every `@adopt` in a definition, and remove it from there. */
function takeNested(trait: AtRule): Nested[] {
  let nested: Nested[] = []

  trait.walkAtRules('adopt', (node) => {
    let path = ancestors(node)
    path = path.slice(path.indexOf(trait) + 1)

    let part = path[0]
    let slot: string | null = null
    if (part?.type === 'atrule' && part.name === 'state') {
      fail(
        node,
        '`@adopt` cannot be used inside `@state`. Its styles would not be in the states layer.',
      )
    }
    if (part?.type === 'atrule' && part.name === 'slot') {
      slot = part.params.trim()
      path.shift()
    }
    nested.push({ node, container: node.parent as Container, slot, path })
  })

  for (let { node } of nested) {
    let parent = node.parent as Container
    // Keeps its place in the source for error messages, but not in the output.
    node.remove()
    while (parent !== trait && !parent.nodes?.length && (parent as AtRule).name !== 'slot') {
      let next = parent.parent as Container
      ;(parent as ChildNode).remove()
      parent = next
    }
  }

  return nested
}

function nestedNames({ node }: Nested): string[] {
  return postcss.list.comma(node.params).filter(Boolean)
}

/** In order of definition, but a trait always comes after the ones it adopts. */
function sortTraits(traits: Map<string, Trait>): Trait[] {
  let sorted = new Set<Trait>()

  let visit = (trait: Trait, stack: Trait[]) => {
    if (sorted.has(trait)) return
    for (let nested of trait.nested) {
      for (let name of nestedNames(nested)) {
        let next = findTrait(name, nested.node, traits)
        let start = [...stack, trait].indexOf(next)
        if (start !== -1) {
          let cycle = [...stack, trait].slice(start).concat(next)
          fail(
            nested.node,
            `Traits adopt each other: ${cycle.map((t) => `\`${t.name}\``).join(' → ')}.`,
          )
        }
        visit(next, [...stack, trait])
      }
    }
    sorted.add(trait)
  }

  for (let trait of traits.values()) visit(trait, [])
  return [...sorted]
}

function findTrait(name: string, node: AtRule, traits: Map<string, Trait>): Trait {
  return (
    traits.get(name) ??
    fail(
      node,
      `Unknown trait \`${name}\`. Define it with \`@trait ${name} { … }\`, or load the file that does with \`@import\` or \`@reference\`.`,
    )
  )
}

function outermost(node: AtRule): Rule | null {
  for (let parent of ancestors(node)) {
    if (parent.type === 'rule') return parent
    if (parent.name === 'layer') return null
  }
  return null
}

function readSite(node: AtRule, reference: boolean, utilities: Utilities): Site {
  let selectors: string[] | null = null
  let outer: Condition[] = []
  let inner: Condition[] = []

  for (let parent of ancestors(node)) {
    if (parent.type === 'rule') {
      assertSelector(parent.selector, parent)
      selectors = resolveSelector(parent.selector, selectors)
      continue
    }

    if (['trait', 'utility', 'keyframes', 'custom-variant'].includes(parent.name)) {
      fail(node, `\`@${node.name}\` cannot be used inside \`@${parent.name}\`.`)
    }
    if (isReference(parent)) {
      reference = true
      continue
    }
    if (parent.name === 'layer') continue
    if (parent.name === 'scope' && selectors) {
      fail(
        node,
        `\`@${node.name}\` cannot be used in a nested \`@scope\`. Put the rule inside of \`@scope\` instead.`,
      )
    }

    let condition = { name: parent.name, params: parent.params }
    if (selectors) inner.push(condition)
    else outer.push(condition)
  }

  if (!selectors) fail(node, `\`@${node.name}\` must be used inside a style rule.`)

  let own = keysOf(node.parent!, utilities)

  return { node, selectors, outer, inner, own, reference }
}

/** All adoptions of an `@adopt`, including those by the traits it names. */
function readAdoptions(
  site: Site,
  traits: Map<string, Trait>,
  utilities: Utilities,
  node = site.node,
): Adoption[] {
  let names = postcss.list.comma(node.params).filter(Boolean)
  if (names.length === 0) fail(node, '`@adopt` needs a trait name.')
  if (node.nodes?.length && names.length > 1) {
    fail(node, '`@adopt` can only bind slots and states of one trait at a time.')
  }

  return names.flatMap((name) => {
    let trait = findTrait(name, node, traits)
    let bindings = new Map<string, string>()

    for (let child of node.nodes ?? []) {
      if (child.type === 'comment') continue
      if (child.type !== 'decl') {
        fail(child, '`@adopt` can only contain bindings, e.g. `heading: .card__header;`.')
      }
      if (!trait.parts.has(child.prop)) {
        fail(child, `Trait \`${name}\` has no slot or state named \`${child.prop}\`.`)
      }
      if (bindings.has(child.prop)) fail(child, `\`@adopt ${name}\` binds \`${child.prop}\` twice.`)
      let binding = unquote(child.value)
      assertSelector(binding, child)
      bindings.set(child.prop, binding)
    }

    let missing = [...trait.parts.keys()].filter((part) => !bindings.has(part))
    if (missing.length > 0) {
      fail(
        node,
        `\`@adopt ${name}\` does not bind ${missing.map((m) => `\`${m}\``).join(', ')}. Use \`${missing[0]}: none;\` if the component doesn't have it.`,
      )
    }

    // `@variant hover` would apply to the slot, instead of the component.
    if (bindings.size > 0 && site.inner.some((condition) => condition.name === 'variant')) {
      fail(node, `\`@adopt ${name}\` binds slots or states, and can't be used inside \`@variant\`.`)
    }

    let adoptions: Adoption[] = [{ site, trait, bindings }]

    for (let nested of trait.nested) {
      let { selectors } = site
      let inner = [...site.inner]

      if (nested.slot !== null) {
        let binding = bindings.get(nested.slot)!
        if (binding === 'none') continue
        selectors = resolveBinding(binding, trait.parts.get(nested.slot)!, site)
      }
      for (let parent of nested.path) {
        if (parent.type === 'rule') selectors = resolveSelector(parent.selector, selectors)
        else inner.push({ name: parent.name, params: parent.params })
      }

      let own = keysOf(nested.container, utilities)
      if (nested.slot === null && nested.path.length === 0) site.own.forEach((key) => own.add(key))

      let inside = { ...site, node: nested.node, selectors, inner, own }
      adoptions.push(...readAdoptions(inside, traits, utilities))
    }

    return adoptions
  })
}

function resolveBinding(binding: string, part: AtRule, site: Site): string[] {
  let name = part.params.trim()
  return postcss.list.comma(binding).flatMap((selector) => {
    if (isRelative(selector)) selector = `& ${selector}`

    if (!isSpecific(selector)) {
      let suggestion = /^[[:]/.test(selector) ? `&${selector}` : `& ${selector}`
      fail(
        site.node,
        `\`${name}: ${selector}\` would match elements outside of \`${site.selectors.join(', ')}\`. Use \`${suggestion}\` instead.`,
      )
    }

    if (part.name === 'state' && !hasNesting(selector)) {
      let suggestion = isCompound(selector) ? `&${selector}` : '.theme-dark &'
      fail(
        site.node,
        `\`${name}: ${selector}\` is not tied to \`${site.selectors.join(', ')}\`, and would match every \`${selector}\` on the page. A state needs \`&\` for the component, e.g. \`${suggestion}\`.`,
      )
    }

    return selector.includes('&') ? resolveSelector(selector, site.selectors) : [selector]
  })
}

function buildRules(
  body: ChildNode[],
  targets: Target[],
  parent: Site | null,
  source: Source | undefined,
): ChildNode[] {
  interface Group {
    outer: Condition[]
    inner: Condition[]
    pseudo: string
    selectors: Set<string>
  }
  let groups = new Map<string, Group>()

  for (let { selector, site } of targets) {
    let outer = [...site.outer, ...(parent?.outer ?? [])]
    let inner = [...site.inner, ...(parent?.inner ?? [])]
    let [base, pseudo] = splitPseudoElement(selector)
    let key = JSON.stringify([outer, inner, pseudo])

    let group = groups.get(key)
    if (!group) groups.set(key, (group = { outer, inner, pseudo, selectors: new Set() }))
    group.selectors.add(base)
  }

  // Unconditional styles go first, so the ones for a media query can win.
  let isConditional = (group: Group) => Number(group.outer.length + group.inner.length > 0)
  let sorted = [...groups.values()].sort((a, z) => isConditional(a) - isConditional(z))

  return sorted.map(({ outer, inner, pseudo, selectors }) => {
    let subject = `:where(${[...selectors].join(', ')})${pseudo}`
    let selector = parent ? parent.selectors.map((p) => `${p} > ${subject}`).join(', ') : subject

    let nodes = body.map((node) => node.clone())
    let rule: ChildNode = postcss.rule({ selector, source })
    ;(rule as Rule).append(wrap(nodes, inner, source))
    return wrap([rule], outer, source)[0]!
  })
}

function wrap(nodes: ChildNode[], conditions: Condition[], source: Source | undefined) {
  return conditions.reduceRight((nodes, { name, params }) => {
    let node = postcss.atRule({ name, params, source })
    node.append(nodes)
    return [node as ChildNode]
  }, nodes)
}

function removeWithEmptyParents(node: ChildNode) {
  let parent = node.parent as Container | undefined
  node.remove()
  if (!parent || parent.type === 'root' || parent.nodes?.length) return

  // An empty layer still has a position in the layer order. The components
  // layer is part of the order we generate.
  let { name, params } = parent as AtRule
  if (name === 'layer' && params !== 'components') return
  removeWithEmptyParents(parent as ChildNode)
}

function insertLayerOrder(root: Root, existing: string[]) {
  let order = [...existing]

  let insert = (name: string, index: number) => {
    if (!order.includes(name)) order.splice(index, 0, name)
  }

  let utilities = order.indexOf('utilities')
  insert('components', utilities === -1 ? order.length : utilities)
  insert('traits', order.indexOf('components'))
  insert('connections', order.indexOf('components') + 1)
  insert('states', order.indexOf('connections') + 1)

  let layer = postcss.atRule({ name: 'layer', params: order.join(', '), source: root.source })
  let charset = root.nodes.find((node) => node.type === 'atrule' && node.name === 'charset')
  if (charset) charset.after(layer)
  else root.prepend(layer)
}

/** Elements that a rule outside of any layer styles by their tag alone. */
function styledElements(rule: Rule): string[] {
  let parents = ancestors(rule)
  let applies = parents.every(
    (parent) => parent.type === 'atrule' && /^(media|supports|container)$/.test(parent.name),
  )
  if (!applies || parents.some((parent) => isReference(parent as AtRule))) return []

  return postcss.list.comma(rule.selector).flatMap((selector) => {
    if (findSelectorError(selector)) return []
    let element = plainElement(selector)
    // A component is hardly ever the page itself.
    return element && !['html', 'body'].includes(element) ? [element] : []
  })
}

/**
 * `.button` beats `button`, until it moves to a layer and `button` doesn't.
 * Nothing in the output looks wrong then, so point it out.
 */
function warnAboutLayers(
  roots: Root[],
  root: Root,
  moved: Set<Rule>,
  utilities: Utilities,
  warn: Warn,
) {
  if (moved.size === 0) return

  let components = [...moved].map((rule) => ({
    selectors: postcss.list.comma(rule.selector),
    styles: flatten(rule.nodes, utilities).filter(({ path }) => path === ''),
  }))

  for (let source of roots) {
    source.walkRules((rule) => {
      let elements = styledElements(rule)
      if (elements.length === 0) return
      let styles = flatten(rule.nodes, utilities).filter(({ path }) => path === '')

      let losers = new Set<string>()
      let props = new Set<string>()
      for (let component of components) {
        let selectors = component.selectors.filter((selector) =>
          elements.some((element) => canMatchElement(selector, element)),
        )
        if (selectors.length === 0) continue

        for (let { decl } of styles) {
          if (decl.prop.startsWith('--')) continue
          if (!component.styles.some((own) => overlaps(own.decl, decl))) continue
          props.add(decl.prop)
          selectors.forEach((selector) => losers.add(selector))
        }
      }
      if (losers.size === 0) return

      let names = [...losers].map((selector) => `\`${selector}\``)
      if (names.length > 3) names.splice(3, Infinity, `${names.length - 3} more`)
      warn(
        [
          `\`${rule.selector}\`${location(rule, root)} is outside of any layer, and now beats`,
          `${names.join(', ')} on the same element: ${[...props].map((p) => `\`${p}\``).join(', ')}.`,
          'Rules with `@adopt` or `@connect` move to `@layer components`.',
          `Put \`${rule.selector}\` in \`@layer base\`.`,
        ].join(' '),
        rule,
      )
    })
  }
}

/** Whether two declarations set the same thing, or one is a shorthand of the other. */
function overlaps(a: Declaration, b: Declaration) {
  if (a.prop === b.prop) return !isSameValue(a, b)
  let [short, long] = a.prop.length < b.prop.length ? [a.prop, b.prop] : [b.prop, a.prop]
  if (short === 'border' && /radius|collapse|spacing/.test(long)) return false
  return long.startsWith(`${short}-`)
}

/** Finds traits that set the same property on the same element. */
class ConflictDetector {
  private seen = new Map<string, { trait: Trait; style: Styles }>()
  private found = new Map<
    string,
    { a: Trait; b: Trait; first: Styles; second: Styles; selectors: Set<string> }
  >()

  constructor(
    private root: Root,
    private utilities: Utilities,
    private traits: Map<string, Trait>,
  ) {}

  add(layer: LayerName, trait: Trait, body: ChildNode[], targets: Target[]) {
    let styles = flatten(body, this.utilities)

    for (let { selector, site } of targets) {
      for (let style of styles) {
        let { path, decl, utility } = style

        let isInternal = this.utilities.internal.has(decl.prop)

        // The component has the last word, there is nothing to resolve.
        if (layer === 'traits') {
          if (site.own.has(keyOf(path, decl.prop))) continue
          if (isInternal && style.related.some((prop) => site.own.has(keyOf(path, prop)))) continue
        }

        // `box-shadow: var(--tw-shadow), …` is the same for every shadow. The
        // difference is in the variable, and that's a declaration as well.
        if (utility && !isInternal && this.isDeferred(decl)) continue

        let key = JSON.stringify([layer, site.outer, site.inner, selector, path, decl.prop])
        let previous = this.seen.get(key)

        if (previous && previous.trait !== trait && !isSameValue(previous.style.decl, decl)) {
          let first = previous.style
          let important = Boolean(first.decl.important && !decl.important)

          // A trait may change what it adopts.
          if (important || !this.adopts(trait, previous.trait)) {
            // One utility can set several properties, but it's a single conflict.
            let topic = first.utility && utility ? `${first.utility} ${utility}` : decl.prop
            let id = [previous.trait.name, trait.name, layer, path, topic].join('\0')
            let conflict = this.found.get(id) ?? {
              a: previous.trait,
              b: trait,
              first,
              second: style,
              selectors: new Set<string>(),
            }
            conflict.selectors.add(selector)
            this.found.set(id, conflict)
          }
        }

        if (!previous || !previous.style.decl.important || decl.important) {
          this.seen.set(key, { trait, style })
        }
      }
    }
  }

  private isDeferred({ value }: Declaration): boolean {
    let variables = value.match(/(?<=var\()\s*--[\w-]+/g) ?? []
    return variables.some((name) => this.utilities.internal.has(name.trim()))
  }

  private adopts(trait: Trait, other: Trait): boolean {
    return trait.nested
      .flatMap(nestedNames)
      .some((name) => name === other.name || this.adopts(this.traits.get(name)!, other))
  }

  report(warn: Warn) {
    for (let { a, b, first, second, selectors } of this.found.values()) {
      let important = Boolean(first.decl.important && !second.decl.important)
      let describe = (trait: Trait, { decl, utility }: Styles) =>
        utility
          ? `\`${trait.name}\` applies \`${utility}\`${location(trait.node, this.root)}`
          : `\`${trait.name}\` sets \`${decl.prop}: ${decl.value}\`${location(decl, this.root)}`

      let prop = first.decl.prop
      if (this.utilities.internal.has(prop))
        prop = first.related.find((p) => !p.startsWith('--')) ?? prop

      warn(
        [
          `Conflicting traits on ${[...selectors].map((s) => `\`${s}\``).join(', ')}:`,
          `${describe(a, first)}, ${describe(b, second)}.`,
          important
            ? `\`${a.name}\` wins because it is \`!important\`.`
            : `\`${b.name}\` wins because it is defined last.`,
          `Set \`${prop}\` on the component to decide yourself.`,
        ].join(' '),
        second.utility ? b.node : second.decl,
      )
    }
  }
}

function location(node: ChildNode, root: Root) {
  let file = node.source?.input.file
  if (!file || !node.source?.start) return ''
  let base = path.dirname(root.source?.input.file ?? file)
  return ` (${path.relative(base, file)}:${node.source.start.line})`
}

function isSameValue(a: Declaration, b: Declaration) {
  return a.value === b.value && Boolean(a.important) === Boolean(b.important)
}

function keyOf(path: string, prop: string) {
  return `${path}\0${prop}`
}

function keysOf(container: Container, utilities: Utilities): Set<string> {
  let styles = flatten(container.nodes ?? [], utilities)
  return new Set(styles.map(({ path, decl }) => keyOf(path, decl.prop)))
}

/** All declarations, including those of the utilities in `@apply`. */
function flatten(nodes: ChildNode[], utilities: Utilities, path = ''): Styles[] {
  return nodes.flatMap((node): Styles[] => {
    if (node.type === 'decl') return [{ path, decl: node, utility: null, related: [] }]
    if (node.type === 'rule') return flatten(node.nodes, utilities, `${path}{${node.selector}`)
    if (node.type !== 'atrule') return []
    if (node.name !== 'apply') {
      return flatten(node.nodes ?? [], utilities, `${path}{@${node.name} ${node.params}`)
    }

    return candidatesOf(node.params).flatMap((utility) => {
      let styles = flatten(utilities.styles.get(utility) ?? [], utilities, path)
      return styles.map((style) => {
        let related = styles.filter((s) => s.path === style.path).map(({ decl }) => decl.prop)
        return { ...style, utility, related }
      })
    })
  })
}
