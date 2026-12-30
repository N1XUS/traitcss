import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import postcss, { type ChildNode, type Root } from 'postcss'
import { defaultResolve, type Resolve } from './imports.js'
import { ancestors } from './nodes.js'
import { nestUnderClass } from './selectors.js'

export interface Utilities {
  /** The CSS of utilities, by their name in `@apply`. */
  styles: Map<string, ChildNode[]>
  /** Variables that utilities use to work together, e.g. `--tw-shadow`. */
  internal: Set<string>
}

/** At-rules that decide which utilities exist, and what they look like. */
const SETUP = /^(import|tailwind|theme|utility|custom-variant)$/

/** The utilities in the `@apply`s of some nodes. */
export function candidatesOf(params: string): string[] {
  return params.split(/\s+/).filter((name) => name && name !== '!important')
}

/**
 * Ask Tailwind CSS what utilities do. Only used for warnings, so whatever goes
 * wrong here is no reason to fail: unknown utilities are missing in the result.
 */
export async function readUtilities(
  roots: Root[],
  candidates: Set<string>,
  resolve: Resolve = async () => null,
): Promise<Utilities> {
  let utilities: Utilities = { styles: new Map(), internal: new Set() }
  if (candidates.size === 0) return utilities

  let file = roots.at(-1)!.source?.input.file ?? path.resolve('input.css')

  try {
    let { compile } = await loadTailwind(file)

    let setup = postcss.root()
    for (let root of roots) {
      for (let node of root.nodes) {
        if (node.type === 'atrule' && SETUP.test(node.name)) setup.append(node.clone())
      }
    }

    let compiler = await compile(setup.toString(), {
      base: path.dirname(file),
      async loadStylesheet(id, base) {
        let found = (await resolve(id, base)) ?? (await defaultResolve(id, base))
        if (!found) throw new Error(`Can't resolve \`${id}\``)
        let content = await fs.promises.readFile(found, 'utf8')
        return { path: found, base: path.dirname(found), content }
      },
      // Running plugins twice could have side effects. Their utilities stay unknown.
      loadModule: async (id, base) => ({ path: id, base, module: {} }),
    })

    let output = postcss.parse(compiler.build([...candidates]))

    // With `prefix(tw)`, theme variables start with `--tw-` too. Only the
    // internal ones are registered.
    output.walkAtRules('property', ({ params }) => {
      if (params.startsWith('--tw-')) utilities.internal.add(params)
    })

    output.walkRules((rule) => {
      let parents = ancestors(rule)
      if (parents.some((parent) => parent.type === 'rule')) return

      let nested = nestUnderClass(rule.selector, candidates)
      if (!nested) return

      // Variants are around the class, but belong inside of the rule with `@apply`.
      let nodes = rule.clone().nodes
      let wrap = (wrapper: ChildNode & postcss.Container<ChildNode>) => {
        wrapper.append(nodes)
        nodes = [wrapper]
      }
      if (nested.selector !== '&') wrap(postcss.rule({ selector: nested.selector }))
      for (let parent of parents.reverse()) {
        if (parent.type !== 'atrule' || parent.name === 'layer') continue
        wrap(postcss.atRule({ name: parent.name, params: parent.params }))
      }
      utilities.styles.set(nested.name, [...(utilities.styles.get(nested.name) ?? []), ...nodes])
    })
  } catch {
    return { styles: new Map(), internal: new Set() }
  }

  return utilities
}

type Tailwind = Pick<typeof import('tailwindcss'), 'compile'>

/** The version of the project, which isn't always the one next to this package. */
async function loadTailwind(file: string): Promise<Tailwind> {
  try {
    let entry = createRequire(file).resolve('tailwindcss')
    let module = await import(pathToFileURL(entry).href)
    return module.compile ? module : module.default
  } catch {
    return await import('tailwindcss')
  }
}
