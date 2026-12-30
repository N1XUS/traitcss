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
import { isRelative, isSpecific, resolveSelector, splitPseudoElement } from './selectors.js'

type LayerName = 'traits' | 'connections' | 'states'

interface Trait {
  name: string
  node: AtRule
  /** Styles for the adopting element itself. */
  body: ChildNode[]
  /** Named `@slot`s and `@state`s. */
  parts: Map<string, AtRule>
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
  /** Properties the component sets right next to the at-rule. */
  own: Set<string>
  reference: boolean
}

interface Adoption {
  site: Site
  trait: Trait
  bindings: Map<string, string>
}

/** Selectors that receive the same styles under the same conditions. */
interface Target {
  selector: string
  site: Site
}

const TRAIT_SYNTAX = /^(trait|adopt|connect)$/

export function expandTraits(root: Root, { references, layers }: Loaded, warn: Warn) {
  let traits = new Map<string, Trait>()
  let adoptions: Adoption[] = []
  let connections: { site: Site; trait: Trait }[] = []

  // Definitions can come after their use, so collect all of them first.
  let uses: { node: AtRule; reference: boolean }[] = []
  for (let source of [...references, root]) {
    source.walkAtRules(TRAIT_SYNTAX, (node) => {
      if (node.name === 'trait') defineTrait(node, traits)
      else uses.push({ node, reference: source !== root })
    })
  }

  for (let { node, reference } of uses) {
    let site = readSite(node, reference)
    if (node.name === 'connect') {
      connections.push({ site, trait: findTrait(node.params.trim(), node, traits) })
    } else {
      adoptions.push(...readAdoptions(site, traits))
    }
  }

  let output: Record<LayerName, ChildNode[]> = { traits: [], connections: [], states: [] }
  let conflicts = new ConflictDetector(root)

  for (let trait of traits.values()) {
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
          return resolveBinding(binding, name, site).map((selector) => ({ selector, site }))
        }),
        part.source,
      )
    }
  }

  for (let { site, trait } of connections) {
    let targets = adoptions
      // A pair that lives entirely in a referenced file is part of that file's output.
      .filter((a) => a.trait === trait && !(site.reference && a.site.reference))
      .flatMap((a) => a.site.selectors.map((selector) => ({ selector, site: a.site })))
    output.connections.push(...buildRules(site.node.nodes ?? [], targets, site, site.node.source))
  }

  conflicts.report(warn)

  // Component styles have to lose against connections and states, and can't as
  // long as they are outside of a layer.
  for (let rule of new Set(
    uses.map(({ node, reference }) => (reference ? null : outermost(node))),
  )) {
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

  let trait: Trait = { name, node, body: [], parts: new Map() }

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
  } else if (existing.node.toString() !== node.toString()) {
    fail(node, `Trait \`${name}\` is defined more than once, with different styles.`)
  }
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

function readSite(node: AtRule, reference: boolean): Site {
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

  let own = new Set<string>()
  for (let sibling of node.parent!.nodes) {
    if (sibling.type === 'decl') own.add(sibling.prop)
  }

  return { node, selectors, outer, inner, own, reference }
}

function readAdoptions(site: Site, traits: Map<string, Trait>): Adoption[] {
  let { node } = site
  let names = postcss.list.comma(node.params).filter(Boolean)
  if (names.length === 0) fail(node, '`@adopt` needs a trait name.')
  if (node.nodes?.length && names.length > 1) {
    fail(node, '`@adopt` can only bind slots and states of one trait at a time.')
  }

  return names.map((name) => {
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

    return { site, trait, bindings }
  })
}

function resolveBinding(binding: string, name: string, site: Site): string[] {
  return postcss.list.comma(binding).flatMap((selector) => {
    if (isRelative(selector)) selector = `& ${selector}`

    if (!isSpecific(selector)) {
      let suggestion = /^[[:]/.test(selector) ? `&${selector}` : `& ${selector}`
      fail(
        site.node,
        `\`${name}: ${selector}\` would match elements outside of \`${site.selectors.join(', ')}\`. Use \`${suggestion}\` instead.`,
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

/** Finds traits that set the same property on the same element. */
class ConflictDetector {
  private seen = new Map<string, { trait: Trait; decl: Declaration }>()
  private found = new Map<
    string,
    { a: Trait; b: Trait; first: Declaration; second: Declaration; selectors: Set<string> }
  >()

  constructor(private root: Root) {}

  add(layer: LayerName, trait: Trait, body: ChildNode[], targets: Target[]) {
    let decls = flatten(body)

    for (let { selector, site } of targets) {
      for (let { path, decl } of decls) {
        // The component has the last word, there is nothing to resolve.
        if (layer === 'traits' && path === '' && site.own.has(decl.prop)) continue

        let key = JSON.stringify([layer, site.outer, site.inner, selector, path, decl.prop])
        let previous = this.seen.get(key)

        if (previous && previous.trait !== trait && !isSameValue(previous.decl, decl)) {
          let id = [previous.trait.name, trait.name, layer, path, decl.prop].join('\0')
          let conflict = this.found.get(id) ?? {
            a: previous.trait,
            b: trait,
            first: previous.decl,
            second: decl,
            selectors: new Set<string>(),
          }
          conflict.selectors.add(selector)
          this.found.set(id, conflict)
        }

        if (!previous || !previous.decl.important || decl.important) {
          this.seen.set(key, { trait, decl })
        }
      }
    }
  }

  report(warn: Warn) {
    for (let { a, b, first, second, selectors } of this.found.values()) {
      let important = Boolean(first.important && !second.important)
      let describe = (trait: Trait, decl: Declaration) =>
        `\`${trait.name}\` sets \`${decl.prop}: ${decl.value}\`${this.location(decl)}`

      warn(
        [
          `Conflicting traits on ${[...selectors].map((s) => `\`${s}\``).join(', ')}:`,
          `${describe(a, first)}, ${describe(b, second)}.`,
          important
            ? `\`${a.name}\` wins because it is \`!important\`.`
            : `\`${b.name}\` wins because it is defined last.`,
          `Set \`${first.prop}\` on the component to decide yourself.`,
        ].join(' '),
        second,
      )
    }
  }

  private location(node: ChildNode) {
    let file = node.source?.input.file
    if (!file || !node.source?.start) return ''
    let base = path.dirname(this.root.source?.input.file ?? file)
    return ` (${path.relative(base, file)}:${node.source.start.line})`
  }
}

function isSameValue(a: Declaration, b: Declaration) {
  return a.value === b.value && Boolean(a.important) === Boolean(b.important)
}

function flatten(nodes: ChildNode[], path = ''): { path: string; decl: Declaration }[] {
  return nodes.flatMap((node) => {
    if (node.type === 'decl') return [{ path, decl: node }]
    if (node.type === 'rule') return flatten(node.nodes, `${path}{${node.selector}`)
    if (node.type === 'atrule') {
      return flatten(node.nodes ?? [], `${path}{@${node.name} ${node.params}`)
    }
    return []
  })
}
