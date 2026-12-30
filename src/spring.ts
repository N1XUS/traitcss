import { settleTime, spring, springAt } from './physics.js'

/** Largest difference between the real spring and its `linear()` points. */
const TOLERANCE = 0.002

type Point = [progress: number, value: number]

/**
 * Turn a spring into a CSS easing.
 *
 * `duration` is how long the spring seems to take, in milliseconds. `settle` is
 * when it has come to rest, which is what CSS needs as the duration.
 */
export function createSpring(duration: number, bounce: number) {
  let shape = spring(duration, bounce)
  let settle = settleTime(shape)

  let samples: Point[] = Array.from({ length: 1001 }, (_, i) => {
    let progress = i / 1000
    return [progress, springAt(shape, progress * settle).position]
  })
  samples[samples.length - 1] = [1, 1]

  let points = simplify(samples).map(([progress, value], i, all) => {
    let y = round(value, 4)
    return i === 0 || i === all.length - 1 ? `${y}` : `${y} ${round(progress * 100, 1)}%`
  })

  return { easing: `linear(${points.join(', ')})`, settle: Math.round(settle) }
}

/** Drop points that are on a straight line between others (Douglas-Peucker). */
function simplify(points: Point[]): Point[] {
  let first = points[0]!
  let last = points[points.length - 1]!
  let split = 0
  let furthest = TOLERANCE

  for (let i = 1; i < points.length - 1; i++) {
    let [x, y] = points[i]!
    let expected = first[1] + ((last[1] - first[1]) * (x - first[0])) / (last[0] - first[0])
    let distance = Math.abs(y - expected)
    if (distance > furthest) {
      furthest = distance
      split = i
    }
  }

  if (split === 0) return [first, last]
  return [...simplify(points.slice(0, split + 1)).slice(0, -1), ...simplify(points.slice(split))]
}

function round(value: number, digits: number) {
  return Number(value.toFixed(digits))
}
