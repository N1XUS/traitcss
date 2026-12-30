import { describe, expect, test } from 'vitest'
import { settleTime, spring, springAt, springPoints } from '../src/physics.js'
import { createSpring } from '../src/spring.js'

/** Simulate the spring step by step, independent of the formula in the source. */
function simulate(duration: number, bounce: number, until: number) {
  let stiffness = (2 * Math.PI) / (duration / 1000)
  let damping = 2 * (1 - bounce) * stiffness
  let [x, v, dt] = [0, 0, 1e-6]
  for (let t = 0; t < until / 1000; t += dt) {
    v += (stiffness ** 2 * (1 - x) - damping * v) * dt
    x += v * dt
  }
  return x
}

/** Read a value from `linear(…)`, the way a browser does. */
function readLinear(easing: string, progress: number) {
  let points = easing
    .slice('linear('.length, -1)
    .split(', ')
    .map((point) => point.split(' '))
    .map(([y, x], i) => ({ y: Number(y), x: x ? parseFloat(x) / 100 : i === 0 ? 0 : 1 }))
  let next = points.findIndex((point) => point.x >= progress)
  if (next <= 0) return points[0]!.y
  let [a, b] = [points[next - 1]!, points[next]!]
  return a.y + ((b.y - a.y) * (progress - a.x)) / (b.x - a.x)
}

describe('createSpring', () => {
  test.each([
    [300, 0],
    [300, 0.2],
    [500, 0.5],
    [250, 0.8],
  ])('matches a simulated spring (%d ms, bounce %d)', (duration, bounce) => {
    let { easing, settle } = createSpring(duration, bounce)
    for (let progress of [0.05, 0.1, 0.2, 0.35, 0.5, 0.75, 0.95]) {
      let expected = simulate(duration, bounce, settle * progress)
      expect(Math.abs(readLinear(easing, progress) - expected)).toBeLessThan(0.005)
    }
  })

  test('starts at 0, ends at 1, and stays small', () => {
    for (let bounce of [0, 0.2, 0.5, 0.8]) {
      let { easing } = createSpring(300, bounce)
      expect(easing).toMatch(/^linear\(0, .*, 1\)$/)
      expect(easing.length).toBeLessThan(1200)
    }
  })

  test('only overshoots with bounce', () => {
    let peak = (bounce: number) => {
      let { easing } = createSpring(300, bounce)
      return Math.max(...easing.match(/(?<=[(,] ?)-?[\d.]+/g)!.map(Number))
    }
    expect(peak(0)).toBe(1)
    expect(peak(0.4)).toBeGreaterThan(1.05)
  })
})

describe('springAt', () => {
  test.each([
    [0, 0.01],
    [0, -0.02],
    [0.2, 0.02],
    [0.2, -0.02],
    [0.6, -0.05],
  ])('starts with the given speed (bounce %d, speed %d)', (bounce, velocity) => {
    let shape = spring(300, bounce, velocity)
    expect(springAt(shape, 0).position).toBeCloseTo(0, 10)
    expect(springAt(shape, 0).speed).toBeCloseTo(velocity, 10)

    // The speed is the derivative of the position.
    for (let time of [10, 80, 250]) {
      let step = 0.001
      let change = springAt(shape, time + step).position - springAt(shape, time - step).position
      expect(springAt(shape, time).speed).toBeCloseTo(change / (2 * step), 6)
    }

    let settle = settleTime(shape)
    for (let time = settle; time < settle * 2; time += 5) {
      expect(Math.abs(springAt(shape, time).position - 1)).toBeLessThan(0.0011)
    }
  })

  test.each([
    [0, 0],
    [0, -0.08],
    [0.3, 0],
    [0.3, -0.03],
    [0.3, 0.05],
    [0.7, -0.03],
  ])('needs few points (bounce %d, speed %d)', (bounce, velocity) => {
    let shape = spring(500, bounce, velocity)
    let settle = settleTime(shape)
    let points = springPoints(shape, settle, 0.004)

    let furthest = 0
    for (let i = 1; i < points.length; i++) {
      let [a, b] = [points[i - 1]!, points[i]!]
      for (let part = 0.1; part < 1; part += 0.1) {
        let line = a.position + (b.position - a.position) * part
        let real = springAt(shape, a.time + (b.time - a.time) * part).position
        furthest = Math.max(furthest, Math.abs(line - real))
      }
    }
    expect(furthest).toBeLessThan(0.0045)
    expect(points.length).toBeLessThan(velocity === 0 && bounce < 0.5 ? 30 : 70)
  })
})
