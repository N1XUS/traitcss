import prettier from 'prettier'
import { describe, expect, test } from 'vitest'
import { build, expand, normalize } from './helpers.js'

const ORDER = '@layer traits, components, connections, states;'

describe('@trait and @adopt', () => {
  test('groups adopting selectors and keeps component declarations local', async () => {
    let output = await expand(`
      @trait surface { background: var(--surface-background); }
      @trait elevated { box-shadow: var(--elevation-shadow); }
      @trait interactive {
        cursor: pointer;
        &:hover { background-color: var(--interactive-hover); }
      }

      .card { @adopt surface; display: flex; }
      .card--interactive { @adopt interactive; }
      .modal { @adopt surface, elevated; position: fixed; }
      .dropdown { @adopt surface, elevated, interactive; position: absolute; }
    `)
    expect(output).toEqual(
      normalize(`
        ${ORDER}
        @layer components {
          .card { display: flex; }
          .modal { position: fixed; }
          .dropdown { position: absolute; }
        }
        @layer traits {
          :where(.card, .modal, .dropdown) { background: var(--surface-background); }
          :where(.modal, .dropdown) { box-shadow: var(--elevation-shadow); }
          :where(.card--interactive, .dropdown) { cursor: pointer; }
          :where(.card--interactive, .dropdown):hover { background-color: var(--interactive-hover); }
        }
      `),
    )
  })

  test('leaves stylesheets without trait syntax untouched', async () => {
    let input = `@import './other.css';\n.a{color:red}\n`
    let { css } = await build({ 'app.css': input, 'other.css': '.b { color: red }' })
    expect(css).toBe(input)
  })

  test('removes traits nobody adopts', async () => {
    expect(await expand(`@trait unused { color: red; } .a { color: blue; }`)).toEqual(
      normalize(`.a { color: blue; }`),
    )
  })

  test('preserves conditions around and inside the adopting rule', async () => {
    let output = await expand(`
      @trait surface { color: red; }
      .a { @adopt surface; }
      @media (width >= 600px) { .b { @adopt surface; } }
      .c { @media (width >= 900px) { @adopt surface; } }
    `)
    expect(output).toEqual(
      normalize(`
        ${ORDER}
        @layer traits {
          :where(.a) { color: red; }
          @media (width >= 600px) { :where(.b) { color: red; } }
          @media (width >= 900px) { :where(.c) { color: red; } }
        }
      `),
    )
  })

  test('resolves nested and listed selectors', async () => {
    let output = await expand(`
      @trait surface { color: red; }
      .a, .b { &:hover, .child { @adopt surface; } }
      .c > .d { .theme & { @adopt surface; } }
      .e { & + & { @adopt surface; } }
    `)
    expect(output).toEqual(
      normalize(`
        ${ORDER}
        @layer traits {
          :where(.a:hover, .b:hover, .a .child, .b .child, .theme :is(.c > .d), .e + .e) { color: red; }
        }
      `),
    )
  })

  test('keeps pseudo-elements outside of `:where()`, where they never match', async () => {
    let output = await expand(`
      @trait surface { color: red; }
      .a, .b::before, .c::before, .d:after { @adopt surface; }
    `)
    expect(output).toEqual(
      normalize(`
        ${ORDER}
        @layer traits {
          :where(.a) { color: red; }
          :where(.b, .c)::before { color: red; }
          :where(.d):after { color: red; }
        }
      `),
    )
  })

  test('is not confused by commas and `&` inside strings and functions', async () => {
    let output = await expand(`
      @trait surface { color: red; }
      .a:is(.x, .y), [title="a, & b"] { @adopt surface; }
    `)
    expect(output).toContain(':where(.a:is(.x, .y), [title="a, & b"])')
  })

  test('keeps an adopting rule in the layer the author chose', async () => {
    let output = await expand(`
      @layer base { .a { @adopt surface; color: blue; } }
      @trait surface { color: red; }
    `)
    expect(output).toEqual(
      normalize(`
        @layer base, traits, components, connections, states;
        @layer base { .a { color: blue; } }
        @layer traits { :where(.a) { color: red; } }
      `),
    )
  })
})

describe('layer order', () => {
  test.each([
    [
      '@layer theme, base, components, utilities;',
      '@layer theme, base, traits, components, connections, states, utilities;',
    ],
    [
      '@layer reset, states, components, overrides;',
      '@layer reset, states, traits, components, connections, overrides;',
    ],
    [
      '@layer utilities { .u { top: 0 } }',
      '@layer traits, components, connections, states, utilities;',
    ],
    ['@layer ui.base, ui.theme;', '@layer ui, traits, components, connections, states;'],
  ])('%s', async (existing, expected) => {
    let { css } = await build(`${existing} @trait a { color: red; } .a { @adopt a; }`)
    expect(css.trimStart().startsWith(expected)).toBe(true)
  })

  test('stays behind `@charset`', async () => {
    let { css } = await build(`@charset "utf-8"; @trait a { color: red; } .a { @adopt a; }`)
    expect(css).toMatch(/^@charset "utf-8";\s*@layer/)
  })
})

describe('@slot', () => {
  const sectioned = `
    @trait sectioned {
      gap: 1px;
      @slot heading { padding: 16px; }
      @slot actions { display: flex; }
    }`

  test('binds different elements to the same slot', async () => {
    let output = await expand(`
      ${sectioned}
      .card { @adopt sectioned { heading: .card__header; actions: .card__footer; } }
      .modal { @adopt sectioned { heading: .modal__titlebar; actions: none; } }
    `)
    expect(output).toEqual(
      normalize(`
        ${ORDER}
        @layer traits {
          :where(.card, .modal) { gap: 1px; }
          :where(.card__header, .modal__titlebar) { padding: 16px; }
          :where(.card__footer) { display: flex; }
        }
      `),
    )
  })

  test('scopes a binding that uses `&` or a leading combinator', async () => {
    let { css } = await build(`
      ${sectioned}
      .card { @adopt sectioned { heading: & > .title; actions: > footer; } }
    `)
    expect(css).toContain(':where(.card > .title)')
    expect(css).toContain(':where(.card > footer)')
  })

  test.each([
    ['.a { @adopt sectioned; }', /does not bind `heading`, `actions`/],
    ['.a { @adopt sectioned { heading: .h; } }', /does not bind `actions`/],
    [
      '.a { @adopt sectioned { heading: .h; actions: .f; foot: .x; } }',
      /no slot or state named `foot`/,
    ],
    ['.a { @adopt sectioned { heading: h2; actions: .f; } }', /`& h2`/],
    ['.a { @adopt sectioned { heading: .h; heading: .i; actions: .f; } }', /binds `heading` twice/],
    [
      '.a { @adopt sectioned { heading: .h; actions: .f; .x { color: red } } }',
      /only contain bindings/,
    ],
    [
      '.a { @variant hover { @adopt sectioned { heading: .h; actions: .f; } } }',
      /inside `@variant`/,
    ],
  ])('rejects %s', async (rule, message) => {
    await expect(build(`${sectioned} ${rule}`)).rejects.toThrow(message)
  })
})

describe('@state', () => {
  const selectable = `
    @trait selectable {
      @state selected { background: var(--selection); }
      @state disabled { opacity: 0.5; }
    }`

  test('maps states to component selectors in the states layer', async () => {
    let output = await expand(`
      ${selectable}
      .option { @adopt selectable {
        selected: &[aria-selected="true"];
        disabled: &[aria-disabled="true"];
      } }
      .toggle { @adopt selectable {
        selected: &[aria-pressed="true"];
        disabled: '&:disabled';
      } }
    `)
    expect(output).toEqual(
      normalize(`
        ${ORDER}
        @layer states {
          :where(.option[aria-selected="true"], .toggle[aria-pressed="true"]) { background: var(--selection); }
          :where(.option[aria-disabled="true"], .toggle:disabled) { opacity: 0.5; }
        }
      `),
    )
  })

  test('the documented syntax survives Prettier', async () => {
    let input = `
      ${selectable}
      @trait titled { @slot title { color: red; } }
      .a {
        @adopt selectable { selected: &[open], &.a--on; disabled: '&:disabled:not(.b)'; }
        @adopt titled { title: & > .title, > h2; }
      }`
    let formatted = await prettier.format(input, { parser: 'css' })
    expect(await expand(formatted)).toEqual(await expand(input))
    expect(await expand(input)).toContain(':where(.a:disabled:not(.b))')
  })

  test('rejects a state that would match every component', async () => {
    await expect(
      build(
        `${selectable} .a { @adopt selectable { selected: [aria-selected]; disabled: none; } }`,
      ),
    ).rejects.toThrow(/`&\[aria-selected\]`/)
  })

  test.each([
    ['.is-active', /match every `\.is-active` on the page.*`&\.is-active`/],
    ['.a--on', /`&\.a--on`/],
    ['.dark .a', /`\.theme-dark &`/],
    ['&.ok, .is-active', /`&\.is-active`/],
  ])('rejects the state `%s`, which is not tied to the component', async (selector, message) => {
    let rule = `.a { @adopt selectable { selected: ${selector}; disabled: none; } }`
    await expect(build(`${selectable} ${rule}`)).rejects.toThrow(message)
  })

  test('accepts a state that depends on an ancestor', async () => {
    let rule = '.a { @adopt selectable { selected: .dark &; disabled: > .x; } }'
    let { css } = await build(`${selectable} ${rule}`)
    expect(css).toContain(':where(.dark .a)')
    expect(css).toContain(':where(.a > .x)')
  })
})

describe('traits that adopt traits', () => {
  test('gives both to the component, and shares the rules', async () => {
    let output = await expand(`
      @trait surface { color: red; }
      @trait panel { @adopt surface; padding: 1px; }
      .card { @adopt surface; }
      .dialog { @adopt panel; }
    `)
    expect(output).toEqual(
      normalize(`
        ${ORDER}
        @layer traits {
          :where(.card, .dialog) { color: red; }
          :where(.dialog) { padding: 1px; }
        }
      `),
    )
  })

  test('the adopting trait wins, also when it is defined first', async () => {
    let { css, warnings } = await build(`
      @trait b { @adopt a; color: blue; &:hover { color: navy; } }
      @trait a { color: red; &:hover { color: maroon; } }
      .x { @adopt b; }
    `)
    expect(css.indexOf('red')).toBeLessThan(css.indexOf('blue'))
    expect(warnings).toEqual([])
  })

  test('decides between the traits it adopts', async () => {
    let traits = '@trait a { color: red; } @trait b { color: blue; }'
    let quiet = await build(`${traits} @trait c { @adopt a, b; color: green; } .x { @adopt c; }`)
    expect(quiet.warnings).toEqual([])
    let loud = await build(`${traits} @trait c { @adopt a, b; } .x { @adopt c; }`)
    expect(loud.warnings).toHaveLength(1)
  })

  test('keeps conditions, nested selectors and slots', async () => {
    let output = await expand(`
      @trait a { color: red; }
      @trait b {
        &:hover { @adopt a; }
        @media print { @adopt a; }
        @slot title { @adopt a; }
      }
      .x { @adopt b { title: .x__title; } }
      .y { @adopt b { title: none; } }
    `)
    expect(output).toEqual(
      normalize(`
        ${ORDER}
        @layer traits {
          :where(.x:hover, .x__title, .y:hover) { color: red; }
          :where(.x, .y) { @media print { color: red; } }
        }
      `),
    )
  })

  test('binds slots and states of the adopted trait', async () => {
    let { css } = await build(`
      @trait selectable { @state on { color: red; } }
      @trait tab { @adopt selectable { on: &[aria-selected='true']; } }
      .tab { @adopt tab; }
    `)
    expect(css).toContain(":where(.tab[aria-selected='true'])")
  })

  test('joins connections through any number of traits', async () => {
    let { css } = await build(`
      @trait groupable {}
      @trait control { @adopt groupable; }
      @trait button { @adopt control; }
      .group { @connect groupable { border-radius: 0; } }
      .button { @adopt button; }
    `)
    expect(css).toContain('.group > :where(.button)')
  })

  test('accepts the same file twice', async () => {
    let { css } = await build({
      'app.css': "@import './b.css'; @import './c.css'; .x { @adopt b, c; }",
      'a.css': '@trait a { color: red; }',
      'b.css': "@import './a.css'; @trait b { @adopt a; }",
      'c.css': "@import './a.css'; @import './b.css'; @trait c { @adopt a, b; }",
    })
    expect(css.match(/color: red/g)).toHaveLength(1)
  })
})

describe('@connect', () => {
  const group = `
    .button-group {
      display: inline-flex;
      @connect groupable {
        border-radius: 0;
        &:first-child { border-start-start-radius: 4px; }
      }
    }`

  test('styles participating direct children', async () => {
    let output = await expand(`
      @trait groupable {}
      .button { @adopt groupable; }
      .icon-button { @adopt groupable; }
      ${group}
    `)
    expect(output).toEqual(
      normalize(`
        ${ORDER}
        @layer components { .button-group { display: inline-flex; } }
        @layer connections {
          .button-group > :where(.button, .icon-button) { border-radius: 0; }
          .button-group > :where(.button, .icon-button):first-child { border-start-start-radius: 4px; }
        }
      `),
    )
  })

  test('emits nothing without adopters', async () => {
    let input = `@trait groupable {} ${group}`
    expect(input).toContain('border-radius: 0')
    expect(await expand(input)).not.toContain('border-radius')
  })

  test('combines the conditions of the connection and the adopter', async () => {
    let output = await expand(`
      @trait groupable {}
      @media (width >= 600px) { .button { @adopt groupable; } }
      .a, .b { @supports (gap: 1px) { @connect groupable { color: red; } } }
    `)
    expect(output).toEqual(
      normalize(`
        ${ORDER}
        @layer connections {
          @media (width >= 600px) {
            .a > :where(.button), .b > :where(.button) {
              @supports (gap: 1px) { color: red; }
            }
          }
        }
      `),
    )
  })
})

describe('conflicts', () => {
  const traits = `
    @trait a { color: red; &:hover { opacity: 1; } }
    @trait b { color: blue; &:focus { opacity: 0; } }`

  test('warns, and the trait defined last wins whatever the adoption order', async () => {
    let { css, warnings } = await build(`${traits} .x { @adopt b, a; }`)
    expect(css.indexOf('red')).toBeLessThan(css.indexOf('blue'))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('`.x`')
    expect(warnings[0]).toMatch(/`a` sets `color: red` \(app\.css:\d+\)/)
    expect(warnings[0]).toMatch(/`b` sets `color: blue` \(app\.css:\d+\)/)
    expect(warnings[0]).toContain('`b` wins')
  })

  test('`!important` wins over a later trait', async () => {
    let { warnings } = await build(
      `@trait a { color: red !important; } @trait b { color: blue; } .x { @adopt a, b; }`,
    )
    expect(warnings[0]).toContain('`a` wins')
  })

  test.each([
    ['the component sets the property itself', '.x { @adopt a, b; color: green; }'],
    ['the traits are on different components', '.x { @adopt a; } .y { @adopt b; }'],
    ['the conditions differ', '.x { @adopt a; } @media print { .x { @adopt b; } }'],
  ])('stays quiet when %s', async (_, rules) => {
    expect((await build(`${traits} ${rules}`)).warnings).toEqual([])
  })
})

describe('@connect … marked', () => {
  test('styles marked children instead of adopters', async () => {
    let output = await expand(`
      @trait groupable {}
      .button { @adopt groupable; }
      .group { @media print { @connect groupable marked { border-radius: 0; } } }
    `)
    expect(output).toEqual(
      normalize(`
        ${ORDER}
        @layer connections {
          .group > :where([data-trait~='groupable']) { @media print { border-radius: 0; } }
        }
      `),
    )
  })

  test('stays in the file of the group', async () => {
    let { css } = await build({
      'app.css': "@reference './group.css'; .button { @adopt groupable; color: red; }",
      'group.css': '@trait groupable {} .group { @connect groupable marked { top: 0; } }',
    })
    expect(css).not.toContain('data-trait')
  })
})

describe('element styles outside of layers', () => {
  const component = '@trait t {} .button { @adopt t; border-radius: 8px; background: teal; }'

  test('warns when a component starts to lose against them', async () => {
    let { warnings } = await build(
      `button { border-radius: 0; background-color: #fff; } ${component}`,
    )
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('`button` (app.css:1) is outside of any layer')
    expect(warnings[0]).toContain('`.button`')
    expect(warnings[0]).toContain('`border-radius`, `background-color`')
    expect(warnings[0]).toContain('`@layer base`')
  })

  test('looks into imported files', async () => {
    let files = { 'reset.css': '* { border-radius: 0; }' }
    let warn = async (css: string) =>
      (await build({ 'app.css': `${css} ${component}`, ...files })).warnings.length
    expect(await warn("@import './reset.css';")).toBe(1)
    expect(await warn("@import './reset.css' layer(base);")).toBe(0)
  })

  test.each([
    ['it is in a layer', `@layer base { button { border-radius: 0; } } ${component}`],
    ['the properties differ', `button { color: red; border: 0; } ${component}`],
    ['the values are the same', `button { border-radius: 8px; } ${component}`],
    ['the rule has a class', `.button--pill { border-radius: 99px; } ${component}`],
    [
      'the component is another element',
      `button { top: 0; } @trait t {} a.x { @adopt t; top: 1px; }`,
    ],
    ['it styles the page', `body { background: red; } ${component}`],
    [
      'the component chose a layer',
      `button { top: 0; } @trait t {} @layer x { .x { @adopt t; top: 1px; } }`,
    ],
  ])('stays quiet when %s', async (_, css) => {
    expect((await build(css)).warnings).toEqual([])
  })
})

describe('errors', () => {
  test.each([
    ['@trait a {} .b: hover { @adopt a; }', /app\.css:1:13: Invalid selector `\.b: hover`/],
    ['@trait a { @state s {} } .b { @adopt a { s: "&: x"; } }', /Invalid selector `&: x`/],
    ['.a { @adopt nope; }', /Unknown trait `nope`/],
    ['.a { @connect nope { color: red; } }', /Unknown trait `nope`/],
    ['@trait { color: red; }', /Invalid trait name/],
    ['@trait 1a { color: red; }', /Invalid trait name/],
    ['@trait a { color: red; } @trait a { color: blue; }', /`a` is defined more than once/],
    ['.a { @trait b { color: red; } }', /`@trait` cannot be nested/],
    ['@trait a { color: red; } @adopt a;', /`@adopt` must be used inside a style rule/],
    ['@trait a {} @connect a { color: red; }', /`@connect` must be used inside a style rule/],
    ['@trait a {} @trait b { @connect a {} }', /`@connect` cannot be used inside `@trait`/],
    ['@trait a { @adopt nope; }', /Unknown trait `nope`/],
    ['@trait a { @adopt a; } .x { @adopt a; }', /adopt each other: `a` → `a`/],
    ['@trait a { @adopt b; } @trait b { @adopt a; }', /adopt each other: `a` → `b` → `a`/],
    ['@trait a {} @trait b { @state s { @adopt a; } }', /cannot be used inside `@state`/],
    ['@trait a { @state s {} } @trait b { @adopt a; } .x { @adopt b; }', /does not bind `s`/],
    ['.a { @connect nope marked { color: red; } }', /Unknown trait `nope`/],
    ['@trait a {} @utility b { @adopt a; }', /`@adopt` cannot be used inside `@utility`/],
    [
      '@trait a {} @keyframes b { from { @adopt a; } }',
      /`@adopt` cannot be used inside `@keyframes`/,
    ],
    ['@trait a {} .b { @adopt; }', /`@adopt` needs a trait name/],
    ['@trait a {} @trait b {} .c { @adopt a, b { x: .y; } }', /one trait at a time/],
    ['@trait a { @slot x { @state y { color: red; } } }', /directly inside `@trait`/],
    ['@trait a { @slot x { color: red; } @state x { color: red; } }', /`x` is declared twice/],
    ['@trait a { @slot { color: red; } }', /Invalid slot name/],
    ['@trait a {} .b { @scope (.c) { @adopt a; } }', /`@scope`/],
  ])('%s', async (input, message) => {
    await expect(build(input)).rejects.toThrow(message)
  })
})
