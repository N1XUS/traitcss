import { type AtRule, Input, type ProcessOptions, type Root } from 'postcss'
import Parser from 'postcss/lib/parser'

class TraitParser extends Parser {
  // PostCSS takes the second colon of `disabled: &:disabled;` for a missing
  // semicolon. In a binding it's a pseudo-class, and a variant in `enter: md:flex;`.
  protected override checkMissedSemicolon(tokens: unknown[]) {
    let { type, name } = this.current as AtRule
    if (type === 'atrule' && (name === 'adopt' || name === 'motion')) return
    super.checkMissedSemicolon(tokens)
  }
}

/** PostCSS parser that allows pseudo-classes in `@adopt`, and variants in `@motion`. */
export default function parse(
  css: string | { toString(): string },
  options?: Pick<ProcessOptions, 'from' | 'map'>,
): Root {
  let parser = new TraitParser(new Input(css.toString(), options))
  parser.parse()
  return parser.root
}
