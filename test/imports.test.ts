import fs from 'node:fs'
import { SourceMap } from 'node:module'
import path from 'node:path'
import postcss from 'postcss'
import { describe, expect, test } from 'vitest'
import traitcss from '../src/index.js'
import { build, expand, normalize, project, write } from './helpers.js'

const ORDER = '@layer traits, components, connections, states;'

describe('@import', () => {
  test('finds traits in imported files, in any order', async () => {
    let output = await expand({
      'app.css': `@import './card.css'; @import "./traits.css";`,
      'card.css': `.card { @adopt surface; }`,
      'traits.css': `@trait surface { color: red; }`,
    })
    expect(output).toEqual(normalize(`${ORDER} @layer traits { :where(.card) { color: red; } }`))
  })

  test('a new component joins a connection without touching the parent', async () => {
    let files = {
      'group.css': `
        @trait groupable {}
        .button { @adopt groupable; }
        .group { @connect groupable { margin: 0; } }`,
      'split-button.css': `.split-button { @adopt groupable; }`,
    }
    let before = await build({ ...files, 'app.css': `@import './group.css';` })
    let after = await build({
      ...files,
      'app.css': `@import './group.css'; @import './split-button.css';`,
    })
    expect(before.css).toContain('.group > :where(.button)')
    expect(after.css).toContain('.group > :where(.button, .split-button)')
  })

  test('only inlines files that lead to trait syntax', async () => {
    let { css, dependencies } = await build({
      'app.css': `@import './plain.css'; @import './ui/index.css';`,
      'plain.css': `.plain { color: red; }`,
      'ui/index.css': `@import './card.css'; @import './other.css';`,
      'ui/card.css': `@trait a { color: red; } .card { @adopt a; }`,
      'ui/other.css': `.other { color: red; }`,
    })
    expect(css).toContain(`@import './plain.css'`)
    expect(css).toMatch(/@import ['"]\.\/ui\/other\.css['"]/)
    expect(css).not.toContain('index.css')
    expect(css).toContain(':where(.card)')
    expect(dependencies).toEqual(expect.arrayContaining(['ui/index.css', 'ui/card.css']))
  })

  test('keeps layer, supports and media conditions of an inlined import', async () => {
    let output = await expand({
      'app.css': `@trait t { color: red; } @import './a.css' layer(ui) supports(gap: 1px) print;`,
      'a.css': `.a { @adopt t; margin: 0; }`,
    })
    expect(output).toEqual(
      normalize(`
        @layer ui, traits, components, connections, states;
        @supports (gap: 1px) { @media print { @layer ui { .a { margin: 0; } } } }
        @layer traits { @supports (gap: 1px) { @media print { :where(.a) { color: red; } } } }
      `),
    )
  })

  test('rebases relative paths of inlined files', async () => {
    let { css } = await build({
      'app.css': `@import './ui/card.css';`,
      'ui/card.css': `
        @source "./templates";
        @source not "../skip";
        @plugin './plugin.js';
        @trait a { background: url(./bg.png), url("https://x.test/a.png"), url(#id); }
        .card { @adopt a; mask: url('../icon.svg'); }`,
    })
    expect(css).toContain(`@source "./ui/templates"`)
    expect(css).toContain(`@source not "./skip"`)
    expect(css).toContain(`@plugin './ui/plugin.js'`)
    expect(css).toContain(`url(./ui/bg.png), url("https://x.test/a.png"), url(#id)`)
    expect(css).toContain(`url('./icon.svg')`)
  })

  test('allows pseudo-classes in bindings of imported files', async () => {
    let { css } = await build({
      'app.css': `@import './toggle.css';`,
      'toggle.css': `
        @trait t { @state off { opacity: 0; } }
        .toggle { @adopt t { off: &:disabled, &.toggle--off:not(:hover); } }`,
    })
    expect(css).toContain(':where(.toggle:disabled, .toggle.toggle--off:not(:hover))')
  })

  test('still reports a missing semicolon everywhere else', async () => {
    await expect(
      build({
        'app.css': `@import './a.css';`,
        'a.css': `@trait t { color: red\n margin: 0; }`,
      }),
    ).rejects.toThrow(/Missed semicolon/)
  })

  test('importing the same trait twice is fine', async () => {
    let output = await expand({
      'app.css': `@import './t.css'; @import './t.css'; .a { @adopt t; }`,
      't.css': `@trait t { color: red; }`,
    })
    expect(output).toEqual(normalize(`${ORDER} @layer traits { :where(.a) { color: red; } }`))
  })

  test('keeps a media query with spaces intact', async () => {
    let { css } = await build({
      'app.css': `@trait t { color: red; } @import "./a.css" screen and (min-width: 1px);`,
      'a.css': `.a { @adopt t; }`,
    })
    expect(css).toContain('@media screen and (min-width: 1px)')
  })

  test('`@import … reference` does not emit the styles of the imported file', async () => {
    let { css } = await build({
      'app.css': `@import './shared.css' reference; .b { @adopt t; }`,
      'shared.css': `@trait t { color: red; } .a { @adopt t; }`,
    })
    expect(css).toContain(':where(.b)')
    expect(css).not.toContain(':where(.a')
  })

  test('keeps external imports of inlined files at the top', async () => {
    let { css } = await build({
      'app.css': `.first { top: 0; } @import './a.css';`,
      'a.css': `@import url('https://fonts.test/x.css'); @trait t { color: red; } .a { @adopt t; }`,
    })
    expect(css.indexOf('fonts.test')).toBeGreaterThan(-1)
    expect(css.indexOf('fonts.test')).toBeLessThan(css.indexOf('.first'))
  })

  test('source maps point to the trait definition', async () => {
    let dir = project({
      'app.css': `@import './t.css';\n.a { @adopt t; }`,
      't.css': `\n\n@trait t {\n  color: red;\n}`,
    })
    let from = path.join(dir, 'app.css')
    let result = await postcss([traitcss()]).process(fs.readFileSync(from, 'utf8'), {
      from,
      to: from,
      map: { inline: false },
    })
    let line = result.css.split('\n').findIndex((l) => l.includes('color: red'))
    let map = new SourceMap(result.map.toJSON() as never)
    let entry = map.findEntry(line, result.css.split('\n')[line]!.indexOf('color'))
    expect(entry).toMatchObject({ originalSource: 't.css', originalLine: 3 })
  })

  test('reports circular imports instead of hanging', async () => {
    await expect(
      build({
        'app.css': `@import './a.css';`,
        'a.css': `@trait t { color: red; } @import './b.css';`,
        'b.css': `@import './a.css';`,
      }),
    ).rejects.toThrow(/Circular `@import`/)
  })

  test('resolves traits from a package', async () => {
    let { css } = await build({
      'app.css': `@import '@acme/ui/traits.css'; .a { @adopt surface; }`,
      'node_modules/@acme/ui/package.json': `{"name":"@acme/ui"}`,
      'node_modules/@acme/ui/traits.css': `@trait surface { color: red; }`,
    })
    expect(css).toContain(':where(.a)')
  })

  test('picks up edits to an imported file', async () => {
    let dir = project({
      'app.css': `@import './t.css'; .a { @adopt t; }`,
      't.css': `@trait t { color: red; }`,
    })
    let from = path.join(dir, 'app.css')
    let processor = postcss([traitcss()])
    let run = async () => (await processor.process(fs.readFileSync(from, 'utf8'), { from })).css
    expect(await run()).toContain('red')
    write(dir, { 't.css': `@trait t { color: blue; }` })
    expect(await run()).toContain('blue')
  })
})

describe('@reference', () => {
  const shared = `
    @trait surface { color: red; }
    @trait groupable {}
    .button { @adopt surface, groupable; }
    .group { @connect groupable { margin: 0; } }`

  test('only emits rules for the adopters of the file itself', async () => {
    let { css } = await build({
      'app.css': `@reference './shared.css'; .split { @adopt surface, groupable; }`,
      'shared.css': shared,
    })
    expect(css).toContain(`@reference './shared.css'`)
    expect(css).toContain(':where(.split)')
    expect(css).toContain('.group > :where(.split)')
    expect(css).not.toContain('.button')
  })

  test('a connection sees referenced adopters', async () => {
    let { css } = await build({
      'app.css': `@reference './shared.css'; .bar { @connect groupable { margin: 1px; } }`,
      'shared.css': shared,
    })
    expect(css).toContain('.bar > :where(.button)')
    expect(css).not.toContain('margin: 0')
  })
})
