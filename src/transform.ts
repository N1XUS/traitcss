import type { Root } from 'postcss'
import { loadImports, type Resolve } from './imports.js'
import { expandMotion, expandSprings } from './motion.js'
import type { Warn } from './nodes.js'
import { expandTraits } from './traits.js'

export interface TransformOptions {
  resolve?: Resolve
  /** Called for every imported file that was read. */
  onDependency: (file: string) => void
  onWarning: Warn
}

/** Expand our syntax in place. Returns whether the stylesheet was changed. */
export async function transform(root: Root, options: TransformOptions): Promise<boolean> {
  let loaded = await loadImports(root, options)
  if (!loaded) return false

  // A file without any of our syntax can still use a spring from a reference.
  let springs = expandSprings(root, loaded.references)
  if (!loaded.syntax) return springs.size > 0

  for (let reference of loaded.references) expandMotion(reference, springs, null)
  expandMotion(root, springs, options.onWarning)
  expandTraits(root, loaded, options.onWarning)
  return true
}
