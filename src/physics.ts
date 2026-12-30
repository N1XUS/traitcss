/** How close to the target counts as arrived. 1 px for a 1000 px movement. */
const REST = 0.001

export interface Spring {
  /** Radians per millisecond. */
  frequency: number
  /** 1 doesn't overshoot, close to 0 swings for a long time. */
  damping: number
  /** Speed at the start, where 1 is the whole distance in one millisecond. */
  velocity: number
}

/** `duration` is how long the spring seems to take, in milliseconds. */
export function spring(duration: number, bounce: number, velocity = 0): Spring {
  return { frequency: (2 * Math.PI) / duration, damping: 1 - bounce, velocity }
}

/** Position and speed of a spring that moves from 0 to 1. */
export function springAt({ frequency, damping, velocity }: Spring, time: number) {
  let decay = Math.exp(-damping * frequency * time)

  if (damping === 1) {
    let slope = velocity - frequency
    let distance = (slope * time - 1) * decay
    return { position: 1 + distance, speed: slope * decay - frequency * distance }
  }

  let damped = frequency * Math.sqrt(1 - damping ** 2)
  let swing = (velocity - damping * frequency) / damped
  let cos = Math.cos(damped * time)
  let sin = Math.sin(damped * time)
  let distance = decay * (swing * sin - cos)
  return {
    position: 1 + distance,
    speed: decay * damped * (swing * cos + sin) - damping * frequency * distance,
  }
}

/**
 * Largest distance to the target that is possible from `time` on, and how much
 * the curve can bend there at most.
 */
function outline({ frequency, damping, velocity }: Spring, time: number) {
  let decay = Math.exp(-damping * frequency * time)
  if (damping === 1) {
    let slope = Math.abs(velocity - frequency)
    let distance = (1 + slope * time) * decay
    return { distance, bend: frequency ** 2 * distance + 2 * frequency * slope * decay }
  }
  let damped = frequency * Math.sqrt(1 - damping ** 2)
  let distance = Math.hypot(1, (velocity - damping * frequency) / damped) * decay
  return { distance, bend: frequency ** 2 * distance }
}

/** When the spring has come to rest, in milliseconds. */
export function settleTime(shape: Spring) {
  let low = 0
  let high = 1 / shape.frequency
  while (outline(shape, high).distance > REST) high *= 2
  while (high - low > 0.01) {
    let middle = (low + high) / 2
    if (outline(shape, middle).distance > REST) low = middle
    else high = middle
  }
  return high
}

/**
 * As few points as possible, so that straight lines between them are not off by
 * more than `tolerance`. Safari gets slow with many points on many elements.
 */
export function springPoints(shape: Spring, settle: number, tolerance: number) {
  let points: { time: number; position: number }[] = []
  for (let time = 0; time < settle;) {
    points.push({ time, position: springAt(shape, time).position })
    // A line across a curve that bends by `b` is off by `b * length ** 2 / 8`.
    time += Math.sqrt((8 * tolerance) / outline(shape, time).bend)
  }
  points.push({ time: settle, position: 1 })
  return points
}
