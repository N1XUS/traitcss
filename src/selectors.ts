import { list } from 'postcss'
import parser from 'postcss-selector-parser'

function parse(selector: string): parser.Root {
  return parser().astSync(selector)
}

/** The reason why a selector can't be parsed, if any. */
export function findSelectorError(selector: string): string | null {
  try {
    parse(selector)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * Resolve a nested selector against its parent selectors, the way CSS nesting
 * does. Without parents the selector is returned as a list.
 */
export function resolveSelector(selector: string, parents: string[] | null): string[] {
  let parts = list.comma(selector)
  if (!parents) return parts

  return parts.flatMap((part) => {
    let count = countNesting(part)
    if (count === 0) {
      part = `& ${part}`
      count = 1
    }

    // `& + &` pairs every parent with every other parent, so the list has to
    // stay together.
    if (count > 1 && parents.length > 1) return [substitute(part, `:is(${parents.join(', ')})`)]

    return parents.map((parent) => substitute(part, parent))
  })
}

function countNesting(selector: string): number {
  let count = 0
  parse(selector).walkNesting(() => {
    count++
  })
  return count
}

function substitute(selector: string, parent: string): string {
  let ast = parse(selector)
  let first = ast.first?.first

  ast.walkNesting((node) => {
    // At the start of a selector the parent can be used verbatim. Elsewhere,
    // `.theme &` with `.a > .b` as the parent has to be `.theme :is(.a > .b)`.
    let value = node === first || isPlainCompound(parent) ? parent : `:is(${parent})`
    node.replaceWith(parser.string({ value }))
  })

  return ast.toString().trim()
}

function isPlainCompound(selector: string): boolean {
  let nodes = parse(selector).first?.nodes ?? []
  return !nodes.some((node) => node.type === 'combinator') && nodes[0]?.type !== 'tag'
}

/** Whether a selector starts with a combinator, e.g. `> .title`. */
export function isRelative(selector: string): boolean {
  return /^[>+~]/.test(selector)
}

/**
 * Whether a selector is tied to a component. `h2` or `[open]` on their own
 * would match elements of every component on the page.
 */
export function isSpecific(selector: string): boolean {
  let specific = false
  parse(selector).walk((node) => {
    if (node.type === 'class' || node.type === 'id' || node.type === 'nesting') specific = true
  })
  return specific
}

/**
 * Split a trailing pseudo-element off a selector. `:where(.a::before)` never
 * matches anything, `:where(.a)::before` does.
 */
export function splitPseudoElement(selector: string): [base: string, pseudo: string] {
  let nodes = parse(selector).first?.nodes ?? []
  let index = nodes.findIndex((node) => parser.isPseudoElement(node))
  if (index === -1) return [selector, '']

  let base = nodes.slice(0, index).join('').trim()
  if (base === '' || nodes[index - 1]?.type === 'combinator') base = `${base} *`.trim()

  return [base, nodes.slice(index).join('').trim()]
}
