import { layout, snapTo } from 'traitcss/motion'
import resort from './resort.json'
import controlsCss from './ui/controls.css?raw'
import mapCss from './ui/map.css?raw'
import overlaysCss from './ui/overlays.css?raw'
import runsCss from './ui/runs.css?raw'
import sheetCss from './ui/sheet.css?raw'
import traitsCss from './ui/traits.css?raw'
import { block, highlight, only } from './source.js'

const $ = (selector, root = document) => root.querySelector(selector)
const root = document.documentElement
const stage = $('#stage')
const map = $('#map')
const sheet = $('#sheet')
const pitch = $('.pitch')
const { extent: EXTENT, aspect: ASPECT } = resort
/** Where the highest peak and the ridge on the left are in the picture, from its top. */
const SUMMIT = 0.18
const RIDGE = 0.36

// --- The resort ------------------------------------------------------------

/** Lift to the top, minutes in its queue, and whether there are lamps. */
const TODAY = {
  'needle-face': [12, true],
  'long-shadow': [12, true],
  'home-run': [3, true],
  'larch-alley': [3, true],
  'sunny-side': [5, false],
  smuggler: [5, false],
  'east-bowl': [8, false],
  'first-light': [8, false],
  'village-mile': [0, true],
  'last-chair': [0, true],
}
const levelOf = ({ grade }) => (grade >= 30 ? 'black' : grade >= 20 ? 'red' : 'blue')
const runs = resort.runs.map((run, i) => ({
  ...run,
  number: i + 1,
  level: levelOf(run),
  drop: run.top - run.bottom,
  wait: TODAY[run.id][0],
  lit: TODAY[run.id][1],
}))
const kilometres = (metres) => `${(metres / 1000).toFixed(1)} km`

const state = {
  selected: null,
  levels: new Set(),
  sort: 'wait',
  night: 'night' in root.dataset,
  plan: [],
}
const isClosed = (run) => state.night && !run.lit

// --- Map -------------------------------------------------------------------

const line = (path) => 'M' + path.map(([x, y]) => `${x} ${(y * ASPECT).toFixed(5)}`).join('L')
$('#lines').setAttribute('viewBox', `0 0 1 ${ASPECT}`)
$('#lines').innerHTML =
  resort.lifts.map((lift) => `<path class="cable" d="${line(lift.path)}" />`).join('') +
  runs
    .map(
      (run) => `<g class="run-line" data-run="${run.id}" data-level="${run.level}">
        <path class="casing" d="${line(run.path)}" /><path class="color" d="${line(run.path)}" />
        <path class="trace" d="${line(run.path)}" pathLength="1" /><path class="hit" d="${line(run.path)}" />
      </g>`,
    )
    .join('')
$('#pins').innerHTML = runs
  .map((run) => {
    const [x, y] = run.path[Math.round(run.path.length * 0.45)]
    return `<button class="pin" type="button" data-run="${run.id}" data-level="${run.level}" aria-label="${run.name}" style="left:${x * 100}%;top:${y * 100}%"><span class="sign">${run.number}</span></button>`
  })
  .join('')

const isWide = matchMedia('(min-width: 64rem)')

function moveCamera() {
  const width = stage.clientWidth
  const height = stage.clientHeight
  const wide = isWide.matches
  const below = pitch.offsetTop + pitch.offsetHeight
  // The mountain fills the stage, or a phone's width almost twice. The map goes on beyond it.
  const mountain = wide
    ? Math.max(width / EXTENT, Math.min(width, (height * 1.09) / (ASPECT * EXTENT)))
    : Math.max(width * 1.7, height * 0.62)
  const base = EXTENT * mountain
  const tall = base * ASPECT
  const run = runs.find(({ id }) => id === state.selected)
  let zoom = 1
  let x = Math.min(0, (width - mountain) / 2)
  // Below the text: the ridge on the left, or on a phone the summit.
  let y = wide ? Math.max(height - tall * 0.93, below - tall * RIDGE) : below + 16 - tall * SUMMIT
  if (run) {
    const xs = run.path.map((p) => p[0] * base)
    const ys = run.path.map((p) => p[1] * tall)
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
    // The part of the stage that nothing covers.
    const free = wide ? [40, 100, width - 500, height - 60] : [30, 90, width - 30, height * 0.52]
    zoom = Math.min(
      (free[2] - free[0]) / (box[2] - box[0]),
      (free[3] - free[1]) / (box[3] - box[1]),
      wide ? 2.2 : 2.6,
    )
    zoom = Math.max(zoom * 0.92, 1)
    x = (free[0] + free[2]) / 2 - ((box[0] + box[2]) / 2) * zoom
    y = (free[1] + free[3]) / 2 - ((box[1] + box[3]) / 2) * zoom
    x = Math.min(0, Math.max(width - base * zoom, x))
    y = Math.min(0, Math.max((wide ? height : height * 0.58) - tall * zoom, y))
  }
  stage.style.setProperty('--map-width', `${base}px`)
  stage.style.setProperty('--map-x', `${x}px`)
  stage.style.setProperty('--map-y', `${y}px`)
  stage.style.setProperty('--map-zoom', zoom)
}

/** There at once: only what somebody does makes it fly. */
function placeCamera() {
  stage.setAttribute('data-still', '')
  moveCamera()
  getComputedStyle(map).translate
  stage.removeAttribute('data-still')
}

// --- List ------------------------------------------------------------------

function profile(run) {
  const low = Math.min(...run.profile)
  const span = Math.max(...run.profile) - low
  const points = run.profile.map(
    (z, i) => `${(i / 32) * 100} ${(38 - ((z - low) / span) * 34).toFixed(1)}`,
  )
  return `<div class="profile" style="--at:0%">
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
      <path class="area" d="M0 40L${points.join('L')}L100 40Z" /><path class="ridge" d="M${points.join('L')}" />
    </svg>
    <div class="profile__mark"></div>
    <input type="range" min="0" max="100" value="0" aria-label="Position on ${run.name}" aria-valuetext="${run.top} m" />
  </div>`
}

const list = $('#runs')
list.innerHTML = runs
  .map(
    (run) => `<li class="run" data-run="${run.id}" data-level="${run.level}">
      <button class="run__button" type="button" aria-expanded="false">
        <span class="sign">${run.number}</span>
        <span><span class="run__name block">${run.name}</span><span class="run__facts block">${kilometres(run.length)}, ${run.drop} m down</span></span>
        <span class="run__wait"></span>
      </button>
      <div class="run__detail">
        ${profile(run)}
        <dl class="stats">
          <div><dt>Altitude</dt><dd class="altitude">${run.top} m</dd></div>
          <div><dt>Average</dt><dd>${run.grade} %</dd></div>
          <div><dt>Steepest</dt><dd>${run.steepest} %</dd></div>
        </dl>
        <button class="button plan-toggle" type="button" aria-pressed="false">Add to my day</button>
      </div>
    </li>`,
  )
  .join('')
const rows = new Map([...list.children].map((row) => [row.dataset.run, row]))

const ORDER = {
  wait: (a, b) => a.wait - b.wait,
  length: (a, b) => b.length - a.length,
  steepest: (a, b) => b.steepest - a.steepest,
}

function render() {
  const shown = runs
    .filter((run) => !state.levels.size || state.levels.has(run.level))
    .sort((a, b) => isClosed(a) - isClosed(b) || ORDER[state.sort](a, b))
  list.replaceChildren(...shown.map((run) => rows.get(run.id)))
  for (const run of runs) {
    const row = rows.get(run.id)
    const isOpen = run.id === state.selected
    const planned = state.plan.includes(run.id)
    row.toggleAttribute('data-open', isOpen)
    $('.run__button', row).setAttribute('aria-expanded', isOpen)
    $('.run__wait', row).textContent = isClosed(run)
      ? 'Closed'
      : run.wait
        ? `${run.wait} min`
        : 'No wait'
    $('.plan-toggle', row).setAttribute('aria-pressed', planned)
    $('.plan-toggle', row).textContent = planned ? 'Remove from my day' : 'Add to my day'
  }
  for (const element of map.querySelectorAll('[data-run]')) {
    const run = runs.find(({ id }) => id === element.dataset.run)
    element.toggleAttribute('data-selected', run.id === state.selected)
    element.toggleAttribute(
      'data-closed',
      run.id !== state.selected &&
        (isClosed(run) || (state.levels.size > 0 && !state.levels.has(run.level))),
    )
  }
  stage.toggleAttribute('data-focus', state.selected !== null)
  $('#overview').hidden = state.selected === null
  $('#open-plan').textContent = state.plan.length ? `My day (${state.plan.length})` : 'My day'
}

/** Scrolls the open run back into view, wherever it is in the list now. */
function reveal() {
  const row = rows.get(state.selected)
  if (!row?.isConnected) return
  const top = row.offsetTop - list.offsetTop
  // The padding is as high as the part of the list below the screen.
  const visible = list.clientHeight - parseFloat(getComputedStyle(list).paddingBottom)
  const isAbove = top < list.scrollTop
  const isBelow = top + row.offsetHeight > list.scrollTop + visible
  if (isAbove || isBelow) list.scrollTo({ top: top - 8, behavior: 'smooth' })
}

function select(id) {
  state.selected = id
  $('#skier').removeAttribute('data-visible')
  layout(render)
  moveCamera()
  showSource('fly')
  if (!id) return
  // Next to the map there is room for all of the list, on a phone the map needs it.
  moveSheet(isWide.matches ? 0 : 1)
  reveal()
}

list.addEventListener('click', ({ target }) => {
  const id = target.closest('.run')?.dataset.run
  if (target.closest('.run__button')) select(state.selected === id ? null : id)
  if (target.closest('.plan-toggle')) togglePlan(id)
})
map.addEventListener('click', ({ target }) => {
  const id = target.closest('[data-run]')?.dataset.run
  if (id) select(id)
})
$('#overview').onclick = () => select(null)

/** Moving along the profile shows the place on the map. */
list.addEventListener('input', ({ target }) => {
  if (target.type !== 'range') return
  const run = runs.find(({ id }) => id === target.closest('.run').dataset.run)
  const at = target.value / 100
  const position = at * (run.path.length - 1)
  const from = run.path[Math.floor(position)]
  const to = run.path[Math.ceil(position)]
  const rest = position % 1
  const skier = $('#skier')
  skier.style.left = `${(from[0] + (to[0] - from[0]) * rest) * 100}%`
  skier.style.top = `${(from[1] + (to[1] - from[1]) * rest) * 100}%`
  skier.setAttribute('data-visible', '')
  const altitude = `${run.profile[Math.round(at * 32)]} m`
  target.setAttribute('aria-valuetext', altitude)
  $('.altitude', target.closest('.run')).textContent = altitude
  target.parentElement.style.setProperty('--at', `${target.value}%`)
})

$('#levels').addEventListener('click', ({ target }) => {
  if (!target.value) return
  const isOn = !state.levels.delete(target.value)
  if (isOn) state.levels.add(target.value)
  target.setAttribute('aria-pressed', isOn)
  layout(render)
  reveal()
  showSource('group')
})

const menu = $('#sort')
menu.addEventListener('beforetoggle', ({ newState }) => {
  if (newState !== 'open') return
  const button = $('#sort-button').getBoundingClientRect()
  menu.style.top = `${Math.min(button.bottom + 8, innerHeight - 160)}px`
  menu.style.right = `${root.clientWidth - button.right}px`
  showSource('appear')
})
menu.addEventListener('keydown', (event) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
  if (!step) return
  event.preventDefault()
  const options = [...menu.children]
  options.at((options.indexOf(document.activeElement) + step) % options.length).focus()
})
menu.addEventListener('click', ({ target }) => {
  if (!target.value) return
  state.sort = target.value
  for (const option of menu.children) {
    option.setAttribute('aria-checked', option === target)
    option.autofocus = option === target
  }
  $('#sort-button').textContent = target.textContent
  menu.hidePopover()
  layout(render)
  reveal()
  showSource('glide')
})

// --- Sheet, night, plan ----------------------------------------------------

let sheetIndex = 1
let isDragged = false
sheet.addEventListener('pointerdown', () => (isDragged = true))
sheet.addEventListener('motion-snap', ({ target, detail }) => {
  if (target !== sheet) return
  if (isDragged && detail.index !== sheetIndex) showSource('drag')
  setSheet(detail.index)
  isDragged = false
})
function setSheet(index) {
  sheetIndex = index
  sheet.dataset.snap = index
}
function moveSheet(index) {
  setSheet(index)
  snapTo(sheet, index)
}
$('#toggle-sheet').onclick = () => moveSheet(sheetIndex === 0 ? 1 : 0)
/** With the keyboard, rows below the edge of the screen have to come up. */
list.addEventListener('focusin', ({ target }) => {
  if (sheetIndex !== 0 && target.matches(':focus-visible')) moveSheet(0)
})

function setNight(night) {
  state.night = night
  root.toggleAttribute('data-night', night)
  $('#night').textContent = night ? 'Day skiing' : 'Night skiing'
}
$('#night').onclick = () => {
  setNight(!state.night)
  layout(render)
  reveal()
  showSource('surface')
}

const plan = $('#plan')
function renderPlan() {
  const chosen = state.plan.map((id) => runs.find((run) => run.id === id))
  const sum = (key) => chosen.reduce((total, run) => total + run[key], 0)
  $('#plan-total').textContent = chosen.length
    ? `${kilometres(sum('length'))} of skiing, ${sum('drop')} m down, ${sum('wait')} min of waiting.`
    : 'Open a run in the list and add it to your day.'
  const existing = new Map([...$('#plan-runs').children].map((row) => [row.dataset.run, row]))
  $('#plan-runs').replaceChildren(
    ...chosen.map((run, i) => {
      const row = existing.get(run.id) ?? document.createElement('li')
      if (!row.dataset.run) {
        row.className = 'plan-row'
        row.dataset.run = run.id
        row.dataset.level = run.level
        row.innerHTML = `<span class="sign">${run.number}</span><span class="mr-auto font-semibold">${run.name}</span>
          <button class="plan-row__button" type="button" data-action="up" aria-label="Ski ${run.name} earlier"><svg class="size-5" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 16V4M5 9l5-5 5 5" /></svg></button>
          <button class="plan-row__button" type="button" data-action="remove" aria-label="Remove ${run.name}"><svg class="size-5" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg></button>`
      }
      $('[data-action="up"]', row).disabled = i === 0
      return row
    }),
  )
}
function togglePlan(id) {
  state.plan = state.plan.includes(id)
    ? state.plan.filter((other) => other !== id)
    : [...state.plan, id]
  render()
  renderPlan()
}
$('#plan-runs').addEventListener('click', ({ target }) => {
  const id = target.closest('.plan-row')?.dataset.run
  const action = target.closest('[data-action]')?.dataset.action
  if (!action) return
  if (action === 'remove') state.plan = state.plan.filter((other) => other !== id)
  else {
    const i = state.plan.indexOf(id)
    state.plan.splice(i - 1, 2, id, state.plan[i - 1])
  }
  layout(() => {
    render()
    renderPlan()
  })
})
$('#open-plan').onclick = () => {
  plan.showModal()
  showSource('appear')
}
plan.addEventListener('click', ({ target }) => target === plan && plan.close())

// --- The CSS behind it, from the files this page is built with ---------------

const SOURCES = {
  fly: [
    'The camera changes course without stopping.',
    only(block(mapCss, '.map'), ['ease-fly', 'translate', 'scale', '@motion']),
  ],
  drag: [
    'The sheet lands with the speed of your hand.',
    only(block(sheetCss, '.sheet'), ['@motion']),
  ],
  glide: [
    'Every run glides to its new place.',
    `${block(traitsCss, '@trait gliding')}\n\n${only(block(runsCss, '.run'), ['@adopt gliding'])}`,
  ],
  appear: ['Menu and dialog share how they appear.', block(traitsCss, '@trait appearing')],
  surface: ['One trait changed, every panel followed.', block(traitsCss, '@trait surface')],
  group: ['The group doesn’t know its buttons.', block(controlsCss, '.button-group')],
}
function showSource(key) {
  const [title, css] = SOURCES[key]
  $('#source').innerHTML =
    `<p class="mb-3 text-lg leading-tight font-semibold">${title}</p><pre class="code">${highlight(css)}</pre>`
}
const card = (css) => `<pre class="code code--block">${highlight(css)}</pre>`
$('#motion-code').innerHTML = [
  `/* Camera */\n${SOURCES.fly[1]}`,
  `/* Sheet */\n${SOURCES.drag[1]}`,
  `/* List */\n${SOURCES.glide[1]}`,
]
  .map(card)
  .join('')
$('#trait-code').innerHTML = [
  `${SOURCES.surface[1]}\n\n${only(block(overlaysCss, '.menu'), ['@adopt'])}\n\n${only(block(sheetCss, '.sheet'), ['@adopt'])}`,
  `${SOURCES.group[1]}\n\n${only(block(controlsCss, '.sort-button'), ['@adopt'])}`,
]
  .map(card)
  .join('')

const INSTALL = 'npm install -D traitcss'
$('#setup').innerHTML = highlight(`/* Terminal */
${INSTALL}

/* vite.config.js */
import tailwindcss from '@tailwindcss/vite'
import traitcss from 'traitcss/vite'

export default { plugins: [traitcss(), tailwindcss()] }`)
$('#copy').onclick = async ({ currentTarget }) => {
  try {
    await navigator.clipboard.writeText(INSTALL)
    currentTarget.textContent = 'Copied'
  } catch {
    currentTarget.textContent = INSTALL
  }
  setTimeout(() => ($('#copy').textContent = 'Copy install command'), 2000)
}

setNight(state.night)
render()
renderPlan()
placeCamera()
showSource('fly')
// The text takes a different height once its font is there.
document.fonts.ready.then(placeCamera)
addEventListener('resize', placeCamera)
