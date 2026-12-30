/** The rule with this selector, as written in the file. */
export function block(css, selector) {
  const start = `\n${css}`.indexOf(`\n${selector} {`)
  if (start < 0) throw new Error(`No rule for ${selector}`)
  return css.slice(start, css.indexOf('\n}', start) + 2)
}

/** The rule without the lines that don't matter here. Nested rules stay whole. */
export function only(rule, wanted) {
  const [head, ...lines] = rule.split('\n')
  const parts = []
  for (const line of lines.slice(0, -1)) {
    if (/^ {2}\S/.test(line) && line !== '  }') parts.push([line])
    else parts.at(-1)?.push(line)
  }
  const kept = parts
    .filter(([first]) => wanted.some((word) => first.includes(word)))
    .map((part) => part.join('\n').trimEnd())
    // A long list of utilities: only those that belong to the spring.
    .map((text) =>
      /^ {2}@apply/.test(text) && wanted.some((word) => word.startsWith('ease-'))
        ? shorten(text)
        : text,
    )
  return [head, ...kept, '}'].join('\n')
}
const shorten = (text) => `  @apply ${text.match(/(?:ease|duration)-[\w-]+/g).join(' ')};`

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')

const span = (name, text) => `<span class="${name}">${text}</span>`

export function highlight(css) {
  return escape(css).replace(
    /(\/\*[\s\S]*?\*\/)|((?<!')@[\w-]+)|^(\s+)([a-z-]+)(?=:\s)|([^\s]*-[^\s]*)/gm,
    (match, note, at, space, prop, word) => {
      if (note) return span('note', note)
      if (at) return span('at', at)
      if (prop) return space + span('prop', prop)
      return span('whitespace-nowrap', word)
    },
  )
}
