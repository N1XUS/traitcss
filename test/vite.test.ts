import tailwind from '@tailwindcss/vite'
import path from 'node:path'
import { build, createServer, type InlineConfig } from 'vite'
import { expect, onTestFinished, test, vi } from 'vitest'
import traitcss from '../src/vite.js'
import { project, write, type Files } from './helpers.js'

const root = path.resolve(import.meta.dirname, '..')
const TAILWIND = `@import "${root}/node_modules/tailwindcss/index.css" source(none);`

const FILES: Files = {
  'main.js': `import './app.css'`,
  'app.css': `${TAILWIND} @import '@/ui/traits.css'; @import './ui/card.css';`,
  'ui/traits.css': `
    @trait surface { @apply rounded-xl bg-white; @state off { opacity: 0.5; } }`,
  'ui/card.css': `.card { @adopt surface { off: &:disabled; } background-image: url(./bg.svg); }`,
  'ui/bg.svg': `<svg xmlns="http://www.w3.org/2000/svg"/>`,
}

function config(dir: string, plugins: InlineConfig['plugins']): InlineConfig {
  return {
    root: dir,
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: { '@': dir } },
    plugins,
  }
}

async function bundle(files: Files, plugins: InlineConfig['plugins']) {
  let dir = project(files)
  let result = await build({
    ...config(dir, plugins),
    build: { write: false, rollupOptions: { input: path.join(dir, 'main.js') } },
  })
  if (Array.isArray(result) || !('output' in result)) throw new Error('Unexpected result')
  let asset = result.output.find((file) => file.fileName.endsWith('.css'))
  return String(asset?.type === 'asset' ? asset.source : '')
}

test.each([
  ['before', () => [traitcss(), tailwind()]],
  ['after', () => [tailwind(), traitcss()]],
])('builds when listed %s Tailwind CSS', async (_, plugins) => {
  let css = await bundle(FILES, plugins())
  expect(css).toMatch(/:where\(\.card\)\{[^}]*border-radius:var\(--radius-xl\)/)
  expect(css).toContain(':where(.card:disabled){opacity:.5}')
  expect(css).toContain('data:image/svg+xml')
  expect(css).not.toMatch(/@(trait|adopt|state|apply)\b/)
})

test.each([
  '@spring s { duration: 1s; } .a { @apply ease-s; @motion { interrupt: carry; } }',
  '.a { @motion { drag: y; snap: 0 100%; } }',
  '@spring s { duration: 1s; } .a { @motion { layout: s; } }',
])('warns without the runtime: %s', async (css) => {
  let run = async (js: string) => {
    let dir = project({ 'main.js': js, 'app.css': `${TAILWIND} ${css}` })
    let warnings: string[] = []
    await build({
      ...config(dir, [traitcss(), tailwind()]),
      resolve: { alias: { 'traitcss/motion': path.join(root, 'src/runtime.ts') } },
      build: {
        write: false,
        rollupOptions: {
          input: path.join(dir, 'main.js'),
          onwarn: (warning) => void warnings.push(warning.message),
        },
      },
    })
    return warnings.join()
  }
  expect(await run(`import './app.css'`)).toContain("import 'traitcss/motion'")
  expect(await run(`import './app.css'; import 'traitcss/motion'`)).toBe('')
})

test('rebuilds in dev when an imported trait changes', async () => {
  let dir = project(FILES)
  let server = await createServer({
    ...config(dir, [traitcss(), tailwind()]),
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true },
  })
  onTestFinished(() => server.close())

  let load = async () => (await server.transformRequest('/app.css'))!.code
  expect(await load()).toContain('var(--radius-xl)')

  // The watcher has to be ready, or it takes the edit for the initial state.
  await vi.waitFor(() => {
    expect(server.watcher.getWatched()[path.join(dir, 'ui')]).toContain('traits.css')
  })
  write(dir, { 'ui/traits.css': FILES['ui/traits.css']!.replace('rounded-xl', 'rounded-sm') })
  await vi.waitFor(async () => expect(await load()).toContain('var(--radius-sm)'), 3000)

  // No trait syntax left at all, while `app.css` itself is still the same.
  write(dir, { 'ui/traits.css': '.plain { top: 1px; }', 'ui/card.css': '.card { top: 2px; }' })
  await vi.waitFor(async () => {
    let css = await load()
    expect(css).toContain('.plain')
    expect(css).not.toContain(':where(.card)')
  }, 3000)
}, 10_000)

test('only touches CSS, including Vue style blocks', async () => {
  let handler = traitcss().transform as unknown as { handler: Function }
  let code = '@trait a { color: red; }'
  expect(await handler.handler.call({}, code, '/app.css?raw')).toBeUndefined()
  expect(await handler.handler.call({}, code, '/app.js')).toBeUndefined()
  for (let id of ['/app.css', '/App.vue?vue&type=style&index=0&lang.css']) {
    let result = await handler.handler.call({}, code, id)
    expect(result.code).not.toContain('@trait')
  }
})

test('connects marked elements across CSS modules', async () => {
  let css = await bundle(
    {
      'main.js': `
        import group from './group.module.css'
        import button from './button.module.css'
        console.log(group, button)`,
      'traits.css': '@trait groupable {}',
      'group.module.css': `
        @reference './traits.css';
        .group { @connect groupable marked { border-radius: 0; } }`,
      'button.module.css': '.button { border-radius: 8px; }',
    },
    [traitcss(), tailwind()],
  )
  expect(css).toMatch(
    /\._group_\w+>:where\(\[data-trait~=["']?groupable["']?\]\)\{border-radius:0\}/,
  )
})

// Vite resolves `tailwindcss` to a script, and not to its stylesheet.
test('warns about conflicting utilities when Tailwind CSS is a package', async () => {
  let dir = project(
    {
      'main.js': `import './app.css'`,
      'app.css': `
        @import 'tailwindcss' source(none);
        @trait a { @apply rounded-xl; }
        @trait b { @apply rounded-none; }
        .x { @adopt a, b; }`,
    },
    path.join(root, 'node_modules'),
  )
  let warnings: string[] = []
  await build({
    ...config(dir, [traitcss(), tailwind()]),
    build: {
      write: false,
      rollupOptions: {
        input: path.join(dir, 'main.js'),
        onwarn: (warning) => warnings.push(warning.message),
      },
    },
  })
  expect(warnings.join()).toContain('`a` applies `rounded-xl`')
})
