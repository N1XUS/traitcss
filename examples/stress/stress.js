import { layout } from 'traitcss/motion'

const stage = document.querySelector('#stage')
const status = document.querySelector('#status')
const start = document.querySelector('#start')
const results = document.querySelector('#results')

const SECONDS = 3
// Springs take over a second to settle, so each change interrupts the last one.
const INTERVAL = 200

const TESTS = [
  ['Nothing (baseline)', 'dot', 0],
  ['100 springs', 'dot', 100],
  ['200 springs', 'dot', 200],
  ['300 springs', 'dot', 300],
  ['300, plain CSS', 'dot plain', 300],
  ['Card to sheet', 'card', 1],
  ['12 corner morphs', 'blob', 12],
  ['12 clip-path morphs', 'shape', 12],
  ['Glass over 60 springs', 'dot', 60, 'glass'],
  ['Layout: shuffle 100', 'tile', 100],
  ['Layout: shuffle 200', 'tile', 200],
  ['Layout: 6 cards with text', 'panel', 6],
  ['Layout: shuffle 40 cards', 'tile tile-card', 40],
]

const frame = () => new Promise(requestAnimationFrame)

function add(className, i) {
  let element = document.createElement('div')
  element.className = className
  if (/dot|blob|shape/.test(className)) {
    let size = className.startsWith('dot') ? 24 : 96
    let columns = Math.max(1, Math.floor((stage.clientWidth - (size === 24 ? 240 : 0)) / size))
    element.style.left = `${(i % columns) * size}px`
    element.style.top = `${(Math.floor(i / columns) * size) % 384}px`
  }
  if (className === 'tile tile-card') element.innerHTML = '<b>Title</b><br>Some text that wraps'
  if (className === 'panel') {
    element.innerHTML = '<h2 class="panel-text">Title</h2><p class="panel-text">Some text</p>'
  }
  stage.append(element)
}

function shuffle() {
  let elements = [...stage.children]
  for (let i = elements.length - 1; i > 0; i--) {
    let other = Math.floor(Math.random() * (i + 1))
    ;[elements[i], elements[other]] = [elements[other], elements[i]]
  }
  stage.append(...elements)
}

async function run([name, className, count, extra]) {
  stage.replaceChildren()
  for (let i = 0; i < count; i++) add(className, i)
  if (extra) add(extra, 0)
  for (let i = 0; i < 10; i++) await frame()

  let toggleAll = () => {
    for (let element of stage.children) element.classList.toggle('on')
  }
  let toggle = toggleAll
  if (className.startsWith('tile')) toggle = () => layout(shuffle)
  if (className === 'panel') toggle = () => layout(toggleAll)
  let timer = setInterval(toggle, INTERVAL)
  toggle()

  let first = await frame()
  let last = first
  let gaps = []
  while (last - first < SECONDS * 1000) {
    let now = await frame()
    gaps.push(now - last)
    last = now
  }
  clearInterval(timer)

  gaps.sort((a, b) => a - b)
  let normal = gaps[gaps.length >> 1]
  return {
    name,
    fps: Math.round((gaps.length / (last - first)) * 1000),
    slowest: Math.round(gaps.at(-1) * 10) / 10,
    late: gaps.filter((gap) => gap > normal * 1.5).length,
    frames: gaps.length,
  }
}

async function runAll() {
  start.disabled = true
  results.replaceChildren()
  let all = []
  for (let test of TESTS) {
    status.textContent = `Running: ${test[0]}`
    let result = await run(test)
    all.push(result)
    if (all.length === 1 && result.fps < 55) {
      status.textContent = `Stopped: an empty page only gets ${result.fps} fps here. Turn off Low Power Mode, let the phone cool down, then try again.`
      start.disabled = false
      return
    }
    let row = results.insertRow()
    for (let text of [
      result.name,
      result.fps,
      `${result.slowest} ms`,
      `${result.late} of ${result.frames}`,
    ]) {
      row.insertCell().textContent = text
    }
  }
  stage.replaceChildren()
  start.disabled = false

  let screen = `${innerWidth}×${innerHeight}@${devicePixelRatio}`
  let response = await fetch('/results', {
    method: 'POST',
    body: JSON.stringify({ agent: navigator.userAgent, screen, results: all }),
  }).catch(() => null)
  status.textContent = response?.ok ? 'Done, results sent.' : 'Done.'
}

start.onclick = runAll
if (location.search === '?auto') runAll()
