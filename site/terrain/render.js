// Renders the mountain of the demo page and measures its runs.
// node site/terrain/render.js [width]   (4000 for the real thing, 1200 for a look)
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'

const OUT = path.resolve(import.meta.dirname, '..')
const W = Number(process.argv[2] ?? 4000)
// Goes on to the right by a third, as the list of runs covers that side.
const EXTENT = 1.35
const FRAME = 0.68
const ASPECT = FRAME / EXTENT
const H = Math.round(W * ASPECT)
const SS = 2
const N = 1024
// World: x and y from 0 to 1 are 5 km. Heights use the same unit.
const KM = 5
const VALLEY = 1420
// Panorama maps draw mountains taller than they are. So does this one.
const TALLER = 2

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const mix = (a, b, t) => a + (b - a) * t
const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a))
  return t * t * (3 - 2 * t)
}

let seed = 7
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const perm = Array.from({ length: 256 }, (_, i) => i)
for (let i = 255; i > 0; i--) {
  const j = Math.floor(random() * (i + 1))
  ;[perm[i], perm[j]] = [perm[j], perm[i]]
}
const lattice = (x, y) => perm[(perm[x & 255] + y) & 255] / 255
const noise = (x, y) => {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const u = x - xi
  const v = y - yi
  const a = u * u * u * (u * (u * 6 - 15) + 10)
  const b = v * v * v * (v * (v * 6 - 15) + 10)
  return mix(
    mix(lattice(xi, yi), lattice(xi + 1, yi), a),
    mix(lattice(xi, yi + 1), lattice(xi + 1, yi + 1), a),
    b,
  )
}
const fbm = (x, y, octaves) => {
  let sum = 0
  let amp = 0.5
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise(x, y)
    x = x * 2.03 + 17.1
    y = y * 2.03 + 9.7
    amp *= 0.5
  }
  return sum
}
const ridged = (x, y, octaves) => {
  let sum = 0
  let amp = 0.5
  let prev = 1
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise(x, y) * 2 - 1)
    sum += n * n * amp * prev
    prev = n
    x = x * 2.1 + 5.3
    y = y * 2.1 + 11.9
    amp *= 0.5
  }
  return sum
}

// --- Terrain ---------------------------------------------------------------

const PEAKS = [
  { x: 0.55, y: 0.7, h: 0.205, r: 0.17 },
  { x: 0.27, y: 0.66, h: 0.12, r: 0.17 },
  { x: 0.8, y: 0.68, h: 0.145, r: 0.16 },
  { x: 0.41, y: 0.8, h: 0.13, r: 0.14 },
  { x: 0.68, y: 0.84, h: 0.13, r: 0.14 },
  { x: 0.04, y: 0.78, h: 0.12, r: 0.2 },
  { x: 0.98, y: 0.82, h: 0.12, r: 0.2 },
]

const height = new Float32Array(N * N)
for (let j = 0; j < N; j++) {
  for (let i = 0; i < N; i++) {
    const x = i / N
    const y = j / N
    const wx = x + (fbm(x * 4, y * 4, 4) - 0.47) * 0.13
    const wy = y + (fbm(x * 4 + 40, y * 4 + 40, 4) - 0.47) * 0.13
    let z = smooth(0.05, 0.75, wy) * 0.11
    for (const p of PEAKS) {
      const d = Math.hypot(wx - p.x, (wy - p.y) * 0.85) / p.r
      z += p.h * Math.exp(-Math.pow(d, 1.15) * 1.15)
    }
    const rough = smooth(0.02, 0.24, z)
    z += (ridged(wx * 5, wy * 5, 5) - 0.35) * 0.1 * rough
    z += (fbm(x * 9, y * 9, 5) - 0.47) * 0.03 * smooth(0.02, 0.4, y)
    height[j * N + i] = Math.max(z, 0) + fbm(x * 5, y * 5, 3) * 0.01
  }
}

/** Rain: drops run downhill, take soil where they are fast, leave it where they slow down. */
function erode(drops) {
  const at = (x, y) => {
    const i = Math.floor(x)
    const j = Math.floor(y)
    const u = x - i
    const v = y - j
    const k = j * N + i
    const a = height[k]
    const b = height[k + 1]
    const c = height[k + N]
    const d = height[k + N + 1]
    return [
      a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v,
      (b - a) * (1 - v) + (d - c) * v,
      (c - a) * (1 - u) + (d - b) * u,
    ]
  }
  const S = N
  for (let n = 0; n < drops; n++) {
    let x = 2 + random() * (N - 5)
    let y = 2 + random() * (N - 5)
    let dx = 0
    let dy = 0
    let speed = 1
    let water = 1
    let soil = 0
    for (let life = 0; life < 40; life++) {
      const [z, gx, gy] = at(x, y)
      dx = dx * 0.08 - gx * S * 0.92
      dy = dy * 0.08 - gy * S * 0.92
      const len = Math.hypot(dx, dy)
      if (len < 1e-6) break
      dx /= len
      dy /= len
      const nx = x + dx
      const ny = y + dy
      if (nx < 2 || ny < 2 || nx > N - 3 || ny > N - 3) break
      const drop = (at(nx, ny)[0] - z) * S
      const capacity = Math.max(-drop * speed * water * 3, 0.01)
      const i = Math.floor(x)
      const j = Math.floor(y)
      const u = x - i
      const v = y - j
      const k = j * N + i
      if (soil > capacity || drop > 0) {
        const put = (drop > 0 ? Math.min(drop, soil) : (soil - capacity) * 0.3) / S
        soil -= put * S
        height[k] += put * (1 - u) * (1 - v)
        height[k + 1] += put * u * (1 - v)
        height[k + N] += put * (1 - u) * v
        height[k + N + 1] += put * u * v
      } else {
        const take = Math.min((capacity - soil) * 0.3, -drop) / S
        soil += take * S
        for (let b = -2; b <= 2; b++)
          for (let a = -2; a <= 2; a++)
            height[k + b * N + a] -= (take * Math.max(0, 2.5 - Math.hypot(a, b))) / 22.3
      }
      speed = Math.sqrt(Math.max(0.01, speed * speed - drop * 4))
      water *= 0.985
      x = nx
      y = ny
    }
  }
}
console.time('terrain')
erode(420000)
console.timeEnd('terrain')

/** Outside of the map it repeats mirrored, as the ranges behind. */
const mirror = (v) => {
  const m = Math.abs(v) % 2
  return m > 1 ? 2 - m : m
}
function sample(grid, x, y) {
  const fx = clamp(mirror(x) * N, 0, N - 1.001)
  const fy = clamp(mirror(y) * N, 0, N - 1.001)
  const i = Math.floor(fx)
  const j = Math.floor(fy)
  const u = fx - i
  const v = fy - j
  const k = j * N + i
  return (
    (grid[k] * (1 - u) + grid[k + 1] * u) * (1 - v) +
    (grid[k + N] * (1 - u) + grid[k + N + 1] * u) * v
  )
}
const ground = (x, y) => sample(height, x, y) * (x > 1 ? 1 - 0.5 * smooth(1, 1.25, x) : 1)

// --- Camera ----------------------------------------------------------------

const CAM = { x: 0.52, y: -0.78, z: 0.2 }
const F = 1.24
const HORIZON = 0.475
/** World to image, both from 0 to 1. */
const project = (x, y, z) => {
  const depth = y - CAM.y
  return [(0.5 + (F * (x - CAM.x)) / depth) / EXTENT, HORIZON - ((F / FRAME) * (z - CAM.z)) / depth]
}
const visible = (x, y) => {
  const z = ground(x, y) + 0.002
  for (let t = 0.02; t < 0.5; t += 0.006) {
    const px = mix(x, CAM.x, t)
    const py = mix(y, CAM.y, t)
    if (py < -0.05) break
    if (ground(px, py) > mix(z, CAM.z, t)) return false
  }
  return true
}

// --- Runs and lifts --------------------------------------------------------

const RUNS = [
  {
    id: 'needle-face',
    name: 'Needle Face',
    via: [
      [0.545, 0.64],
      [0.5, 0.36],
    ],
  },
  {
    id: 'long-shadow',
    name: 'Long Shadow',
    via: [
      [0.545, 0.64],
      [0.62, 0.42],
      [0.655, 0.2],
    ],
  },
  {
    id: 'home-run',
    name: 'Home Run',
    via: [
      [0.5, 0.36],
      [0.43, 0.2],
      [0.47, 0.06],
    ],
  },
  {
    id: 'larch-alley',
    name: 'Larch Alley',
    via: [
      [0.5, 0.36],
      [0.56, 0.2],
      [0.47, 0.06],
    ],
  },
  {
    id: 'sunny-side',
    name: 'Sunny Side',
    via: [
      [0.29, 0.56],
      [0.22, 0.38],
      [0.34, 0.24],
    ],
  },
  {
    id: 'smuggler',
    name: 'Smuggler',
    via: [
      [0.29, 0.56],
      [0.35, 0.42],
      [0.34, 0.24],
    ],
  },
  {
    id: 'east-bowl',
    name: 'East Bowl',
    via: [
      [0.77, 0.6],
      [0.83, 0.4],
      [0.655, 0.2],
    ],
  },
  {
    id: 'first-light',
    name: 'First Light',
    via: [
      [0.77, 0.6],
      [0.72, 0.42],
      [0.655, 0.2],
    ],
  },
  {
    id: 'village-mile',
    name: 'Village Mile',
    via: [
      [0.34, 0.24],
      [0.4, 0.13],
      [0.47, 0.06],
    ],
  },
  {
    id: 'last-chair',
    name: 'Last Chair',
    via: [
      [0.655, 0.2],
      [0.58, 0.11],
      [0.47, 0.06],
    ],
  },
]
const LIFTS = [
  { id: 'gondola', name: 'Village Gondola', from: [0.465, 0.055], to: [0.5, 0.365] },
  { id: 'needle', name: 'Needle Express', from: [0.505, 0.365], to: [0.545, 0.645] },
  { id: 'west', name: 'West Chair', from: [0.335, 0.235], to: [0.285, 0.565] },
  { id: 'east', name: 'East Chair', from: [0.66, 0.195], to: [0.775, 0.605] },
]

const G = 256
const seen = new Uint8Array(G * G)
for (let j = 0; j < G; j++)
  for (let i = 0; i < G; i++) seen[j * G + i] = visible(i / G, j / G) ? 1 : 0

/** Cheapest way down: never up, not over cliffs, in sight of the camera. */
function route([ax, ay], [bx, by], taken) {
  const start = Math.round(ay * G) * G + Math.round(ax * G)
  const goal = Math.round(by * G) * G + Math.round(bx * G)
  const cost = new Float64Array(G * G).fill(Infinity)
  const prev = new Int32Array(G * G).fill(-1)
  const heap = [[0, start]]
  cost[start] = 0
  const push = (item) => {
    let i = heap.push(item) - 1
    while (i && heap[(i - 1) >> 1][0] > heap[i][0]) {
      const p = (i - 1) >> 1
      ;[heap[p], heap[i]] = [heap[i], heap[p]]
      i = p
    }
  }
  const pop = () => {
    const top = heap[0]
    const last = heap.pop()
    if (heap.length) {
      heap[0] = last
      for (let i = 0; ;) {
        let c = i * 2 + 1
        if (c >= heap.length) break
        if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++
        if (heap[c][0] >= heap[i][0]) break
        ;[heap[c], heap[i]] = [heap[i], heap[c]]
        i = c
      }
    }
    return top
  }
  while (heap.length) {
    const [c, k] = pop()
    if (k === goal) break
    if (c > cost[k]) continue
    const i = k % G
    const j = (k / G) | 0
    for (let b = -2; b <= 2; b++)
      for (let a = -2; a <= 2; a++) {
        if (!a && !b) continue
        const x = i + a
        const y = j + b
        if (x < 1 || y < 1 || x >= G - 1 || y >= G - 1) continue
        const m = y * G + x
        const dist = Math.hypot(a, b) / G
        const fall = (ground(i / G, j / G) - ground(x / G, y / G)) / dist
        let price = dist * (1 + (fall < 0 ? -fall * 60 : 0) + Math.max(0, fall - 0.45) * 14)
        if (!seen[m]) price += dist * 6
        if (taken[m]) price += dist * 2.5
        if (c + price < cost[m]) {
          cost[m] = c + price
          prev[m] = k
          push([c + price, m])
        }
      }
  }
  const out = []
  for (let k = goal; k !== -1; k = prev[k]) out.push([(k % G) / G, ((k / G) | 0) / G])
  return out.reverse()
}
const taken = new Uint8Array(G * G)
for (const run of RUNS) {
  let points = []
  for (let i = 1; i < run.via.length; i++)
    points.push(...route(run.via[i - 1], run.via[i], taken).slice(i > 1 ? 1 : 0))
  for (const [x, y] of points.slice(4, -4))
    for (let b = -4; b <= 4; b++)
      for (let a = -4; a <= 4; a++) taken[Math.round(y * G + b) * G + Math.round(x * G + a)] = 1
  for (let pass = 0; pass < 26; pass++)
    points = points.map((p, i) =>
      i && i < points.length - 1
        ? [
            (points[i - 1][0] + p[0] * 2 + points[i + 1][0]) / 4,
            (points[i - 1][1] + p[1] * 2 + points[i + 1][1]) / 4,
          ]
        : p,
    )
  run.points = points
}

/** Groomers: evens out bumps along a run, and joins it softly with the slope next to it. */
for (const run of RUNS) {
  let line = run.points.map(([x, y]) => ground(x, y))
  for (let pass = 0; pass < 60; pass++)
    line = line.map((z, i) => (i && i < line.length - 1 ? (line[i - 1] + z + line[i + 1]) / 3 : z))
  for (let i = 1; i < line.length; i++) line[i] = Math.min(line[i], line[i - 1] - 0.0002)
  const R = 0.022
  const target = new Map()
  run.points.forEach(([x, y], n) => {
    const next = Math.min(n + 1, line.length - 1)
    for (let t = 0; t < 1; t += 0.12) {
      const ci = mix(x, run.points[next][0], t) * N
      const cj = mix(y, run.points[next][1], t) * N
      const z = mix(line[n], line[next], t)
      for (let b = -Math.ceil(R * N); b <= R * N; b++)
        for (let a = -Math.ceil(R * N); a <= R * N; a++) {
          const k = Math.round(cj + b) * N + Math.round(ci + a)
          const d = Math.hypot(a, b) / (R * N)
          if (d >= 1) continue
          const [nearest, sum, weight] = target.get(k) ?? [1, 0, 0]
          const w = (1 - d) ** 3
          target.set(k, [Math.min(nearest, d), sum + z * w, weight + w])
        }
    }
  })
  for (const [k, [d, sum, weight]] of target)
    height[k] = mix(sum / weight, height[k], smooth(0.3, 1, d))
}

// --- Surface: runs, trees, light -------------------------------------------

const lift3 = new Float32Array(N * N) // how groomed
const flood = new Float32Array(N * N) // lamps at night
const shade = new Float32Array(N * N).fill(1) // shadow of trees
const stamp = (grid, x, y, r, value, blend) => {
  const R = Math.ceil(r * N)
  const ci = Math.round(x * N)
  const cj = Math.round(y * N)
  for (let b = -R; b <= R; b++)
    for (let a = -R; a <= R; a++) {
      const i = ci + a
      const j = cj + b
      if (i < 0 || j < 0 || i >= N || j >= N) continue
      const d = Math.hypot(a, b) / (r * N)
      if (d < 1) grid[j * N + i] = blend(grid[j * N + i], value * (1 - d * d) ** 2)
    }
}
const max = (a, b) => Math.max(a, b)
const add = (a, b) => a + b
const LIT = new Set([
  'needle-face',
  'home-run',
  'larch-alley',
  'village-mile',
  'last-chair',
  'long-shadow',
])
const lamps = []
for (const run of RUNS) {
  let since = 1
  run.points.forEach(([x, y], i) => {
    const next = run.points[Math.min(i + 1, run.points.length - 1)]
    for (let t = 0; t < 1; t += 0.25)
      stamp(lift3, mix(x, next[0], t), mix(y, next[1], t), 0.011, 1, max)
    since += Math.hypot(next[0] - x, next[1] - y)
    if (LIT.has(run.id) && since > 0.02) {
      since = 0
      lamps.push([x, y])
      stamp(flood, x, y, 0.03, 1, add)
    }
  })
}

const normal = (x, y) => {
  const e = 1 / N
  const gx = (ground(x + e, y) - ground(x - e, y)) / (2 * e)
  const gy = (ground(x, y + e) - ground(x, y - e)) / (2 * e)
  const l = Math.hypot(gx, gy, 1)
  return [-gx / l, -gy / l, 1 / l]
}

const sprites = []
const TREELINE = 0.15
for (let n = 0; n < 305000; n++) {
  const x = random() * 2 - 0.25
  const y = random() * 0.8 - 0.12
  const z = ground(x, y)
  const slope = 1 / normal(x, y)[2]
  const wood = fbm(x * 11 + 3, y * 11, 4)
  const chance =
    smooth(TREELINE, TREELINE * 0.55, z + (wood - 0.47) * 0.1) *
    smooth(0.4, 0.56, wood) *
    smooth(1.7, 1.25, slope)
  const inside = x > 0 && x < 1 && y > 0
  if (random() > chance || (inside && sample(lift3, x, y) > 0.02)) continue
  if (Math.hypot(x - 0.47, (y - 0.035) * 1.3) < 0.055) continue
  sprites.push({ x, y, z, size: 0.0042 * (0.6 + random() * 0.8), tone: random() })
  if (inside)
    for (let s = 1; s < 5; s++)
      stamp(shade, x + s * 0.0014, y + s * 0.0005, 0.0026, 0.32, (a, b) => Math.max(0.35, a - b))
}
for (let n = 0; n < 60; n++) {
  const a = random() * Math.PI * 2
  const r = Math.sqrt(random()) * 0.052
  const x = 0.47 + Math.cos(a) * r * 1.3
  const y = 0.034 + Math.sin(a) * r * 0.6
  if (sprites.some((s) => s.hut && Math.hypot(s.x - x, (s.y - y) * 1.6) < 0.0095)) continue
  sprites.push({
    x,
    y,
    z: ground(x, y),
    size: 0.0072 * (0.8 + random() * 0.5),
    tone: random(),
    hut: true,
  })
  if (y > 0) stamp(flood, x, y, 0.02, 0.45, add)
}

// --- Light -----------------------------------------------------------------

const unit = (v) => v.map((c) => c / Math.hypot(...v))
const SUN = unit([-0.62, -0.3, 0.42])
/** Cast shadows, soft at the edge. */
const lit = new Float32Array(N * N)
for (let j = 0; j < N; j++)
  for (let i = 0; i < N; i++) {
    const x = i / N
    const y = j / N
    const z = height[j * N + i]
    let light = 1
    const flat = Math.hypot(SUN[0], SUN[1])
    for (let t = 0.003; t < 0.5 && light > 0; t *= 1.09) {
      const over =
        z + (SUN[2] / flat) * t - ground(x + (SUN[0] / flat) * t, y + (SUN[1] / flat) * t)
      light = Math.min(light, 0.5 + (over / t) * 9)
    }
    lit[j * N + i] = clamp(light)
  }
/** Hollows get less light from the sky. */
const open = new Float32Array(N * N)
{
  const blur = (src, r) => {
    const tmp = new Float32Array(N * N)
    const out = new Float32Array(N * N)
    for (const [from, to, s, l] of [
      [src, tmp, 1, N],
      [tmp, out, N, 1],
    ])
      for (let k = 0; k < N; k++) {
        let sum = 0
        for (let i = -r; i <= r; i++) sum += from[k * l + clamp(i, 0, N - 1) * s]
        for (let i = 0; i < N; i++) {
          to[k * l + i * s] = sum / (2 * r + 1)
          sum += from[k * l + Math.min(N - 1, i + r + 1) * s] - from[k * l + Math.max(0, i - r) * s]
        }
      }
    return out
  }
  const wide = blur(blur(height, 14), 14)
  const near = blur(blur(height, 4), 4)
  for (let k = 0; k < N * N; k++)
    open[k] = clamp(1 + (height[k] - wide[k]) * 26 + (height[k] - near[k]) * 60, 0.45, 1.25)
}

const DAY = {
  sun: [1.02, 0.95, 0.84],
  sky: [0.36, 0.52, 0.82],
  haze: [0.74, 0.86, 0.96],
  top: [0.11, 0.4, 0.74],
  low: [0.8, 0.91, 0.98],
  lamp: 0,
}
const NIGHT = {
  sun: [0.15, 0.2, 0.34],
  sky: [0.045, 0.07, 0.155],
  haze: [0.075, 0.115, 0.23],
  top: [0.012, 0.022, 0.07],
  low: [0.1, 0.155, 0.3],
  lamp: 1,
}

const w = W * SS
const h = H * SS
const depthOf = new Float32Array(w * h).fill(Infinity)
const day = new Float32Array(w * h * 3)
const night = new Float32Array(w * h * 3)
const set = (k, color, depth, mode, out) => {
  const fog = 1 - Math.exp(-Math.max(0, depth - 1.35) * (mode === DAY ? 0.62 : 0.8))
  for (let c = 0; c < 3; c++) out[k * 3 + c] = mix(color[c], mode.haze[c], fog)
}

console.time('sky')
const stars = Array.from({ length: 900 }, () => [
  random() * w,
  random() ** 1.5 * h * 0.42,
  random(),
])
for (let j = 0; j < h; j++) {
  const t = smooth(0, HORIZON + 0.03, j / h)
  for (let i = 0; i < w; i++) {
    const k = j * w + i
    const cloud =
      smooth(0.5, 0.78, fbm((i / w) * 5 * EXTENT, (j / h) * 15, 6)) *
      smooth(0.02, 0.3, j / h) *
      smooth(0.25, 0.55, i / w) *
      0.55
    for (let c = 0; c < 3; c++) {
      day[k * 3 + c] = mix(mix(DAY.top[c], DAY.low[c], t), 1, cloud)
      night[k * 3 + c] = mix(NIGHT.top[c], NIGHT.low[c], t) + cloud * [0.02, 0.03, 0.06][c]
    }
  }
}
for (const [x, y, s] of stars) {
  const r = s > 0.93 ? 2 : 1
  for (let b = 0; b < r + 1; b++)
    for (let a = 0; a < r + 1; a++) {
      const k = (Math.floor(y) + b) * w + Math.min(w - 1, Math.floor(x) + a)
      for (let c = 0; c < 3; c++) night[k * 3 + c] += (0.15 + s * 0.6) * (1 - y / h / 0.44)
    }
}
console.timeEnd('sky')

console.time('ground')
const shadeGround = (x, y, z, depth, k) => {
  const [nx, ny, nz] = normal(x, y)
  const inside = x > 0 && x < 1 && y > 0 && y < 1
  const grain = fbm(x * 260, y * 260, 3) - 0.44
  const bump = grain * 0.24
  const lx = nx + bump
  const facing = Math.max(0, lx * SUN[0] + ny * SUN[1] + nz * SUN[2])
  const sun = facing * sample(lit, x, y) * (inside ? sample(shade, x, y) : 1)
  const sky = (0.55 + 0.45 * nz) * sample(open, x, y)
  const steep = Math.hypot(nx, ny) / nz
  const groomed = inside ? sample(lift3, x, y) : 0
  const rock =
    smooth(1.02, 1.3, steep + (fbm(x * 34, y * 34, 5) - 0.47) * 0.9) *
    smooth(0.07, 0.16, z) *
    (1 - groomed)
  const strata = 0.8 + 0.5 * noise(x * 60, z * 420)
  const stone = [0.36 * strata, 0.34 * strata, 0.35 * strata]
  const snow = 0.97 + groomed * 0.02
  const warm = inside ? Math.min(1.5, sample(flood, x, y)) : 0
  const a = [0, 0, 0]
  const b = [0, 0, 0]
  for (let c = 0; c < 3; c++) {
    const albedo = mix(snow, stone[c], rock)
    a[c] = albedo * (DAY.sun[c] * sun * 1.12 + DAY.sky[c] * sky * 0.92)
    b[c] =
      albedo *
      (NIGHT.sun[c] * sun * 1.3 +
        NIGHT.sky[c] * sky * 1.1 +
        [1, 0.77, 0.47][c] * warm * (0.16 + groomed * 0.34))
  }
  set(k, a, depth, DAY, day)
  set(k, b, depth, NIGHT, night)
}
for (let i = 0; i < w; i++) {
  const dx = ((i / w) * EXTENT - 0.5) / F
  let top = h
  for (let depth = 0.52; depth < 4.6 && top > 0; depth *= 1 + 0.00062 * (1600 / W + 0.5)) {
    const x = CAM.x + dx * depth
    const y = CAM.y + depth
    let z = ground(x, y)
    if (y > 1) z *= 0.92
    if (y < 0) z *= 1 - smooth(0, -0.3, y) * 0.6
    const sy = Math.max(0, Math.round(project(x, y, z)[1] * h))
    if (sy >= top) continue
    const first = sy * w + i
    shadeGround(x, y, z, depth, first)
    depthOf[first] = depth
    for (let j = sy + 1; j < top; j++) {
      const k = j * w + i
      depthOf[k] = depth
      for (let c = 0; c < 3; c++) {
        day[k * 3 + c] = day[first * 3 + c]
        night[k * 3 + c] = night[first * 3 + c]
      }
    }
    top = sy
  }
}
console.timeEnd('ground')

console.time('sprites')
sprites.sort((a, b) => b.y - a.y)
for (const s of sprites) {
  const [px, py] = project(s.x, s.y, s.z)
  const depth = s.y - CAM.y
  const cx = px * w
  const base = py * h
  const tall = ((s.size * F) / depth) * (w / EXTENT)
  const inside = s.x > 0 && s.x < 1 && s.y > 0
  const sun = inside ? sample(lit, s.x, s.y) : 0.8
  const warm = inside ? Math.min(1, sample(flood, s.x, s.y)) : 0
  const half = tall * (s.hut ? 0.62 : 0.3)
  for (let j = Math.max(0, Math.floor(base - tall)); j <= base; j++)
    for (let i = Math.max(0, Math.floor(cx - half)); i <= Math.min(w - 1, cx + half); i++) {
      const u = (i - cx) / half
      const v = (base - j) / tall
      const k = j * w + i
      if (j >= h || v < 0 || v > 1 || depthOf[k] < depth - 0.006) continue
      let a
      let glow = 0
      if (s.hut) {
        const roof = v > 0.45
        if (roof ? Math.abs(u) > (1 - v) / 0.55 : Math.abs(u) > 0.84) continue
        const wall = [0.36 + s.tone * 0.12, 0.23 + s.tone * 0.08, 0.15 + s.tone * 0.05]
        a = roof ? (u < 0 ? [0.98, 0.97, 0.95] : [0.66, 0.77, 0.92]) : wall
        const cell = Math.abs(((u + 1) * 2.4) % 1.2)
        if (!roof && v > 0.13 && v < 0.34 && cell > 0.35 && cell < 0.85) {
          a = [0.2, 0.22, 0.27]
          glow = 1
        }
      } else {
        const saw = 0.16 * (1 - ((v * 5) % 1))
        if (Math.abs(u) > (1 - v) * (0.86 + saw)) continue
        const side = u < -0.05 ? 1 : 0.45
        const snowy = (v * 5 + s.tone) % 1 > 0.72 - v * 0.2 ? 0.5 : 0
        const green = [0.09 + s.tone * 0.04, 0.19 + s.tone * 0.05, 0.19]
        a = green.map((g, c) => mix(g, [0.92, 0.95, 1][c], snowy) * (0.42 + side * 0.75 * sun))
      }
      const n = a.map(
        (g, c) =>
          g * NIGHT.sun[c] * 1.5 +
          g * [1, 0.75, 0.42][c] * warm * 0.55 +
          glow * [1.15, 0.78, 0.34][c],
      )
      set(k, a, depth, DAY, day)
      set(k, n, depth, NIGHT, night)
      depthOf[k] = depth
    }
}
/** Lamps and windows shine a little beyond their edge. */
const shine = (x, y, z, r, power) => {
  const [px, py] = project(x, y, z)
  const R = Math.ceil((r * w) / EXTENT)
  const cx = Math.round(px * w)
  const cy = Math.round(py * h)
  if (cy < 0 || cy >= h || depthOf[cy * w + clamp(cx, 0, w - 1)] < y - CAM.y - 0.01) return
  for (let b = -R; b <= R; b++)
    for (let a = -R; a <= R; a++) {
      const i = cx + a
      const j = cy + b
      const d = Math.hypot(a, b) / R
      if (d >= 1 || i < 0 || j < 0 || i >= w || j >= h) continue
      const g = power * ((1 - d) ** 3 * 0.55 + (d < 0.1 ? 0.8 : 0))
      const k = (j * w + i) * 3
      night[k] += g
      night[k + 1] += g * 0.82
      night[k + 2] += g * 0.52
    }
}
for (const [x, y] of lamps) shine(x, y, ground(x, y) + 0.004, 0.007, 0.75)
for (const s of sprites) if (s.hut) shine(s.x, s.y, s.z + 0.002, 0.008, 0.35)
console.timeEnd('sprites')

// --- Output ----------------------------------------------------------------

const tone = (v) => {
  const x = Math.max(0, v)
  return clamp(x < 0.8 ? x : 0.8 + 0.2 * (1 - Math.exp(-(x - 0.8) / 0.2)))
}
const finish = (from) => {
  const out = Buffer.alloc(W * H * 4)
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0
        for (let b = 0; b < SS; b++)
          for (let a = 0; a < SS; a++) sum += tone(from[((j * SS + b) * w + i * SS + a) * 3 + c])
        out[(j * W + i) * 4 + c] = Math.round((sum / (SS * SS)) * 255)
      }
      out[(j * W + i) * 4 + 3] = 255
    }
  return out
}
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage()
for (const [name, pixels] of Object.entries({ day: finish(day), night: finish(night) })) {
  await page.route('**/pixels', (route) => route.fulfill({ body: pixels }))
  await page.route('**/page', (route) => route.fulfill({ body: '<p>', contentType: 'text/html' }))
  await page.goto('http://terrain.test/page')
  const url = await page.evaluate(
    async ([W, H]) => {
      const data = new Uint8ClampedArray(await (await fetch('/pixels')).arrayBuffer())
      const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H })
      canvas.getContext('2d').putImageData(new ImageData(data, W, H), 0, 0)
      return canvas.toDataURL('image/webp', 0.8)
    },
    [W, H],
  )
  const file = Buffer.from(url.split(',')[1], 'base64')
  fs.writeFileSync(path.join(OUT, 'public', `mountain-${name}.webp`), file)
  console.log(name, Math.round(file.length / 1000), 'kB')
}
await browser.close()

const metres = (z) => Math.round(VALLEY + (z / TALLER) * KM * 1000)
const round = (v) => Math.round(v * 10000) / 10000
const resort = {
  extent: EXTENT,
  aspect: ASPECT,
  runs: RUNS.map(({ id, name, points }) => {
    const line = points.map(([x, y]) => [x, y, ground(x, y)])
    let flat = 0
    let real = 0
    let steepest = 0
    line.forEach((p, i) => {
      if (!i) return
      const q = line[i - 1]
      const d = Math.hypot(p[0] - q[0], p[1] - q[1])
      flat += d
      real += Math.hypot(d, (p[2] - q[2]) / TALLER)
      const before = line[Math.max(0, i - 5)]
      const run = Math.hypot(p[0] - before[0], p[1] - before[1])
      if (i > 5) steepest = Math.max(steepest, (before[2] - p[2]) / TALLER / run)
    })
    const drop = line[0][2] - line.at(-1)[2]
    return {
      id,
      name,
      length: Math.round(real * KM * 100) * 10,
      top: metres(line[0][2]),
      bottom: metres(line.at(-1)[2]),
      grade: Math.round((drop / TALLER / flat) * 100),
      steepest: Math.round(steepest * 100),
      hidden: line.filter(([x, y]) => !visible(x, y)).length / line.length,
      path: line.map((p) => project(...p).map(round)),
      profile: Array.from({ length: 33 }, (_, i) =>
        metres(line[Math.round((i / 32) * (line.length - 1))][2]),
      ),
    }
  }),
  lifts: LIFTS.map(({ id, name, from, to }) => ({
    id,
    name,
    path: Array.from({ length: 9 }, (_, i) => {
      const x = mix(from[0], to[0], i / 8)
      const y = mix(from[1], to[1], i / 8)
      const cable = mix(ground(...from), ground(...to), i / 8)
      return project(x, y, Math.max(cable, ground(x, y)) + 0.006).map(round)
    }),
  })),
}
console.table(
  resort.runs.map(({ name, length, top, bottom, grade, steepest, hidden }) => ({
    name,
    length,
    top,
    bottom,
    grade,
    steepest,
    hidden: hidden.toFixed(2),
  })),
)
fs.writeFileSync(path.join(OUT, 'resort.json'), JSON.stringify(resort))
