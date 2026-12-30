import tailwind from '@tailwindcss/postcss'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import fs from 'node:fs'
import postcss from 'postcss'
import traitcss from '../src/index.js'
import { build, project, write, type Files } from './helpers.js'

const root = path.resolve(import.meta.dirname, '..')

// Temporary projects live outside of this package, so point at our Tailwind.
const TAILWIND = `@import "${root}/node_modules/tailwindcss/index.css" source(none);`

async function tw(files: Files) {
  return (await build(files, [tailwind({ optimize: { minify: false } })])).css
}

/** The body of the first `@layer <name> { … }` block. */
function layer(css: string, name: string) {
  let start = css.indexOf(`@layer ${name} {`)
  expect(start, `layer ${name} in:\n${css}`).toBeGreaterThan(-1)
  let depth = 0
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{') depth++
    if (css[i] === '}' && --depth === 0) return css.slice(start, i + 1)
  }
  throw new Error('Unbalanced CSS')
}

/** Layers in order of precedence, wherever the optimizer put them. */
function layerOrder(css: string) {
  let names = [...css.matchAll(/@layer ([^{;]+)/g)].flatMap((match) => match[1]!.split(','))
  return [...new Set(names.map((name) => name.trim()))].filter((name) => name !== 'properties')
}

describe('stock Tailwind CSS', () => {
  test('`@apply` works inside a trait', async () => {
    let css = await tw({
      'app.css': `
        ${TAILWIND}
        @trait surface {
          @apply rounded-xl border border-neutral-200 bg-white;
        }
        .card { @adopt surface; @apply p-4; }
        .modal { @adopt surface; }
      `,
    })
    let traits = layer(css, 'traits')
    expect(traits).toContain(':where(.card, .modal)')
    expect(traits).toContain('border-radius: var(--radius-xl)')
    expect(traits).toContain('border-width: 1px')
    expect(traits).toContain('border-color: var(--color-neutral-200)')
    expect(traits).toContain('background-color: var(--color-white)')
    expect(css).toContain('--radius-xl:')
    expect(css).toContain('--color-neutral-200:')
    expect(layer(css, 'components')).toContain('padding')
    expect(css).not.toMatch(/@(trait|adopt|apply)\b/)
  })

  test('`@apply` with variants works in traits, slots, states and connections', async () => {
    let css = await tw({
      'app.css': `
        ${TAILWIND}
        @trait panel {
          @apply hover:bg-red-500 dark:bg-black md:flex;
          @slot heading { @apply px-4; }
          @state open { @apply opacity-50; }
        }
        @trait groupable {}
        .card { @adopt panel { heading: .card__header; open: &[open]; } @adopt groupable; }
        .deck { @connect groupable { @apply rounded-none first:rounded-s-lg; } }
      `,
    })
    let traits = layer(css, 'traits')
    expect(traits).toMatch(/:where\(\.card\):hover/)
    expect(traits).toContain('@media (prefers-color-scheme: dark)')
    expect(traits).toContain('@media (min-width: 48rem)')
    expect(traits).toContain(':where(.card__header)')
    expect(layer(css, 'states')).toContain(':where(.card[open])')
    let connections = layer(css, 'connections')
    expect(connections).toContain('.deck > :where(.card)')
    expect(connections).toContain('.deck > :where(.card):first-child')
  })

  test('adopting under a Tailwind variant works', async () => {
    let css = await tw({
      'app.css': `
        ${TAILWIND}
        @trait surface { @apply flex; }
        .card { @variant hover { @adopt surface; } }
      `,
    })
    expect(layer(css, 'traits')).toContain(':where(.card):hover')
  })

  test('utilities in markup override traits, components and connections', async () => {
    let css = await tw({
      'app.css': `
        ${TAILWIND}
        @source inline("p-8");
        @trait surface { @apply p-4; }
        .card { @adopt surface; }
      `,
    })
    expect(layerOrder(css)).toEqual([
      ...['theme', 'base', 'traits', 'components', 'connections', 'states', 'utilities'],
    ])
    expect(layer(css, 'utilities')).toContain('.p-8')
  })

  test('custom utilities, JS plugins and sources from inlined files keep working', async () => {
    let css = await tw({
      'app.css': `${TAILWIND} @import './ui/ui.css';`,
      'ui/ui.css': `
        @plugin './plugin.js';
        @source './page.html';
        @utility tab { tab-size: 4; }
        @trait code { @apply tab from-plugin; }
        .code { @adopt code; }`,
      'ui/plugin.js': `module.exports = ({ addUtilities }) => addUtilities({ '.from-plugin': { zoom: '2' } })`,
      'ui/page.html': `<div class="mt-7"></div>`,
    })
    expect(layer(css, 'traits')).toContain('tab-size: 4')
    expect(layer(css, 'traits')).toContain('zoom: 2')
    expect(css).toContain('.mt-7')
  })

  test('traits and theme from `@reference` work in a separately built file', async () => {
    let css = await tw({
      'app.css': `@reference './main.css'; .badge { @adopt surface; }`,
      'main.css': `
        ${TAILWIND}
        @theme { --color-brand: #123456; }
        @trait surface { @apply bg-brand; }
        .card { @adopt surface; }`,
    })
    expect(css).toContain(':where(.badge)')
    expect(css).toMatch(/background-color: var\(--color-brand/)
    expect(css).not.toContain('.card')
  })

  test('rebuilds when an imported trait changes', async () => {
    let dir = project({
      'app.css': `${TAILWIND} @import './t.css'; .a { @adopt t; }`,
      't.css': `@trait t { @apply rounded-xl; }`,
    })
    let from = path.join(dir, 'app.css')
    let processor = postcss([traitcss(), tailwind()])
    let run = async () => (await processor.process(fs.readFileSync(from, 'utf8'), { from })).css
    expect(await run()).toContain('var(--radius-xl)')
    write(dir, { 't.css': `@trait t { @apply rounded-sm; }` })
    expect(await run()).toContain('var(--radius-sm)')
  })
})
