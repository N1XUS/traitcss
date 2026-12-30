import { createCurve, type Curves } from './curve.js'
import { spring, springAt, type Spring } from './physics.js'

/**
 * Lets elements with `layout` glide to their new place: measures before and
 * after a change, and animates the difference with `transform`. The browser
 * plays it, there is no script per frame.
 */

type Box = [x: number, y: number, width: number, height: number]

interface Start {
  box: Box
  /** Pixels per millisecond, if it is moving already. */
  speed: Box
}

interface Move {
  /** Where it was, in the viewport. Nothing if it is new. */
  from: Box | null
  to: Box
  spring: Spring
  /** How long it takes, in milliseconds. */
  settle: number
  easing: string
  /** The next one around it that moves as well. */
  parent: Move | null
  /** Tells the time. Belongs to a parent if it only moves along. */
  animation: Animation | null
}

const moves = new WeakMap<Element, Move>()

/**
 * Safari creates a graphics layer for every element with an animated
 * `transform`, all in the first frame. From about this many on, that takes
 * longer than a frame, and drawing them again each time is faster.
 */
const MANY = 16
const MOVE = 'var(--motion-move)'

/** What gives elements that move without a layer their own `transform` back. */
const releases = new WeakMap<Element, () => void>()

/**
 * Run a function that changes the page. If it returns a promise, the change is
 * done once that resolves. Returns the same as the function.
 */
export function layout<T>(change: () => T): T {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return change()

  let starts = measure()
  let result = change()
  if (result instanceof Promise) {
    return result.then((value) => {
      play(starts)
      return value
    }) as T
  }
  play(starts)
  return result
}

/** All elements with `layout`, their duration and bounce. */
function* findElements() {
  for (let element of document.querySelectorAll<HTMLElement>('body *')) {
    let settings = getComputedStyle(element).getPropertyValue('--motion-layout')
    if (settings) yield [element, ...settings.trim().split(' ').map(Number)] as const
  }
}

function measure() {
  let starts = new Map<Element, Start>()
  for (let [element] of findElements()) {
    let speed: Box = [0, 0, 0, 0]
    let move = moves.get(element)
    if (move?.from && move.animation?.playState === 'running') {
      let factor = springAt(move.spring, Number(move.animation.currentTime)).speed
      speed = combine(move.from, move.to, (from, to) => (to - from) * factor)
    }
    starts.set(element, { box: getBox(element), speed })
  }
  return starts
}

function play(starts: Map<Element, Start>) {
  // Only then the browser knows where they belong.
  for (let element of starts.keys()) {
    moves.get(element)?.animation?.cancel()
    moves.delete(element)
    releases.get(element)?.()
  }

  let curves: Curves = new Map()
  let ends = new Map<Element, Move>()
  for (let [element, duration, bounce] of findElements()) {
    let to = getBox(element)
    let start = starts.get(element)
    let from = start && hasSize(start.box) ? start.box : null
    if (!hasSize(to) || !(isVisible(to) || (from && isVisible(from)))) continue

    let along = 0
    let length = 0
    if (from) {
      combine(from, to, (a, b, i) => {
        along += start!.speed[i]! * (b - a)
        length += (b - a) ** 2
        return 0
      })
    }
    let shape = spring(duration!, bounce!, length > 0 ? along / length : 0)
    let { duration: settle, easing } = createCurve(shape, duration!, curves)
    ends.set(element, { from, to, spring: shape, settle, easing, parent: null, animation: null })
  }

  // An element inside of others can only be done after them.
  let moving = new Map<Element, boolean>()
  let isMoving = (element: Element, move: Move): boolean => {
    let result = moving.get(element)
    if (result === undefined) {
      for (let node = element.parentElement; node; node = node.parentElement) {
        let parent = ends.get(node)
        if (parent && isMoving(node, parent)) {
          move.parent = parent
          break
        }
      }
      result = move.parent !== null || (move.from !== null && !isSame(move.from, move.to))
      moving.set(element, result)
    }
    return result
  }

  // Read everything before the first animation starts.
  let changes = [...ends].map(([element, move]) =>
    isMoving(element, move) ? prepare(element as HTMLElement, move) : null,
  )
  let many = 'GestureEvent' in window && changes.filter(Boolean).length >= MANY
  let i = 0
  for (let [element, move] of ends) {
    let change = changes[i++]
    if (!change) continue
    let [keyframes, options, canHold] = change
    if (many && canHold) {
      keyframes = keyframes.map(({ transform }) => ({ '--motion-move': transform }))
    }
    move.animation = element.animate(keyframes, options)
    if (many && canHold) hold(element as HTMLElement, move.animation)
  }
  for (let [element, move] of ends) {
    if (!moving.get(element)) continue
    for (let parent = move.parent; parent && !move.animation; parent = parent.parent) {
      move.animation = parent.animation
    }
    moves.set(element, move)
  }
}

/** Lets `--motion-move` move the element, until the animation is over. */
function hold(element: HTMLElement, animation: Animation) {
  let { style } = element
  let own = style.transform
  let release = () => {
    // There may be a new animation already.
    if (releases.get(element) !== release) return
    releases.delete(element)
    // Unless somebody else changed it.
    if (style.transform === MOVE) style.transform = own
  }
  style.transform = MOVE
  releases.set(element, release)
  animation.onfinish = animation.oncancel = release
}

/**
 * The arguments for `animate()`, if it doesn't just move along with its parent.
 * And whether its `transform` can be set without side effects.
 */
function prepare(
  element: HTMLElement,
  move: Move,
): [Keyframe[], KeyframeAnimationOptions, boolean] | null {
  let { to, parent, settle, easing } = move
  let style = getComputedStyle(element)
  let own = style.transform === 'none' ? '' : `${style.transform} `
  let origin = style.transformOrigin.split(' ').map(parseFloat)
  // Pixels on the screen for one of the element, if it or something around it is scaled.
  let zoom = [to[2] / (element.offsetWidth || to[2]), to[3] / (element.offsetHeight || to[3])]

  // Setting it would start a transition, or lose the `!important`.
  let canHold =
    !element.style.getPropertyPriority('transform') &&
    !(
      /all|transform/.test(style.transitionProperty) &&
      /[1-9]/.test(style.transitionDuration + style.transitionDelay)
    )

  let still = true
  let createKeyframe = (box: Box) => {
    still &&= isSame(box, to)
    let [x, y] = [0, 1].map((i) => {
      let scale = box[i + 2]! / to[i + 2]!
      return (box[i]! - to[i]!) / zoom[i]! - origin[i]! * (1 - scale)
    })
    let scale = `${box[2] / to[2]}, ${box[3] / to[3]}`
    return { transform: `${own}translate(${x}px, ${y}px) scale(${scale})` }
  }

  if (!parent) {
    return [[move.from!, to].map(createKeyframe), { duration: settle, easing }, canHold]
  }

  // It has to make up for what happens to its parent, which no single curve can.
  let duration = settle
  for (let node: Move | null = parent; node; node = node.parent) {
    duration = Math.max(duration, node.settle)
  }
  let count = Math.ceil(duration / FRAME)
  let keyframes = Array.from({ length: count + 1 }, (_, i) => {
    let time = i === count ? Infinity : (i * duration) / count
    let box = boxAt(move, time)
    let around = boxAt(parent, time)
    let scale = [around[2] / parent.to[2], around[3] / parent.to[3]]
    return createKeyframe([
      parent.to[0] + (box[0] - around[0]) / scale[0]!,
      parent.to[1] + (box[1] - around[1]) / scale[1]!,
      box[2] / scale[0]!,
      box[3] / scale[1]!,
    ])
  })
  return still ? null : [keyframes, { duration }, canHold]
}

/** Milliseconds between keyframes. */
const FRAME = 16

function boxAt({ from, to, spring, settle, parent }: Move, time: number): Box {
  if (!from) {
    // Travels with its parent, but keeps its size.
    let [x, y] = parent ? boxAt(parent, time) : to
    let [endX, endY] = parent ? parent.to : to
    return [to[0] + x - endX, to[1] + y - endY, to[2], to[3]]
  }
  if (time >= settle) return to
  let { position } = springAt(spring, time)
  return combine(from, to, (a, b) => a + (b - a) * position)
}

function getBox(element: Element): Box {
  let { x, y, width, height } = element.getBoundingClientRect()
  return [x, y, width, height]
}

function hasSize([, , width, height]: Box) {
  return width > 0 && height > 0
}

function isVisible([x, y, width, height]: Box) {
  return x < innerWidth && y < innerHeight && x + width > 0 && y + height > 0
}

function isSame(a: Box, b: Box) {
  return a.every((value, i) => Math.abs(value - b[i]!) < 0.1)
}

function combine(a: Box, b: Box, change: (a: number, b: number, i: number) => number) {
  return a.map((value, i) => change(value, b[i]!, i)) as Box
}
