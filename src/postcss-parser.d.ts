declare module 'postcss/lib/parser' {
  import type { Container, Input, Root } from 'postcss'

  export default class Parser {
    root: Root
    current: Container
    constructor(input: Input)
    parse(): void
    protected checkMissedSemicolon(tokens: unknown[]): void
  }
}
