import { createCurve, splitValues, toNumbers } from './curve.js'
import { spring, springAt, type Spring } from './physics.js'

/**
 * Moves elements with the pointer (`drag`), and lets a spring take over when it
 * lets go (`snap`). There is only work per frame while the pointer is down.
 */

declare global {
  interface HTMLElementEventMap {
    'motion-snap': CustomEvent<{ index: number }>
  }
}

type Axis = 'x' | 'y'

interface Stop {
  /** What to write, so that `100%` stays right when the size changes. */
  value: string
  position: number
}

interface Track {
  element: HTMLElement
  axis: Axis
  stops: Stop[]
  size: number
  /** The whole `translate`, to leave the other axes alone. */
  axes: string[]
}

interface Drag extends Track {
  pointer: number
  /** The pointer's position where the element would be at 0. */
  origin: number
  position: number
  samples: { time: number; position: number }[]
  /** The inline value from before. */
  transition: string
  frame: number
}

interface Snap {
  animation: Animation
  spring: Spring
  distance: number
}

/** Pixels until a press becomes a drag. */
const THRESHOLD = 4
/** Pixels per millisecond that count as a flick. */
const FLICK = 0.4
/** The speed is an average over this time, in milliseconds. */
const RECENT = 100
/** For elements without a named spring: duration and bounce. */
const SPRING = [400, 0]

const NOT_DRAGGABLE =
  'input, textarea, select, [contenteditable]:not([contenteditable=false]), [draggable=true]'

let pressed: { event: PointerEvent; candidates: [HTMLElement, Axis][] } | null = null
let active: Drag | null = null
let blocksClick = false

const snaps = new WeakMap<Element, Snap>()
/** Elements that are not where the component puts them. */
const moved = new WeakSet<Element>()

if (typeof document !== 'undefined') {
  let on = <K extends keyof DocumentEventMap>(
    type: K,
    listener: (event: DocumentEventMap[K]) => void,
  ) => document.addEventListener(type, listener, true)

  on('pointerdown', onDown)
  on('pointermove', onMove)
  on('pointerup', onUp)
  on('pointercancel', onUp)
  on('close', onToggle)
  on('toggle', onToggle)
  on('click', (event) => {
    if (blocksClick && event.isTrusted) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  })
  // A mouse would select text, or drag a link or an image. Touch does neither.
  for (let type of ['selectstart', 'dragstart'] as const) {
    on(type, (event) => {
      if (active || pressed?.event.pointerType === 'mouse') event.preventDefault()
    })
  }
}

/**
 * Move an element with `drag` to one of its `snap` points, counted from 0.
 * Offer this as a button or key too, not everybody can drag.
 */
export function snapTo(element: HTMLElement, index: number) {
  let axis = readAxis(element)
  let track = axis && createTrack(element, axis)
  if (!track || !track.stops[index]) throw new Error(`The element has no snap point ${index}.`)

  if (active?.element === element) stop(active)
  let snap = snaps.get(element)
  let time = Number(snap?.animation.currentTime ?? 0)
  settle(track, index, snap ? springAt(snap.spring, time).speed * snap.distance : 0)
}

function onDown(event: PointerEvent) {
  if (active || !event.isPrimary || event.button !== 0) return
  pressed = null
  blocksClick = false

  let candidates: [HTMLElement, Axis][] = []
  let scrolls = { x: false, y: false }
  for (let element of event.composedPath()) {
    if (!(element instanceof HTMLElement)) continue
    if (element.matches(NOT_DRAGGABLE)) return
    let axis = readAxis(element)
    if (axis && !scrolls[axis]) candidates.push([element, axis])

    // The browser takes over here, even if there is nothing to scroll. It only
    // says so after the first movement.
    if (event.pointerType !== 'mouse') {
      let { overflowX, overflowY } = getComputedStyle(element)
      scrolls.x ||= /auto|scroll/.test(overflowX)
      scrolls.y ||= /auto|scroll/.test(overflowY)
    }
  }
  if (candidates.length > 0) pressed = { event, candidates }
}

function onMove(event: PointerEvent) {
  if (active) {
    if (event.pointerId !== active.pointer) return
    follow(active, event)
    active.frame ||= requestAnimationFrame(write)
    return
  }
  if (!pressed || event.pointerId !== pressed.event.pointerId) return
  // Released where no event tells, like on a scrollbar.
  if (event.buttons === 0) {
    pressed = null
    return
  }

  let delta = {
    x: event.clientX - pressed.event.clientX,
    y: event.clientY - pressed.event.clientY,
  }
  let main: Axis = Math.abs(delta.x) > Math.abs(delta.y) ? 'x' : 'y'
  if (Math.abs(delta[main]) < THRESHOLD) return
  let candidate = pressed.candidates.find(([, axis]) => axis === main)
  if (!candidate) return

  pressed = null
  start(...candidate, event, Math.sign(delta[main]) * THRESHOLD - delta[main])
}

/** `skipped` makes up for the distance since the threshold. */
function start(element: HTMLElement, axis: Axis, event: PointerEvent, skipped: number) {
  let track = createTrack(element, axis)
  let position = readPosition(track)
  snaps.get(element)?.animation.cancel()
  snaps.delete(element)

  active = {
    ...track,
    pointer: event.pointerId,
    origin: pointerAt(axis, event) + skipped - stretch(track, position, unresist),
    position,
    samples: [],
    transition: element.style.transition,
    frame: requestAnimationFrame(write),
  }
  // Or every step would start a transition.
  element.style.transition = 'none'
  moved.add(element)
  // Keeps getting events when it leaves the window, or crosses an iframe.
  element.setPointerCapture(event.pointerId)
  follow(active, event)
}

function follow(drag: Drag, event: PointerEvent) {
  drag.position = stretch(drag, pointerAt(drag.axis, event) - drag.origin, resist)
  drag.samples = drag.samples.filter(({ time }) => event.timeStamp - time < RECENT)
  drag.samples.push({ time: event.timeStamp, position: drag.position })
}

function write() {
  if (!active) return
  active.frame = 0
  active.element.style.translate = createTranslate(active, `${active.position}px`)
}

function onUp(event: PointerEvent) {
  pressed = null
  if (!active || event.pointerId !== active.pointer) return
  let drag = active

  // The browser took over, e.g. to scroll. That event has no position.
  let speed = 0
  if (event.type === 'pointerup') {
    let first = drag.samples.find(({ time }) => event.timeStamp - time < RECENT)
    if (first) speed = (drag.position - first.position) / Math.max(1, event.timeStamp - first.time)
    // The click comes right after this event.
    blocksClick = true
    setTimeout(() => (blocksClick = false))
  }

  write()
  let index = findStop(drag, speed)
  stop(drag)
  settle(drag, index, speed)
}

function stop(drag: Drag) {
  cancelAnimationFrame(drag.frame)
  // Apply the position before transitions are back.
  readPosition(drag)
  drag.element.style.transition = drag.transition
  active = null
}

/** The next one in the direction of a flick, otherwise the nearest one. */
function findStop({ stops, position }: Drag, speed: number) {
  let distance = (stop: Stop) => Math.abs(stop.position - position)
  let ahead = stops.filter((stop) => (stop.position - position) * speed > 0)
  let choices = Math.abs(speed) > FLICK && ahead.length > 0 ? ahead : stops
  return stops.indexOf(choices.reduce((a, b) => (distance(b) < distance(a) ? b : a)))
}

function settle(track: Track, index: number, speed: number) {
  let { element } = track
  let { style } = element
  let target = track.stops[index]!
  let from = readPosition(track)
  let start = createTranslate(track, `${from}px`)
  let end = createTranslate(track, target.value)
  snaps.get(element)?.animation.cancel()
  snaps.delete(element)

  // Leave it to the component if that's where it is anyway. Then `exit` works.
  let { transition } = style
  style.transition = 'none'
  style.translate = ''
  moved.delete(element)
  if (Math.abs(readPosition(track) - target.position) > 0.5) {
    style.translate = end
    moved.add(element)
    readPosition(track)
  }
  style.transition = transition

  let land = () => {
    snaps.delete(element)
    element.dispatchEvent(new CustomEvent('motion-snap', { bubbles: true, detail: { index } }))
  }

  let distance = target.position - from
  if (Math.abs(distance) < 0.5 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return land()
  }
  let named = getComputedStyle(element).getPropertyValue('--motion-spring').trim()
  let [duration, bounce] = named ? named.split(' ').map(Number) : SPRING
  let shape = spring(duration!, bounce!, speed / distance)
  let animation = element.animate(
    [{ translate: start }, { translate: end }],
    createCurve(shape, duration!),
  )
  animation.onfinish = land
  snaps.set(element, { animation, spring: shape, distance })
}

/** A dialog or popover has to open in its own place again. */
function onToggle(event: Event) {
  let element = event.target as HTMLElement
  if (active?.element === element) stop(active)
  if (!moved.has(element)) return

  let reset = () => {
    if (!moved.delete(element)) return
    snaps.get(element)?.animation.cancel()
    snaps.delete(element)
    element.style.translate = ''
  }
  if ((event as ToggleEvent).newState === 'open') return reset()
  // Not before it's gone, or it would come back while it fades out.
  let running = element.getAnimations().map((animation) => animation.finished)
  Promise.allSettled(running).then(reset)
}

function readAxis(element: HTMLElement): Axis | null {
  let axis = getComputedStyle(element).getPropertyValue('--motion-drag').trim()
  return axis === 'x' || axis === 'y' ? axis : null
}

function createTrack(element: HTMLElement, axis: Axis): Track {
  let style = getComputedStyle(element)
  let axes = style.translate === 'none' ? [] : splitValues(style.translate)
  let track: Track = {
    element,
    axis,
    stops: [],
    size: (axis === 'x' ? element.offsetWidth : element.offsetHeight) || 1,
    axes: [axes[0] ?? '0px', axes[1] ?? '0px', ...axes.slice(2)],
  }
  // The browser has turned all units into pixels or percentages.
  track.stops = splitValues(style.getPropertyValue('--motion-snap').trim()).map((value) => ({
    value,
    position: toPosition(track, createTranslate(track, value)),
  }))
  return track
}

function readPosition(track: Track) {
  return toPosition(track, getComputedStyle(track.element).translate)
}

function toPosition({ element, axis }: Track, translate: string) {
  return toNumbers(element, 'translate', translate)![axis === 'x' ? 0 : 1]!
}

function createTranslate({ axis, axes }: Track, value: string) {
  return axes.map((other, i) => (i === (axis === 'x' ? 0 : 1) ? value : other)).join(' ')
}

function pointerAt(axis: Axis, event: PointerEvent) {
  return axis === 'x' ? event.clientX : event.clientY
}

/** Changes only the part of a position that is past the first or last point. */
function stretch(
  { stops, size }: Track,
  position: number,
  change: (distance: number, size: number) => number,
) {
  let positions = stops.map((stop) => stop.position)
  let inside = Math.min(Math.max(position, Math.min(...positions)), Math.max(...positions))
  let outside = position - inside
  return inside + Math.sign(outside) * change(Math.abs(outside), size)
}

/** Like the end of a page on iOS: ever harder to pull, up to its own size. */
function resist(distance: number, size: number) {
  return size * (1 - 1 / ((distance * 0.55) / size + 1))
}

function unresist(distance: number, size: number) {
  // A bouncy spring can be further out than a pointer gets.
  return (size / 0.55) * (1 / (1 - Math.min(distance / size, 0.9)) - 1)
}
