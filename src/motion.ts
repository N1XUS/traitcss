import postcss, {
  type AtRule,
  type ChildNode,
  type Container,
  type Declaration,
  type Root,
  type Source,
} from 'postcss'
import {
  ancestors,
  assertTopLevel,
  fail,
  isReference,
  unquote,
  VALID_NAME,
  type Warn,
} from './nodes.js'
import { splitPseudoElement } from './selectors.js'
import { createSpring } from './spring.js'

// Everything Tailwind's `transition` animates, split by what people who prefer
// reduced motion still want to see.
const FADES =
  'color, background-color, border-color, outline-color, text-decoration-color, fill, stroke, opacity, box-shadow, filter, -webkit-backdrop-filter, backdrop-filter'
const MOVEMENT = 'transform, translate, scale, rotate'

/** Keeps a closed dialog around until its exit is over. Needs `allow-discrete`. */
const PRESENCE = 'display, overlay'

const FADE_UTILITY =
  /^(opacity|bg|text|border|outline|ring|inset-ring|shadow|inset-shadow|fill|stroke|accent|caret|decoration|blur|brightness|contrast|grayscale|saturate|sepia|hue-rotate|invert|drop-shadow|backdrop)(-|$)/
const FADE_PROPERTY = /^(opacity|color|filter|backdrop-filter|fill|stroke|box-shadow)$|-color$/

/** Utilities and properties that make the browser redo the layout on every frame. */
const SLOW_UTILITY =
  /^(w|h|size|[mp][trblxyse]?|(min|max)-[wh]|(min-|max-)?(block|inline)(?!-(block|flex|grid|table))|top|right|bottom|left|start|end|inset(?!-(ring|shadow))|gap|gap-[xy]|space-[xy]|basis)-/
const SLOW_PROPERTY =
  /^((min-|max-)?(width|height|(block|inline)-size)|(margin|padding|inset)(-.+)?|top|right|bottom|left|gap|(row|column)-gap|flex-basis|grid-template-(rows|columns))$/

// `:is()` ignores the part a browser doesn't know, like `:popover-open`.
const CLOSED = '&:is(dialog:not([open], [popover]), [popover]:not(:popover-open, [open]))'

const PSEUDO_ELEMENT_VARIANT =
  /(^|:)(before|after|backdrop|placeholder|file|marker|selection|first-line|first-letter|details-content):/

const CLOSED_WEAK = CLOSED.replace(':is(', ':where(')

const OPTIONS = ['enter', 'exit', 'interrupt', 'drag', 'snap', 'layout']

/** `0`, a number with a unit, or a function. */
const LENGTH = /^([-+]?0|[-+]?\d*\.?\d+(%|[a-z]+)|-?[a-z-]*\(.*\))$/i

/**
 * What makes a closed dialog disappear or move: changes at the end of the exit.
 * A modal dialog loses its position and size limits when it closes.
 */
const HELD =
  'display, overlay, visibility, clip-path, position, inset, max-width, max-height, overflow'

const EASING = 'var(--tw-ease, cubic-bezier(0.4, 0, 0.2, 1))'

// Only Chrome can delay `display: none` on dialogs and popovers. In the others a
// closed one stays rendered, and is hidden in a way that doesn't break focus:
// Safari looks at the old styles to decide if something can be focused, so its
// content has to be `display: none`. Firefox can't delay that for content either.
const DELAYS_DISPLAY = '(overlay: auto)'
const STAYS_RENDERED = '(transition-behavior: allow-discrete) and (not (overlay: auto))'
const FIREFOX = `${STAYS_RENDERED} and (-moz-orient: inline)`
const SAFARI = `${STAYS_RENDERED} and (not (-moz-orient: inline))`

export type Springs = Map<string, { duration: number; bounce: number }>

/**
 * Turn `@spring` into theme values, so Tailwind CSS has utilities for it.
 * Returns their options by name.
 */
export function expandSprings(root: Root, references: Root[]): Springs {
  let result: Springs = new Map()
  let springs = new Map<string, { node: AtRule; reference: boolean }>()

  for (let source of [root, ...references]) {
    source.walkAtRules('spring', (node) => {
      let name = node.params.trim()
      if (!VALID_NAME.test(name)) fail(node, `Invalid spring name \`${name}\`.`)
      assertTopLevel(node)

      let reference = source !== root || ancestors(node).some((n) => 'name' in n && isReference(n))
      let existing = springs.get(name)
      if (existing && existing.node.toString() !== node.toString()) {
        fail(node, `Spring \`${name}\` is defined more than once, with different options.`)
      }
      if (!existing || (existing.reference && !reference)) springs.set(name, { node, reference })
    })
  }

  for (let [name, { node, reference }] of springs) {
    let { duration, bounce } = readSpring(name, node)
    result.set(name, { duration, bounce })
    let { easing, settle } = createSpring(duration, bounce)
    let { source } = node

    let theme = postcss.atRule({ name: 'theme', params: reference ? 'reference' : '', source })
    theme.append(
      { prop: `--ease-${name}`, value: easing, source },
      { prop: `--transition-duration-${name}`, value: `${settle}ms`, source },
    )

    // Added to the `ease-*` utility that the theme value creates. It has to win
    // against `transition-transform`, wherever that is.
    let utility = postcss.atRule({ name: 'utility', params: `ease-${name}`, source })
    let reduced = media('reduce', source)
    let properties = `${FADES}, ${PRESENCE}`
    reduced.append({ prop: 'transition-property', value: properties, important: true, source })
    // Tells the runtime what to continue an interrupted transition with.
    utility.append(reduced, { prop: '--motion-spring', value: `${duration} ${bounce}`, source })

    root.append(theme, utility)
  }

  root.walkAtRules('spring', (node) => {
    node.remove()
  })
  if ([...springs.values()].some(({ reference }) => !reference)) register(root, '--motion-spring')
  return result
}

function readSpring(name: string, node: AtRule) {
  let duration: number | null = null
  let bounce = 0

  for (let child of node.nodes ?? []) {
    if (child.type === 'comment') continue
    if (child.type !== 'decl') fail(child, '`@spring` can only contain `duration` and `bounce`.')

    if (child.prop === 'duration') {
      let [, value, unit] = child.value.match(/^(\d*\.?\d+)(ms|s)$/) ?? []
      duration = Number(value) * (unit === 's' ? 1000 : 1)
      if (!(duration > 0)) fail(child, '`duration` has to be a time, e.g. `300ms`.')
    } else if (child.prop === 'bounce') {
      bounce = Number(child.value)
      if (!(bounce >= 0 && bounce < 1)) {
        fail(child, '`bounce` has to be a number from 0 up to, but not including, 1.')
      }
    } else {
      fail(child, `\`@spring\` has no option named \`${child.prop}\`.`)
    }
  }

  if (duration === null) fail(node, `\`@spring ${name}\` needs a \`duration\`.`)
  return { duration, bounce }
}

/**
 * Replace `@motion` with nested CSS. Runs before traits are expanded, so it
 * doesn't matter whether a component or a trait contains it.
 */
export function expandMotion(root: Root, springs: Springs, warn: Warn | null) {
  if (warn) checkTransitions(root, warn)

  let nodes: AtRule[] = []
  root.walkAtRules('motion', (node) => {
    nodes.push(node)
  })

  let interrupts = false
  let drags = false
  let glides = false
  let containers = new Set<Container>()
  for (let node of nodes) {
    let container = node.parent as Container
    if (containers.has(container)) fail(node, 'There can be only one `@motion` per rule.')
    containers.add(container)

    let { enter, exit, interrupt, drag, snap, layout } = readMotion(node, springs)
    if (warn) {
      let slow = [...(enter ?? []), ...(exit ?? [])].filter((u) => SLOW_UTILITY.test(baseName(u)))
      if (slow.length > 0) warnSlow(slow, 'is not animated by `@motion`', node, warn)
    }

    let { source } = node
    let easing = findEasing(container)
    node.remove()

    if (interrupt) {
      container.append({ prop: '--motion-interrupt', value: 'carry', source })
      interrupts = true
    }
    if (drag && snap) {
      container.append(
        { prop: '--motion-drag', value: drag, source },
        { prop: '--motion-snap', value: snap, source },
      )
      // Touch has to scroll as usual without JS. The runtime can't set this: iOS
      // ignores a later change where text is already painted.
      let off = postcss.atRule({ name: 'media', params: '(scripting: none)', source })
      off.append({ prop: 'touch-action', value: 'auto', source })
      let pan = drag === 'x' ? 'pan-y' : 'pan-x'
      container.prepend({ prop: 'touch-action', value: `${pan} pinch-zoom`, source }, off)
      drags = true
    }
    if (layout) {
      let value = `${layout.duration} ${layout.bounce}`
      container.append({ prop: '--motion-layout', value, source })
      glides = true
    }
    if (!enter && !exit) continue

    // Defaults go first, so the component can have its own duration and easing.
    container.prepend(
      { prop: 'transition-duration', value: 'var(--tw-duration, 150ms)', source },
      {
        prop: 'transition-timing-function',
        value: EASING,
        source,
      },
    )

    // The rest goes last, or `transition-transform` would turn off the fade.
    // Without an exit, `display` would only keep a closed dialog around.
    let properties = `${FADES}, ${MOVEMENT}`
    if (exit) properties += `, ${PRESENCE}`
    container.append({ prop: 'transition-property', value: properties, source })
    if (exit) container.append({ prop: 'transition-behavior', value: 'allow-discrete', source })

    if (enter) {
      let start = () => postcss.atRule({ name: 'starting-style', params: '', source })
      container.append(applyMotion(enter, start, source))
    }
    if (exit) {
      let closed = () => postcss.rule({ selector: CLOSED, source })
      container.append(applyMotion(exit, closed, source), holdUntilEnd(exit, easing, source))
      // In the lowest layer, so that any `display` of the component wins.
      let base = postcss.atRule({ name: 'layer', params: 'base', source })
      base.append(supports(STAYS_RENDERED, closedRule({ display: 'block' }, source, CLOSED_WEAK)))
      container.append(base)
      container.append(keepRendered(enter ?? [], exit, easing, source))
    }
  }

  if (interrupts) register(root, '--motion-interrupt')
  if (glides) {
    register(root, '--motion-layout')
    // Set by the runtime.
    register(root, '--motion-move', '<transform-list>', 'translate(0px)')
  }
  if (drags) {
    register(root, '--motion-drag')
    // With a type, the browser turns units like `rem` into pixels.
    register(root, '--motion-snap', '<length-percentage>+', '0px')
  }
}

/** Keep a closing element in place, and visible, until its exit is over. */
function holdUntilEnd(exit: string[], easing: string, source: Source | undefined) {
  let nodes: ChildNode[] = [
    closedRule(
      { ...createTransition([], easing), 'transition-behavior': 'allow-discrete' },
      source,
    ),
    supports(DELAYS_DISPLAY, closedRule({ display: 'none' }, source)),
  ]

  let reduced = media('reduce', source)
  reduced.append(
    exit.some(isFade)
      ? // A named spring has its own list, which doesn't fit the timing functions.
        closedRule({ 'transition-property': `${FADES}, ${HELD} !important` }, source)
      : closedRule({ 'transition-duration': '0s !important' }, source),
  )
  return [...nodes, reduced]
}

/** For browsers that can't delay `display: none`. */
function keepRendered(
  enter: string[],
  exit: string[],
  easing: string,
  source: Source | undefined,
): ChildNode[] {
  let nodes: ChildNode[] = [
    supports(
      STAYS_RENDERED,
      closedRule(
        {
          position: 'fixed',
          'inset-block': '0',
          // It's no longer in the top layer.
          'z-index': '2147483647',
          'pointer-events': 'none',
        },
        source,
      ),
    ),
    supports(FIREFOX, closedRule({ visibility: 'hidden' }, source)),
  ]

  let content = postcss.rule({ selector: '& > *', source })
  content.append(
    ...declarations(
      {
        display: 'none !important',
        'transition-property': 'display !important',
        'transition-duration': 'inherit !important',
        'transition-timing-function': 'step-end !important',
        'transition-behavior': 'allow-discrete !important',
      },
      source,
    ),
  )
  let box = closedRule({ 'clip-path': 'inset(50%)' }, source)
  box.append(content)
  nodes.push(supports(SAFARI, box))

  // Something that is always rendered has no `@starting-style`. Opening starts
  // from the closed styles, so add what only `enter` changes, once it's hidden.
  let used = exit.map(propertyOf)
  let missing = enter.filter((utility) => {
    let property = propertyOf(utility)
    return property !== null && !used.includes(property)
  })
  if (missing.length > 0) {
    let properties = missing.map((utility) => propertyOf(utility)!)
    let closed = () => closedRule(createTransition(properties, easing), source)
    for (let node of applyMotion(missing, closed, source)) {
      nodes.push(supports(STAYS_RENDERED, node))
    }
  }
  return nodes
}

/** The transition of a closing element. `held` properties also change at the end. */
function createTransition(held: string[], easing: string) {
  let animated = (list: string) =>
    list.split(', ').map((name) => (held.includes(name) ? 'step-end' : easing))
  return {
    'transition-property': `${FADES}, ${HELD}, ${MOVEMENT}`,
    'transition-timing-function': [
      ...animated(FADES),
      ...HELD.split(', ').map(() => 'step-end'),
      ...animated(MOVEMENT),
    ].join(', '),
  }
}

/** The property an `enter` utility changes, if it can be animated on its own. */
function propertyOf(utility: string) {
  let name = baseName(utility)
  let property = name.match(/^(opacity|translate|scale|rotate)-/)?.[1]
  if (property) return property
  if (/^(blur|brightness|contrast|grayscale|saturate|sepia|hue-rotate|invert)(-|$)/.test(name)) {
    return 'filter'
  }
  return null
}

/** The timing function a component sets without Tailwind, for lists that include it. */
function findEasing(container: Container) {
  let easing = EASING
  for (let node of container.nodes ?? []) {
    if (node.type !== 'decl') continue
    if (node.prop === 'transition-timing-function') {
      easing = postcss.list.comma(node.value)[0] ?? easing
    } else if (node.prop === 'transition') {
      let first = postcss.list.comma(node.value)[0] ?? ''
      let words = postcss.list.space(first)
      easing =
        words.find((word) =>
          /^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end)$|^(linear|cubic-bezier|steps)\(|^var\(--ease-/.test(
            word,
          ),
        ) ?? 'ease'
    }
  }
  return easing
}

function closedRule(values: Record<string, string>, source: Source | undefined, selector = CLOSED) {
  let rule = postcss.rule({ selector, source })
  rule.append(...declarations(values, source))
  return rule
}

function declarations(values: Record<string, string>, source: Source | undefined) {
  return Object.entries(values).map(([prop, value]) =>
    postcss.decl({
      prop,
      value: value.replace(' !important', ''),
      important: value.endsWith(' !important'),
      source,
    }),
  )
}

function supports(params: string, child: ChildNode) {
  let node = postcss.atRule({ name: 'supports', params, source: child.source })
  node.append(child)
  return node as ChildNode
}

/** Children must not inherit what is meant for their parent. */
function register(root: Root, name: string, syntax = '*', initial?: string) {
  let property = postcss.atRule({ name: 'property', params: name })
  property.append({ prop: 'syntax', value: `"${syntax}"` }, { prop: 'inherits', value: 'false' })
  if (initial) property.append({ prop: 'initial-value', value: initial })
  root.append(property)
}

function readMotion(node: AtRule, springs: Springs) {
  let parents = ancestors(node)
  if (!parents.some((p) => p.type === 'rule' || p.name === 'trait' || p.name === 'utility')) {
    fail(node, '`@motion` must be used inside a style rule or a trait.')
  }
  if (parents.some((p) => p.type === 'atrule' && p.name === 'keyframes')) {
    fail(node, '`@motion` cannot be used inside `@keyframes`.')
  }

  let options = new Map<string, string[]>()
  for (let child of node.nodes ?? []) {
    if (child.type === 'comment') continue
    if (child.type !== 'decl') fail(child, '`@motion` can only contain options, e.g. `enter`.')
    if (!OPTIONS.includes(child.prop)) {
      fail(child, `\`@motion\` has no option named \`${child.prop}\`.`)
    }
    if (options.has(child.prop)) fail(child, `\`${child.prop}\` is set twice.`)

    if (child.prop === 'interrupt' && child.value !== 'carry') {
      fail(child, '`interrupt` can only be `carry`.')
    }
    if (child.prop === 'drag' && !/^[xy]$/.test(child.value)) {
      fail(child, '`drag` can only be `x` or `y`.')
    }
    if (child.prop === 'snap') {
      let values = postcss.list.space(child.value)
      if (values.length === 0 || !values.every((value) => LENGTH.test(value))) {
        fail(child, '`snap` has to be a list of lengths or percentages, e.g. `0 100%`.')
      }
    }
    if (child.prop === 'layout' && !springs.has(child.value)) {
      fail(child, `There is no spring named \`${child.value}\`. Define it with \`@spring\`.`)
    }
    if (['drag', 'snap', 'layout'].includes(child.prop)) {
      options.set(child.prop, [child.value])
      continue
    }

    let utilities = unquote(child.value).split(/\s+/).filter(Boolean)
    let other = utilities.find((utility) => PSEUDO_ELEMENT_VARIANT.test(utility))
    if (other) {
      fail(
        child,
        `\`${other}\` has no effect here. Put \`@motion\` in a rule for the pseudo-element instead.`,
      )
    }
    options.set(child.prop, utilities)
  }

  let enter = options.get('enter')
  let exit = options.get('exit')
  let interrupt = options.has('interrupt')
  let drag = options.get('drag')?.[0]
  let snap = options.get('snap')?.[0]
  let layout = springs.get(options.get('layout')?.[0] ?? '')
  if (drag && !snap) fail(node, '`drag` needs `snap`, the points to stop at, e.g. `snap: 0 100%`.')
  if (snap && !drag) fail(node, '`snap` needs `drag`, e.g. `drag: y`.')
  if (!enter?.length && !exit?.length && !interrupt && !drag && !layout)
    fail(node, '`@motion` is empty.')

  let isPseudoElement = (selector: string) =>
    postcss.list.comma(selector).some((part) => splitPseudoElement(part)[1] !== '')
  let unsupported = exit ? 'exit' : drag ? 'drag' : layout && 'layout'
  if (unsupported && parents.some((p) => p.type === 'rule' && isPseudoElement(p.selector))) {
    fail(node, `\`${unsupported}\` can't be used on a pseudo-element.`)
  }

  return { enter, exit, interrupt, drag, snap, layout }
}

/** Apply utilities in a container, movement only if people are fine with it. */
function applyMotion(
  utilities: string[],
  createContainer: () => Container,
  source: Source | undefined,
): ChildNode[] {
  let apply = (list: string[]) => {
    let container = createContainer()
    container.append({ name: 'apply', params: list.join(' '), source })
    return container as ChildNode
  }

  let nodes: ChildNode[] = []
  let fades = utilities.filter(isFade)
  let movement = utilities.filter((utility) => !isFade(utility))
  if (fades.length > 0) nodes.push(apply(fades))
  if (movement.length > 0) {
    let allowed = media('no-preference', source)
    allowed.append(apply(movement))
    nodes.push(allowed)
  }
  return nodes
}

function media(preference: 'reduce' | 'no-preference', source: Source | undefined) {
  return postcss.atRule({
    name: 'media',
    params: `(prefers-reduced-motion: ${preference})`,
    source,
  })
}

/** `md:hover:-translate-y-2!` → `translate-y-2` */
function baseName(utility: string) {
  let depth = 0
  let start = 0
  for (let i = 0; i < utility.length; i++) {
    if (utility[i] === '[' || utility[i] === '(') depth++
    else if (utility[i] === ']' || utility[i] === ')') depth--
    else if (utility[i] === ':' && depth === 0) start = i + 1
  }
  return utility.slice(start).replace(/^[!-]+|!$/g, '')
}

function isFade(utility: string) {
  let name = baseName(utility)
  let property = name.match(/^\[([\w-]+):/)?.[1]
  return property ? FADE_PROPERTY.test(property) : FADE_UTILITY.test(name)
}

/** Look for rules that animate the layout with a named spring. */
function checkTransitions(root: Root, warn: Warn) {
  let springs = new Set<string>()
  root.walkAtRules('utility', (node) => {
    // Added by `expandSprings`.
    if (node.params.startsWith('ease-')) springs.add(node.params.slice('ease-'.length))
  })

  let check = (container: Container) => {
    let slow = new Set<string>()
    let usesSpring = false
    let anchor: ChildNode | null = null

    let addProperties = (value: string) => {
      for (let part of postcss.list.comma(value)) {
        let property = part.trim().split(/\s+/)[0]!
        if (SLOW_PROPERTY.test(property)) slow.add(property)
      }
    }

    for (let child of container.nodes ?? []) {
      if (child.type === 'atrule' && child.name === 'apply') {
        for (let utility of child.params.split(/\s+/).map(baseName)) {
          let property = utility.match(/^transition-\[(.*)\]$/)?.[1]
          if (property) addProperties(property)
          if (utility.startsWith('ease-') && springs.has(utility.slice(5))) usesSpring = true
          anchor = child
        }
      } else if (child.type === 'decl' && /^transition(-|$)/.test(child.prop)) {
        let { prop, value } = child as Declaration
        if (prop === 'transition' || prop === 'transition-property') addProperties(value)
        if ([...value.matchAll(/--ease-([\w-]+)/g)].some((m) => springs.has(m[1]!))) {
          usesSpring = true
        }
        anchor = child
      }
    }

    if (usesSpring && slow.size > 0) {
      warnSlow([...slow], 'is slow to animate with a spring', anchor!, warn)
    }
  }

  root.walkRules(check)
  root.walkAtRules(/^(trait|slot|state|media|supports|variant)$/, check)
}

function warnSlow(names: string[], problem: string, node: ChildNode, warn: Warn) {
  let list = names.map((name) => `\`${name}\``).join(', ')
  warn(
    `${list} ${problem}, because the browser has to redo the layout. Use \`translate\` or \`scale\` instead.`,
    node,
  )
}
