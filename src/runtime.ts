import { createCurve, toNumbers, type Curves } from './curve.js'
import { spring, springAt, type Spring } from './physics.js'

export { snapTo } from './drag.js'
export { layout } from './layout.js'

/**
 * Lets springs keep their speed when they are interrupted (`interrupt: carry`).
 *
 * CSS starts every transition at zero speed, which is visible as a hitch. This
 * replaces the curve of the new transition once, when it starts. After that the
 * browser plays it, there is no work per frame.
 */

interface Run {
  animation: CSSTransition
  spring: Spring
  /** Timeline time at which the movement began, after any delay. */
  start: number
  from: string
  to: string
  /** How far it was when it got interrupted, in milliseconds. */
  cancelled: number | null
}

const runs = new WeakMap<Element, Map<string, Run>>()
let started: TransitionEvent[] = []

if (typeof document !== 'undefined') {
  document.addEventListener('transitionrun', onRun, true)
  document.addEventListener('transitioncancel', onCancel, true)
}

function onCancel(event: TransitionEvent) {
  let run = runs.get(event.target as Element)?.get(event.pseudoElement + event.propertyName)
  if (run) run.cancelled = event.elapsedTime * 1000
}

function onRun(event: TransitionEvent) {
  // The callback runs in the same frame, after all other events. Reading all
  // styles before the first change keeps many elements at once fast.
  if (started.push(event) === 1) requestAnimationFrame(update)
}

function update() {
  let events = started
  started = []

  let batch: Batch = { settings: new Map(), animations: new Map(), curves: new Map() }
  let changes = events.map((event) => prepare(event, batch))
  for (let change of changes) change?.()
}

/** What many transitions that start at the same time have in common. */
interface Batch {
  settings: Map<string, Map<Element, { duration: number; bounce: number } | null>>
  /** By element, then by pseudo-element and property. */
  animations: Map<Element, Map<string, CSSTransition>>
  curves: Curves
}

function readSettings(element: Element, pseudoElement: string, { settings }: Batch) {
  let byElement = settings.get(pseudoElement)
  if (!byElement) settings.set(pseudoElement, (byElement = new Map()))

  let result = byElement.get(element)
  if (result === undefined) {
    let style = getComputedStyle(element, pseudoElement || null)
    let carry = style.getPropertyValue('--motion-interrupt').trim() === 'carry'
    let [duration, bounce] = carry
      ? style.getPropertyValue('--motion-spring').trim().split(' ').map(Number)
      : []
    result = duration && bounce !== undefined ? { duration, bounce } : null
    byElement.set(element, result)
  }
  return result
}

/** One lookup for all of them. In Chrome, `element.getAnimations()` goes through the whole page. */
function findAnimation(element: Element, key: string, { animations }: Batch) {
  if (animations.size === 0) {
    for (let animation of document.getAnimations() as CSSTransition[]) {
      let effect = animation.effect as KeyframeEffect | null
      if (!animation.transitionProperty || !effect?.target) continue
      let byKey = animations.get(effect.target)
      if (!byKey) animations.set(effect.target, (byKey = new Map()))
      byKey.set((effect.pseudoElement ?? '') + animation.transitionProperty, animation)
    }
  }
  return animations.get(element)?.get(key)
}

function prepare({ target, pseudoElement, propertyName }: TransitionEvent, batch: Batch) {
  let element = target as HTMLElement
  let settings = readSettings(element, pseudoElement, batch)
  if (!settings) return
  let { duration, bounce } = settings

  let key = pseudoElement + propertyName
  let animation = findAnimation(element, key, batch)
  if (!animation) return

  let effect = animation.effect as KeyframeEffect
  let name = propertyName.startsWith('--')
    ? propertyName
    : propertyName.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())
  let [from, to] = effect.getKeyframes().map((keyframe) => String(keyframe[name]))
  if (from === undefined || to === undefined) return

  let byProperty = runs.get(element)
  if (!byProperty) runs.set(element, (byProperty = new Map()))
  let previous = byProperty.get(key)

  let delay = effect.getTiming().delay ?? 0
  let now = Number(document.timeline.currentTime)
  let start = Number(animation.startTime ?? now - Number(animation.currentTime ?? 0)) + delay
  let run: Run = { animation, spring: spring(duration, bounce), start, from, to, cancelled: null }
  byProperty.set(key, run)

  if (previous && previous.cancelled !== null && delay === 0) {
    let interrupted = previous.start + previous.cancelled
    let ratio = compare(element, propertyName, previous, run)

    // Otherwise the previous one was cancelled earlier, for another reason.
    if (ratio !== null && Math.abs(start - interrupted) < 100) {
      let speed = springAt(previous.spring, previous.cancelled).speed
      run.spring.velocity = speed * ratio
      run.start = interrupted
      let timing = createCurve(run.spring, duration, batch.curves)

      return () => {
        effect.updateTiming(timing)
        // Safari would show the first frame twice.
        animation.startTime = interrupted
      }
    }
  }

  if (animation.startTime === null) {
    animation.ready.then(
      () => (run.start = Number(animation.startTime) + delay),
      () => {},
    )
  }
  return
}

/**
 * How much of the previous movement goes in the direction of the next one, as a
 * factor for its speed. Negative when it turns around.
 */
function compare(element: HTMLElement, property: string, previous: Run, next: Run) {
  let values = [previous.from, previous.to, next.from, next.to].map((value) =>
    toNumbers(element, property, value),
  )
  let [a, b, c, d] = values
  if (!a || !b || !c || !d || values.some((value) => value!.length !== a.length)) return null

  let along = 0
  let length = 0
  for (let i = 0; i < a.length; i++) {
    along += (b[i]! - a[i]!) * (d[i]! - c[i]!)
    length += (d[i]! - c[i]!) ** 2
  }
  return length > 0 ? along / length : null
}
