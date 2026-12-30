import type { Plugin } from 'postcss'
import type { Resolve } from './imports.js'
import { transform } from './transform.js'

export type { Resolve }

export interface Options {
  /** Resolve an import before the default resolution, e.g. to support aliases. */
  resolve?: Resolve
}

/** PostCSS plugin. Put it before `@tailwindcss/postcss`. */
export default function traitcss(options: Options = {}): Plugin {
  return {
    postcssPlugin: 'traitcss',
    async Once(root, { result }) {
      await transform(root, {
        resolve: options.resolve,
        onDependency(file) {
          result.messages.push({
            type: 'dependency',
            plugin: 'traitcss',
            file,
            parent: result.opts.from,
          })
        },
        onWarning(message, node) {
          result.warn(message, { node })
        },
      })
    },
  }
}

traitcss.postcss = true
