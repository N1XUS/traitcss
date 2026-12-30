import { settleTime, springPoints, type Spring } from './physics.js'

/** How far a curve may be off, compared to the size of the movement. */
const TOLERANCE = 0.004

export type Curves = Map<string, { duration: number; easing: string }>

/** The movement of a spring, as options for an animation. */
export function createCurve(shape: Spring, duration: number, curves: Curves = new Map()) {
  // Close enough to look the same.
  let key = `${shape.frequency} ${shape.damping} ${(shape.velocity * duration).toFixed(2)}`
  let curve = curves.get(key)
  if (!curve) {
    let settle = settleTime(shape)
    let swing = Math.max(1, Math.abs(shape.velocity) / shape.frequency)
    let points = springPoints(shape, settle, TOLERANCE * swing).map(
      ({ time, position }) => `${position.toFixed(4)} ${((100 * time) / settle).toFixed(1)}%`,
    )
    curves.set(key, (curve = { duration: settle, easing: `linear(${points})` }))
  }
  return curve
}

export function toNumbers(element: HTMLElement, property: string, value: string): number[] | null {
  if (property === 'translate') {
    let sizes = value.includes('%') ? [element.offsetWidth, element.offsetHeight, 0] : [0, 0, 0]
    let axes = value === 'none' ? [] : splitValues(value)
    return sizes.map((size, i) => {
      let sum = 0
      for (let [, sign, number, unit] of (axes[i] ?? '').matchAll(/([+-]?) ?([\d.e-]+)(px|%)/g)) {
        sum += Number(sign + number!) * (unit === '%' ? size / 100 : 1)
      }
      return sum
    })
  }

  if (property === 'transform') {
    try {
      return [...new DOMMatrix(value).toFloat64Array()]
    } catch {
      return null
    }
  }

  if (value === 'none') return property === 'scale' ? [1, 1, 1] : property === 'rotate' ? [0] : null
  let numbers = (value.match(/-?\d*\.?\d+(e-?\d+)?/g) ?? []).map(Number)
  if (property === 'scale') return [numbers[0]!, numbers[1] ?? numbers[0]!, numbers[2] ?? 1]
  return numbers.length > 0 ? numbers : null
}

/** Spaces separate values, except inside of `calc(50% - 10px)`. */
export function splitValues(value: string) {
  return value.split(/ (?![^(]*\))/)
}
