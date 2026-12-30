import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { build } from 'vite'
import { expect, onTestFinished, test } from 'vitest'

const runtime = path.resolve(import.meta.dirname, '../src/runtime.ts')

test.each([
  ['on its own', '', 3700],
  ['with layout', 'layout, snapTo', 5100],
])('the runtime stays small %s', async (_, names, limit) => {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'traitcss-size-'))
  onTestFinished(() => fs.rmSync(dir, { recursive: true }))
  let input = path.join(dir, 'main.js')
  fs.writeFileSync(
    input,
    `import ${JSON.stringify(runtime)}
    import { ${names} } from ${JSON.stringify(runtime)}
    window.used = [${names}]`,
  )

  let result = await build({
    configFile: false,
    logLevel: 'silent',
    root: dir,
    build: { write: false, rollupOptions: { input } },
  })
  let { output } = result as { output: { code: string }[] }
  let size = gzipSync(output[0]!.code).length
  expect(size).toBeGreaterThan(2000)
  expect(size).toBeLessThan(limit)
})
