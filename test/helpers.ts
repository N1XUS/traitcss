import { Features, transform } from 'lightningcss'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import postcss, { type AcceptedPlugin } from 'postcss'
import { onTestFinished } from 'vitest'
import traitcss from '../src/index.js'

export type Files = Record<string, string>

/** Write `files` to a temporary folder that is removed when the test ends. */
export function project(files: Files, parent = os.tmpdir()): string {
  let dir = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'traitcss-')))
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }))
  write(dir, files)
  return dir
}

export function write(dir: string, files: Files) {
  for (let [name, content] of Object.entries(files)) {
    let file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
}

/** Flatten nesting and formatting, so output can be compared by meaning. */
export function normalize(css: string): string {
  return transform({
    filename: 'test.css',
    code: Buffer.from(css),
    include: Features.Nesting,
    targets: { chrome: 111 << 16, safari: (16 << 16) | (4 << 8), firefox: 128 << 16 },
  }).code.toString()
}

/** Run `app.css` through the plugin, followed by any `after` plugins. */
export async function build(input: string | Files, after: AcceptedPlugin[] = []) {
  let dir = project(typeof input === 'string' ? { 'app.css': input } : input)
  let from = path.join(dir, 'app.css')
  let result = await postcss([traitcss(), ...after]).process(fs.readFileSync(from, 'utf8'), {
    from,
    to: from,
  })
  return {
    dir,
    css: result.css,
    warnings: result.warnings().map((w) => w.toString()),
    dependencies: result.messages
      .filter((m) => m.type === 'dependency')
      .map((m) => path.relative(dir, m.file)),
  }
}

export async function expand(input: string | Files) {
  return normalize((await build(input)).css)
}
