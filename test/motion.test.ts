import tailwind from '@tailwindcss/postcss'
import path from 'node:path'
import prettier from 'prettier'
import { describe, expect, test } from 'vitest'
import { build, normalize, type Files } from './helpers.js'

const root = path.resolve(import.meta.dirname, '..')
const TAILWIND = `@import "${root}/node_modules/tailwindcss/index.css" source(none);`
const SNAPPY = `@spring snappy { duration: 300ms; bounce: 0.2; }`

async function tw(input: string | Files) {
  let result = await build(input, [tailwind()])
  return { ...result, css: normalize(result.css) }
}

/** Put `css` on one line, so tests can match across rules. */
function compact(css: string) {
  return css.replace(/\s+/g, ' ')
}

describe('@spring', () => {
  test('becomes easing and duration utilities', async () => {
    let { css } = await tw(`${TAILWIND} ${SNAPPY}
      @source inline("ease-snappy duration-snappy");
      .a { @apply transition-transform ease-snappy duration-snappy; }`)
    expect(css).toMatch(/--ease-snappy: linear\(0, /)
    expect(css).toMatch(/--transition-duration-snappy: \.?\d+m?s/)
    expect(css).toContain('transition-timing-function: var(--ease-snappy)')
    expect(css).toContain('transition-duration: var(--transition-duration-snappy)')
    expect(css).toContain('.ease-snappy')
    expect(css).not.toContain('@spring')
  })

  test('drops movement for reduced motion, and keeps fades', async () => {
    let { css } = await tw(`${TAILWIND} ${SNAPPY} .a { @apply transition ease-snappy; }`)
    let reduced = compact(css).match(
      /@media \(prefers-reduced-motion: reduce\) \{ \.a \{ transition-property: ([^}]*?) !important/,
    )?.[1]
    expect(reduced).toContain('opacity')
    expect(reduced).toContain('background-color')
    expect(reduced).not.toMatch(/transform|translate|scale|rotate/)
  })

  test('works from an imported, a layered and a referenced file', async () => {
    let imported = await tw({
      'app.css': `${TAILWIND} @import './s.css' layer(theme); .a { @apply ease-snappy; }`,
      's.css': SNAPPY,
    })
    expect(imported.css).toContain('var(--ease-snappy)')

    // No trait syntax in the file itself.
    let referenced = await tw({
      'app.css': `@reference './main.css'; .b { @apply ease-snappy; }`,
      'main.css': `${TAILWIND} ${SNAPPY} .a { @apply ease-snappy; }`,
    })
    expect(referenced.css).toMatch(/\.b \{[^}]*var\(--ease-snappy, linear\(/)
    expect(referenced.css).not.toContain('.a')
  })

  test('works with a Tailwind prefix', async () => {
    let { css } = await tw(
      `@import "${root}/node_modules/tailwindcss/index.css" source(none) prefix(tw); ${SNAPPY}
       .a { @apply tw:ease-snappy; @motion { enter: 'tw:opacity-0'; } }`,
    )
    expect(css).toContain('var(--tw-ease-snappy)')
    expect(compact(css)).toContain('@starting-style { .a { opacity: 0')
  })

  test.each([
    ['@spring a { bounce: 0.2; }', /needs a `duration`/],
    ['@spring a { duration: 300; }', /`duration` has to be a time/],
    ['@spring a { duration: 0ms; }', /`duration` has to be a time/],
    ['@spring a { duration: 1s; bounce: 1; }', /`bounce` has to be a number from 0 up to/],
    ['@spring a { duration: 1s; bounce: -1; }', /`bounce` has to be a number from 0 up to/],
    ['@spring a { duration: 1s; mass: 2; }', /no option named `mass`/],
    ['@spring { duration: 1s; }', /Invalid spring name/],
    ['.a { @spring a { duration: 1s; } }', /`@spring` cannot be nested/],
    [
      '@spring a { duration: 1s; } @spring a { duration: 2s; }',
      /Spring `a` is defined more than once/,
    ],
  ])('rejects %s', async (input, message) => {
    await expect(build(input)).rejects.toThrow(message)
  })
})

describe('@motion', () => {
  const dialog = `${TAILWIND}
    .dialog { @motion { enter: opacity-0 translate-y-2; exit: opacity-0 scale-95; } @apply bg-white; }`

  test('enter starts from the given styles', async () => {
    let css = compact((await tw(dialog)).css)
    expect(css).toContain('@starting-style { .dialog { opacity: 0')
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: no-preference\) \{ @starting-style \{ \.dialog \{[^}]*translate:/,
    )
  })

  test('exit applies to closed dialogs and popovers only', async () => {
    let css = compact((await tw(dialog)).css)
    let closed = '.dialog:is(dialog:not([open], [popover]), [popover]:not(:popover-open, [open]))'
    expect(css).toContain(`${closed} { opacity: 0`)
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: no-preference\) \{ \.dialog:is\([^{]*\{[^}]*scale:/,
    )
    expect(css).toMatch(/transition-property: [^;]*display[^;]*overlay/)
    expect(css).toContain('transition-behavior: allow-discrete')
  })

  test('the fallback for closed elements never wins over a display', async () => {
    let { css } = await build(
      {
        'app.css': `${TAILWIND} @import './t.css'; .a { @adopt t; } .b { @motion { exit: opacity-0; } }`,
        't.css': `@trait t { @motion { exit: opacity-0; } }`,
      },
      [tailwind()],
    )
    for (let [before] of css.matchAll(/[^{}]*\{[^{}]*\{[^{}]*\{[^{}]*(?=display: block)/g)) {
      expect(before).toMatch(/@layer base/)
    }
    expect(css).toMatch(/@layer base \{\s*@supports [^{]*\{[^{]*:where\(dialog/)
  })

  test('enter alone does not delay closing', async () => {
    let { css } = await tw(`${TAILWIND} .toast { @motion { enter: opacity-0; } }`)
    expect(css).toMatch(/transition-property: [^;]*opacity/)
    expect(css).not.toMatch(/transition-property: [^;]*display/)
    expect(css).not.toContain('allow-discrete')
  })

  test('keeps duration and easing of the component, whatever the order', async () => {
    let { css } = await tw(`${TAILWIND} ${SNAPPY}
      .a { @apply transition-transform ease-snappy duration-snappy; @motion { enter: opacity-0; } }
      .b { transition: scale 1s linear; @motion { enter: opacity-0; } }`)
    let a = compact(css)
      .match(/\.a \{ [^}]*\}/g)!
      .join()
    expect(a).toContain('transition-duration: var(--transition-duration-snappy)')
    let b = compact(css)
      .match(/\.b \{ [^}]*\}/g)!
      .join()
    expect(b.lastIndexOf('1s')).toBeGreaterThan(b.lastIndexOf('var(--tw-duration'))
  })

  test('is shared through traits', async () => {
    let { css } = await tw({
      'app.css': `${TAILWIND} @import './t.css'; .a, .b { @adopt appearing; }`,
      't.css': `@trait appearing { @motion { enter: opacity-0; exit: opacity-0; } }`,
    })
    expect(compact(css)).toContain('@starting-style { :where(.a, .b) { opacity: 0')
    expect(compact(css)).toContain(':where(.a, .b):is(dialog:not(')
  })

  test('interrupt only leaves settings for the runtime', async () => {
    let { css } = await tw(`${TAILWIND} ${SNAPPY}
      .a { @apply transition-transform ease-snappy; @motion { interrupt: carry; } }`)
    expect(css).toContain('--motion-interrupt: carry')
    expect(css).toContain('--motion-spring: 300 .2')
    expect(css).toMatch(/@property --motion-interrupt \{[^}]*inherits: false/)
    expect(css).toMatch(/@property --motion-spring \{[^}]*inherits: false/)
    expect(css).toContain('transition-property: transform, translate, scale, rotate;')
  })

  test('drag only leaves settings for the runtime', async () => {
    let { css } = await tw(`${TAILWIND}
      .a { @motion { drag: y; snap: 0 calc(100% - 4rem) --spacing(10) 100%; } }`)
    expect(css).toContain('--motion-drag: y')
    expect(css).toMatch(/--motion-snap: 0 calc\(100% - 4rem\) calc\(var\(--spacing\) \* 10\) 100%/)
    expect(css).toContain('touch-action: pan-x pinch-zoom')
    expect(compact(css)).toMatch(/@media \(scripting: none\) \{[^}]*touch-action: auto/)
    expect(css).toMatch(/@property --motion-drag \{[^}]*inherits: false/)
    // Lets the browser work out units.
    expect(css).toMatch(/@property --motion-snap \{[^}]*<length-percentage>\+[^}]*inherits: false/)
    expect(css).not.toContain('transition-property')
  })

  test('layout only leaves settings for the runtime', async () => {
    let { css } = await tw({
      'app.css': `${TAILWIND} @reference './springs.css'; .a { @motion { layout: snappy; } }`,
      'springs.css': SNAPPY,
    })
    expect(css).toMatch(/--motion-layout: 300 0?\.2/)
    expect(css).toMatch(/@property --motion-layout \{[^}]*inherits: false/)
    expect(css).toMatch(/@property --motion-move \{[^}]*<transform-list>[^}]*inherits: false/)
    expect(css).not.toContain('transition-property')
  })

  test('is found in imported files without other trait syntax', async () => {
    let { css } = await tw({
      'app.css': `${TAILWIND} @import './a.css';`,
      'a.css': `.a { @motion { enter: opacity-0; } }`,
    })
    expect(css).toContain('@starting-style')
  })

  test('survives Prettier', async () => {
    let input = `.a { @motion { enter: opacity-0 -translate-y-2 bg-black/50; exit: 'dark:opacity-0'; } }`
    let formatted = await prettier.format(input, { parser: 'css' })
    expect(normalize((await build(formatted)).css)).toEqual(normalize((await build(input)).css))
  })

  test.each([
    ['.a { @motion { drag: y; } }', /`drag` needs `snap`/],
    ['.a { @motion { snap: 0 100%; } }', /`snap` needs `drag`/],
    ['.a { @motion { drag: up; snap: 0; } }', /`drag` can only be `x` or `y`/],
    ['.a { @motion { drag: y; snap: ; } }', /`snap`.*lengths or percentages/],
    ['.a { @motion { drag: y; snap: 0, 100%; } }', /`snap`.*lengths or percentages/],
    ['.a { @motion { drag: y; snap: 0 50; } }', /`snap`.*lengths or percentages/],
    ['.a { @motion { drag: y; snap: top; } }', /`snap`.*lengths or percentages/],
    ['.a::before { @motion { drag: y; snap: 0; } }', /`drag` can't be used on a pseudo-element/],
    ['.a { @motion { interrupt: stop; } }', /`interrupt` can only be `carry`/],
    ['.a { @motion { layout: snappy; } }', /no spring named `snappy`/i],
    ['.a { @motion { layout: ; } }', /no spring named/i],
    [`${SNAPPY} .a::before { @motion { layout: snappy; } }`, /`layout` can't be used on a pseudo/],
    ['.a { @motion { leave: opacity-0; } }', /no option named `leave`/],
    ['.a { @motion { } }', /`@motion` is empty/],
    ['.a { @motion { enter: opacity-0; enter: scale-0; } }', /`enter` is set twice/],
    ['.a { @motion { enter: opacity-0; } @motion { exit: opacity-0; } }', /only one `@motion`/],
    ['@motion { enter: opacity-0; }', /`@motion` must be used inside a style rule/],
    ['.a { @motion { enter: "backdrop:opacity-0"; } }', /`backdrop:opacity-0`.*pseudo-element/],
    ['.a::before { @motion { exit: opacity-0; } }', /`exit` can't be used on a pseudo-element/],
    ['.a { &::backdrop { @motion { exit: opacity-0; } } }', /`exit` can't be used on a pseudo/],
  ])('rejects %s', async (input, message) => {
    await expect(build(input)).rejects.toThrow(message)
  })
})

describe('warnings about slow properties', () => {
  test.each([
    ['.a { @motion { enter: h-0 opacity-0; } }', '`h-0`'],
    ['.a { @motion { enter: -mt-2; } }', '`-mt-2`'],
    [`${SNAPPY} .a { @apply transition-[height] ease-snappy; }`, '`height`'],
    [`${SNAPPY} .a { @apply transition-[opacity,margin-top] ease-snappy; }`, '`margin-top`'],
    [`${SNAPPY} .a { transition: width 1s var(--ease-snappy); }`, '`width`'],
    [`${SNAPPY} .a { transition-property: top, left; @apply ease-snappy; }`, '`top`, `left`'],
  ])('%s', async (input, property) => {
    let { warnings } = await build(input)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(property)
    expect(warnings[0]).toMatch(/translate.*scale/)
  })

  test.each([
    '.a { @motion { enter: opacity-0 translate-y-2 scale-95 blur-sm; } }',
    '.a { @motion { enter: inline-flex inset-ring-2 inset-shadow-sm; } }',
    `${SNAPPY} .a { @apply transition-transform ease-snappy; }`,
    // Without a spring it's none of our business.
    `${SNAPPY} .a { transition: height 1s; }`,
  ])('stays quiet for %s', async (input) => {
    expect((await build(input)).warnings).toEqual([])
  })
})
