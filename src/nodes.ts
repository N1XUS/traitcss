import type { AtRule, ChildNode, Container, Rule } from 'postcss'
import { findSelectorError } from './selectors.js'

export type Warn = (message: string, node: ChildNode) => void

export const VALID_NAME = /^[a-z][\w-]*$/i

export function fail(node: ChildNode, message: string): never {
  throw node.error(message, { plugin: 'traitcss' })
}

export function assertSelector(selector: string, node: ChildNode) {
  let problem = findSelectorError(selector)
  if (problem) fail(node, `Invalid selector \`${selector}\`. ${problem}`)
}

export function ancestors(node: ChildNode): (AtRule | Rule)[] {
  let result: (AtRule | Rule)[] = []
  let parent = node.parent as Container | undefined
  while (parent && parent.type !== 'root') {
    result.unshift(parent as AtRule | Rule)
    parent = parent.parent as Container | undefined
  }
  return result
}

/** `@import '…' reference` is turned into `@media reference { … }`. */
export function isReference(node: AtRule) {
  return node.name === 'media' && /(^|\s)reference(\s|$)/.test(node.params)
}

/** Only layers, and `@import … reference`, may surround a definition. */
export function assertTopLevel(node: AtRule) {
  for (let parent of ancestors(node)) {
    if (parent.type === 'atrule' && (parent.name === 'layer' || isReference(parent))) continue
    let name = `@${node.name}`
    let container = parent.type === 'rule' ? parent.selector : `@${parent.name} ${parent.params}`
    fail(
      node,
      `\`${name}\` cannot be nested, but \`${name} ${node.params}\` is inside of \`${container}\`.`,
    )
  }
}

/** Quotes are optional, but PostCSS can't parse `disabled: &:disabled;`. */
export function unquote(value: string) {
  return value.trim().replace(/^(["'])(.*)\1$/s, '$2')
}
