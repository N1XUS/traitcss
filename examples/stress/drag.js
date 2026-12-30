const [stage, status, progress, start, results] = [
  'stage',
  'status',
  'progress',
  'start',
  'results',
].map((id) => document.getElementById(id))

/** Milliseconds of movement per test. */
const LENGTH = 5000
/** So that there are enough touches and releases as well. */
const DRAGS = 8

const repeat = (count, html) => Array.from({ length: count }, (_, i) => html(i)).join('')
const row = (i) => `<p class="border-b border-neutral-200 py-2"><b>Row ${i + 1}</b> Some text</p>`
const dot = (i) =>
  `<div class="dot" style="left: ${(i % 6) * 24}px; top: ${200 + Math.floor(i / 6) * 40}px"></div>`

// The browser moves this one on its own, to see what a touch costs by itself.
const CONTROL = '<div class="drag-control">Swipe here</div>'

const TESTS = [
  ['Plain CSS, runtime not loaded', CONTROL],
  ['Plain CSS, runtime loaded', CONTROL],
  ['Small card', '<div class="drag drag-card">Drag me</div>'],
  ['Sheet with text', `<div class="drag drag-sheet">${repeat(20, row)}</div>`],
  [
    'Sheet with 40 cards',
    `<div class="drag drag-sheet">${repeat(40, () => '<div class="drag-tile"><b>Title</b><br>Some text that wraps</div>')}</div>`,
  ],
  [
    'Glass over 60 springs',
    `${repeat(60, dot)}<div class="drag drag-sheet drag-glass">Drag me</div>`,
  ],
]

const frame = () => new Promise(requestAnimationFrame)

function summarize(gaps, normal) {
  let sorted = gaps.toSorted((a, b) => a - b)
  let total = gaps.reduce((a, b) => a + b, 0)
  return {
    fps: Math.round((gaps.length / total) * 1000),
    slowest: Math.round((sorted.at(-1) ?? 0) * 10) / 10,
    late: gaps.filter((gap) => gap > normal * 1.5).length,
    frames: gaps.length,
  }
}

async function measureNothing() {
  let gaps = []
  let last = await frame()
  while (gaps.length < 120) {
    let now = await frame()
    gaps.push(now - last)
    last = now
  }
  let normal = gaps.toSorted((a, b) => a - b)[60]
  return { normal, ...summarize(gaps, normal) }
}

async function run([name, html], normal) {
  stage.innerHTML = html
  let element = stage.firstElementChild.matches('.dot')
    ? stage.querySelector('.drag')
    : stage.firstElementChild
  let isControl = element.matches('.drag-control')
  let dots = stage.querySelectorAll('.dot')
  let timer = setInterval(() => dots.forEach((dot) => dot.classList.toggle('on')), 200)

  // Only counts while the finger is down, or the element moves.
  let phase = 'rest'
  let finger = 0
  let [drags, cancelled, travel, pulled] = [0, 0, 0, 0]
  // What happened since the last frame.
  let events = new Set()
  let listeners = new AbortController()
  // On `window`, to know about a release before the runtime reacts to it.
  let on = (type, listener) =>
    window.addEventListener(type, listener, { signal: listeners.signal, capture: true })
  on('pointerdown', (event) => {
    finger = event.clientY
    events.add('touch')
  })
  on('pointermove', (event) => {
    if (isControl || element.hasPointerCapture(event.pointerId)) {
      if (phase !== 'drag') {
        drags++
        events.add('start')
      }
      phase = 'drag'
      pulled += Math.abs(event.clientY - finger)
    }
    finger = event.clientY
  })
  let release = () => {
    if (phase !== 'drag') return
    phase = 'glide'
    events.add('release')
  }
  on('pointerup', release)
  on('pointercancel', () => {
    cancelled++
    release()
  })
  on('motion-snap', () => {
    if (phase !== 'glide') return
    phase = 'rest'
    events.add('landing')
  })

  let total = 0
  let shown = 0
  // Frames in which something happened, the ones right after, and all others.
  let gaps = {}
  let previous = 'other'
  let last = await frame()
  let place = element.getBoundingClientRect().y
  while (total < LENGTH || drags < DRAGS || phase === 'drag') {
    let before = phase
    let now = await frame()
    let moment = [...events][0] ?? (previous.includes('other') ? 'other' : `after ${previous}`)
    if (moment.startsWith('after after')) moment = 'other'
    events.clear()
    if (before !== 'rest' || phase !== 'rest') {
      ;(gaps[moment] ??= []).push(now - last)
      total += now - last
      if (total - shown > 250) {
        shown = total
        progress.style.scale = `${Math.min(1, total / LENGTH, drags / DRAGS)} 1`
        if (total >= LENGTH && drags >= DRAGS) status.textContent = 'Enough, let go.'
      }
    }
    previous = moment
    let y = element.getBoundingClientRect().y
    if (phase === 'drag') travel += Math.abs(y - place)
    place = y
    last = now
  }
  clearInterval(timer)
  listeners.abort()
  let moments = {}
  for (let [moment, list] of Object.entries(gaps)) {
    let { late, frames, slowest } = summarize(list, normal)
    moments[moment] = `${late}/${frames}, ${slowest} ms`
  }
  return {
    name,
    ...summarize(Object.values(gaps).flat(), normal),
    moments,
    drags,
    cancelled,
    travel: Math.round(travel),
    pulled: Math.round(pulled),
  }
}

start.onclick = async () => {
  start.hidden = true
  results.textContent = ''
  status.textContent = 'Measuring the empty page, hands off.'
  let { normal, ...nothing } = await measureNothing()
  if (nothing.fps < 55) {
    status.textContent = `Stopped: an empty page only gets ${nothing.fps} fps here. Turn off Low Power Mode, let the phone cool down, then try again.`
    start.hidden = false
    return
  }

  let all = [{ name: 'Nothing (baseline)', ...nothing }]
  for (let [i, test] of TESTS.entries()) {
    // Does something as soon as it is loaded, so not before the first control.
    if (i === 1) await import('traitcss/motion')
    progress.style.scale = '0 1'
    status.textContent = `${i + 1} of ${TESTS.length}: swipe it up and down, quickly and often, until the bar is full.`
    all.push(await run(test, normal))
  }
  stage.replaceChildren()
  start.hidden = false
  results.textContent = all
    .map((r) => `${r.name}\n  ${r.fps} fps, slowest ${r.slowest} ms, late ${r.late}/${r.frames}`)
    .join('\n')

  let screen = `${innerWidth}×${innerHeight}@${devicePixelRatio}`
  let response = await fetch('/results', {
    method: 'POST',
    body: JSON.stringify({ agent: navigator.userAgent, screen, results: all }),
  }).catch(() => null)
  status.textContent = response?.ok ? 'Done, results sent.' : 'Done.'
}
