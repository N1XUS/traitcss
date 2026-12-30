import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import postcss from 'postcss'
import type { Plugin, ResolvedConfig } from 'vite'
import { relativePath } from './imports.js'
import type { Options } from './index.js'
import parse from './parser.js'
import { transform } from './transform.js'

// The same files `@tailwindcss/vite` looks at, including `<style>` blocks.
const CSS_FILE = /\.css(?:\?.*)?$|&lang\.css|[?&]index=\d+\.css$/
const IGNORED = /\/\.vite\/|[?&](?:worker|sharedworker|raw|url)\b|\?commonjs-proxy/

const RUNTIME = /[\\/]traitcss[\\/](dist|src)[\\/]runtime\.[jt]s/

/** Vite plugin. Works next to `@tailwindcss/vite`, in any order. */
export default function traitcss(options: Options = {}): Plugin {
  let config: ResolvedConfig | undefined
  let markers = new Map<string, Marker>()
  let needsRuntime = false

  return {
    name: 'traitcss',
    enforce: 'pre',
    configResolved(resolved) {
      config = resolved
    },
    transform: {
      // Tailwind CSS drops syntax it doesn't know, so this has to run first.
      order: 'pre',
      async handler(code, id) {
        if (!CSS_FILE.test(id) || IGNORED.test(id)) return
        if (!/@(import|reference|trait|adopt|connect|spring|motion)\b/.test(code)) return

        let file = path.resolve(id.replace(/\?.*$/, ''))
        let root = parse(code, { from: file })

        let changed = await transform(root, {
          resolve: async (request, base) => {
            let resolved = await options.resolve?.(request, base)
            if (resolved) return resolved

            // Support aliases. Vite resolves relative to a file, not a folder.
            let found = await this.resolve(request, path.join(base, '__placeholder__.css'))
            return found && !found.external ? found.id.replace(/\?.*$/, '') : null
          },
          onDependency: (dependency) => this.addWatchFile(dependency),
          onWarning: (message) => this.warn(message),
        })

        if (config && (config.command === 'serve' || config.build.watch)) {
          let key = `${this.environment?.name ?? ''}:${id}`
          let marker = markers.get(key)
          if (!marker && changed) markers.set(key, (marker = new Marker(config.cacheDir, key)))
          marker?.update(changed ? root.toString() : code)
          if (changed) root.append(marker!.import(file))
        }

        if (!changed) return

        let result = root.toResult({
          from: file,
          to: file,
          map: { inline: false, annotation: false },
        })
        if (/--motion-(interrupt|drag|layout)/.test(result.css)) needsRuntime = true
        return { code: result.css, map: result.map.toString() }
      },
    },
    buildEnd() {
      if (!needsRuntime || !config || config.command === 'serve' || config.build.ssr) return
      if (this.environment?.config.consumer === 'server') return
      if ([...this.getModuleIds()].some((id) => RUNTIME.test(id))) return
      this.warn(
        "`interrupt`, `drag` and `layout` have no effect without the runtime. Add `import 'traitcss/motion'`.",
      )
    },
  }
}

/**
 * Makes `@tailwindcss/vite` rebuild when an inlined file changes.
 *
 * Up to 4.3.5 it only compares the timestamps of files it imported by itself,
 * and serves the previous CSS even if its input is different. So it gets to
 * import an empty file, that has a new timestamp whenever the input changes.
 *
 * Can be removed once those versions are no longer supported, see
 * https://github.com/tailwindlabs/tailwindcss/pull/20700
 */
class Marker {
  private file: string
  private content: string | null = null
  private time = 0

  constructor(cacheDir: string, key: string) {
    let name = createHash('sha256').update(key).digest('hex').slice(0, 16)
    this.file = path.join(cacheDir, 'traitcss', `${name}.css`)
  }

  update(content: string) {
    if (content === this.content) return
    this.content = content
    this.time = Math.max(Date.now(), this.time + 1)

    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, '')
    fs.utimesSync(this.file, this.time / 1000, this.time / 1000)
  }

  import(from: string) {
    return postcss.atRule({
      name: 'import',
      params: JSON.stringify(relativePath(path.dirname(from), this.file)),
    })
  }
}
