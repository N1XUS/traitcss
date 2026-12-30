import EnhancedResolve from 'enhanced-resolve'
import fs from 'node:fs'
import path from 'node:path'
import postcss, {
  type AtRule,
  type ChildNode,
  type Container,
  type Root,
  type Source,
} from 'postcss'
import valueParser from 'postcss-value-parser'
import { ancestors } from './nodes.js'
import parse from './parser.js'

/** Resolve a stylesheet import from a folder. Unresolved imports are left alone. */
export type Resolve = (id: string, base: string) => Promise<string | null | undefined>

interface Import {
  node: AtRule
  sheet: Sheet
  layer: string | null
  supports: string | null
  media: string | null
}

interface Sheet {
  root: Root
  imports: Map<AtRule, Import>
  /** Whether this file, or a file it imports, uses our syntax. */
  syntax: boolean
}

export interface Loaded {
  /** Whether the stylesheet itself uses our syntax, not only a reference. */
  syntax: boolean
  /** Files loaded with `@reference`. Their traits are known, their CSS is not emitted. */
  references: Root[]
  /** Top-level cascade layers in order of first appearance. */
  layers: string[]
  /** Imported files that Tailwind CSS will inline later, and outside of any layer. */
  unlayered: Root[]
}

const SYNTAX = /^(trait|adopt|connect|spring|motion)$/

// Same resolution as Tailwind CSS, but `card.css` may also mean `./card.css`.
const resolver = EnhancedResolve.ResolverFactory.createResolver({
  fileSystem: new EnhancedResolve.CachedInputFileSystem(fs, 4000),
  useSyncFileSystemCalls: true,
  extensions: ['.css'],
  mainFields: ['style'],
  conditionNames: ['style'],
  preferRelative: true,
})

const defaultResolve: Resolve = async (id, base) => {
  return new Promise((resolve) => {
    resolver.resolve({}, base, id, {}, (error, result) => resolve(error ? null : result || null))
  })
}

// Packages can resolve to a script, e.g. when a bundler picks their main file.
function isStylesheet(file: string | null | undefined): file is string {
  return Boolean(file && /\.(css|pcss|postcss)$/.test(file))
}

export async function resolveStylesheet(id: string, base: string, customResolve?: Resolve) {
  let custom = await customResolve?.(id, base)
  if (isStylesheet(custom)) return path.normalize(custom)

  let file = await defaultResolve(id, base)
  return isStylesheet(file) ? file : null
}

/**
 * Inline the imports that lead to our syntax into `root`. All other imports
 * stay in place, so Tailwind CSS handles them the way it always does.
 *
 * Returns `null` when there is nothing to do for this stylesheet.
 */
export async function loadImports(
  root: Root,
  {
    resolve: customResolve,
    onDependency,
  }: { resolve?: Resolve; onDependency: (file: string) => void },
): Promise<Loaded | null> {
  let rootFile = root.source?.input.file ?? path.resolve('input.css')
  let rootDir = path.dirname(rootFile)
  let cycles: AtRule[] = []
  let referenceNodes: { node: AtRule; dir: string }[] = []

  let resolve = (id: string, base: string) => resolveStylesheet(id, base, customResolve)

  async function load(sheetRoot: Root, file: string, stack: string[]): Promise<Sheet> {
    let dir = path.dirname(file)
    let sheet: Sheet = { root: sheetRoot, imports: new Map(), syntax: false }
    let nodes: AtRule[] = []

    sheetRoot.walkAtRules((node) => {
      if (SYNTAX.test(node.name)) sheet.syntax = true
      if (node.name === 'import') nodes.push(node)
      if (node.name === 'reference') referenceNodes.push({ node, dir })
    })

    for (let node of nodes) {
      let parsed = parseImport(node.params)
      if (!parsed) continue

      let resolved = await resolve(parsed.id, dir)
      if (!resolved) continue

      if (stack.includes(resolved)) {
        cycles.push(node)
        continue
      }

      let child = await read(resolved, stack, node.source)
      if (!child) continue

      sheet.imports.set(node, { node, sheet: child, ...parsed })
      if (child.syntax) sheet.syntax = true

      // This import may end up in the root file, where a relative path or a
      // package that only the imported file depends on resolves differently.
      if (dir !== rootDir) {
        let same = !/^\.{0,2}\//.test(parsed.id) && (await resolve(parsed.id, rootDir)) === resolved
        if (!same) node.params = replaceString(node.params, relativePath(rootDir, resolved))
      }
    }

    return sheet
  }

  async function read(file: string, stack: string[], origin: Source | undefined) {
    let css: string
    try {
      css = await fs.promises.readFile(file, 'utf8')
    } catch {
      return null
    }
    onDependency(file)

    let sheetRoot = parse(css, { from: file })
    let sheet = await load(sheetRoot, file, [...stack, file])
    rebase(sheetRoot, path.dirname(file), rootDir, origin)
    return sheet
  }

  let entry = await load(root, rootFile, [rootFile])
  if (!entry.syntax && referenceNodes.length === 0) return null

  let references: Sheet[] = []
  let seen = new Set<string>()
  // Loading a reference can add more references to the end of this list.
  for (let i = 0; i < referenceNodes.length; i++) {
    let { node, dir } = referenceNodes[i]!
    let parsed = parseImport(node.params)
    let resolved = parsed && (await resolve(parsed.id, dir))
    if (!resolved || seen.has(resolved)) continue
    seen.add(resolved)

    let sheet = await read(resolved, [], node.source)
    if (sheet) references.push(sheet)
  }

  if (!entry.syntax) {
    for (let sheet of references) inline(sheet)
    return {
      syntax: false,
      references: references.map((sheet) => sheet.root),
      layers: [],
      unlayered: [],
    }
  }

  if (cycles[0]) throw cycles[0].error('Circular `@import` detected.', { plugin: 'traitcss' })

  let layers = new Set<string>()
  for (let sheet of [...references, entry]) collectLayers(sheet, sheet.root, layers)

  let unlayered = [...references, entry].flatMap(collectUnlayered)

  for (let sheet of [...references, entry]) inline(sheet)
  hoistExternalImports(root)

  return {
    syntax: true,
    references: references.map((sheet) => sheet.root),
    layers: [...layers],
    unlayered,
  }
}

function parseImport(params: string) {
  let { nodes } = valueParser(params)
  let index = nodes.findIndex((node) => node.type !== 'space')
  let first = nodes[index]

  // `url(…)` imports are never inlined by Tailwind CSS either.
  if (first?.type !== 'string' || /^([a-z][a-z\d+.-]*:|\/\/)/i.test(first.value)) return null

  let layer: string | null = null
  let supports: string | null = null
  let rest = nodes.slice(index + 1).filter((node, i, all) => {
    if (all.slice(0, i).some((n) => !isImportCondition(n))) return true
    if (node.type === 'word' && node.value === 'layer') layer = ''
    else if (node.type === 'function' && node.value === 'layer') {
      layer = valueParser.stringify(node.nodes)
    } else if (node.type === 'function' && node.value === 'supports') {
      supports = valueParser.stringify(node.nodes)
    } else return node.type !== 'space'
    return false
  })

  return {
    id: first.value,
    layer: layer as string | null,
    supports: supports as string | null,
    media: valueParser.stringify(rest).trim() || null,
  }
}

function isImportCondition(node: valueParser.Node) {
  return node.type === 'space' || node.value === 'layer' || node.value === 'supports'
}

function inline(sheet: Sheet) {
  for (let { node, sheet: child, layer, supports, media } of sheet.imports.values()) {
    if (!child.syntax) continue
    inline(child)

    let nodes: ChildNode[] = child.root.nodes.filter(
      (n) => !(n.type === 'atrule' && n.name === 'charset'),
    )

    let wrap = (name: string, params: string) => {
      let wrapper = postcss.atRule({ name, params, source: node.source })
      wrapper.append(nodes)
      nodes = [wrapper]
    }
    if (layer !== null) wrap('layer', layer)
    if (media !== null) wrap('media', media)
    if (supports !== null) wrap('supports', supports.startsWith('(') ? supports : `(${supports})`)

    node.replaceWith(nodes)
  }
}

/** `@import url(…)` is only valid at the top, but inlining can put rules before it. */
function hoistExternalImports(root: Root) {
  let external: AtRule[] = []
  let anchor: ChildNode | null = null

  for (let node of root.nodes) {
    let isImport = node.type === 'atrule' && node.name === 'import'
    if (isImport && !parseImport((node as AtRule).params)) {
      if (anchor) external.push(node as AtRule)
    } else if (node.type !== 'comment' && !(node.type === 'atrule' && node.name === 'charset')) {
      anchor ??= node
    }
  }

  for (let node of external) anchor!.before(node)
}

function collectLayers(sheet: Sheet, container: Container, layers: Set<string>) {
  // `ui.base` lives in `ui`, and that's the one with a position among the others.
  let add = (name: string) => name.trim() && layers.add(name.trim().split('.')[0]!)

  container.each((node) => {
    if (node.type === 'atrule' && node.name === 'layer') {
      node.params.split(',').forEach(add)
    } else if (node.type === 'atrule' && node.name === 'import') {
      let imported = sheet.imports.get(node)
      if (imported && imported.layer === null) {
        collectLayers(imported.sheet, imported.sheet.root, layers)
      } else {
        add(imported?.layer ?? node.params.match(/\blayer\(([^)]*)\)/)?.[1] ?? '')
      }
    } else if ('nodes' in node && node.nodes) {
      collectLayers(sheet, node, layers)
    }
  })
}

function collectUnlayered(sheet: Sheet): Root[] {
  return [...sheet.imports.values()].flatMap(({ node, sheet: child, layer, media }) => {
    if (layer !== null || /(^|\s)reference(\s|$)/.test(media ?? '')) return []
    if (ancestors(node).some((p) => p.type === 'atrule' && p.name === 'layer')) return []
    // Files with our syntax become part of the root file.
    return [...(child.syntax ? [] : [child.root]), ...collectUnlayered(child)]
  })
}

export function relativePath(from: string, to: string): string {
  let relative = path.relative(from, to).replaceAll('\\', '/')
  return relative.startsWith('.') ? relative : `./${relative}`
}

/** Replace the first quoted string in `params`, and keep its quotes. */
function replaceString(params: string, value: string): string {
  return params.replace(/(["']).*?\1/, (_, quote: string) => quote + value + quote)
}

/** Make the relative paths in a stylesheet relative to another folder. */
function rebase(root: Root, from: string, to: string, origin: Source | undefined) {
  if (from === to) return

  let move = (value: string) => relativePath(to, path.resolve(from, value))

  // Later plugins, Tailwind CSS included, use the source of a node to find out
  // what its paths are relative to. Point it at the root file, or they would
  // rebase the same path again.
  let update = (node: ChildNode) => {
    if (origin) node.source = origin
  }

  root.walkAtRules(/^(source|plugin|config)$/, (node) => {
    let value = node.params.match(/^(?:not\s+)?(["'])(.*)\1$/)?.[2]
    if (!value || path.isAbsolute(value)) return
    // Plugins and configs without a leading dot are packages, sources aren't.
    if (node.name !== 'source' && !value.startsWith('.')) return
    node.params = replaceString(node.params, move(value))
    update(node)
  })

  root.walkAtRules(/^(import|tailwind|reference)$/, (node) => {
    if (node.name === 'reference') {
      let id = parseImport(node.params)?.id
      if (id?.startsWith('.')) node.params = replaceString(node.params, move(id))
    }
    node.params = node.params.replace(
      /\bsource\(\s*(["'])(.*?)\1\s*\)/,
      (match, quote: string, value: string) =>
        path.isAbsolute(value) ? match : `source(${quote}${move(value)}${quote})`,
    )
  })

  root.walkDecls((node) => {
    if (!/(url|image-set)\(/i.test(node.value)) return

    let changed = false
    let replace = (child: valueParser.Node | undefined) => {
      if (child?.type !== 'string' && child?.type !== 'word') return
      // Absolute paths, protocols, fragments and bundler aliases stay as they are.
      if (/^([a-z][a-z\d+.-]*:|[/#~@])/i.test(child.value)) return
      child.value = move(child.value)
      changed = true
    }

    let value = valueParser(node.value)
    value.walk((child) => {
      if (child.type !== 'function') return
      let name = child.value.toLowerCase()
      if (name === 'url') {
        replace(child.nodes[0])
        return false
      }
      if (name.endsWith('image-set')) {
        child.nodes.filter((n) => n.type === 'string').forEach(replace)
      }
    })

    if (changed) {
      node.value = value.toString()
      update(node)
    }
  })
}
