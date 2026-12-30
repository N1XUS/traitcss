import tailwind from '@tailwindcss/postcss'
import type { Browser, Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { BROWSERS, isMissing, loadRuntime, TAILWIND } from './browser.js'
import { build } from './helpers.js'

const STYLES = `
  ${TAILWIND}
  @spring snappy { duration: 300ms; bounce: 0.3; }
  @spring slow { duration: 600ms; bounce: 0; }
  @trait gliding { @motion { layout: snappy; } }
  .item { @adopt gliding; @apply h-10 w-50; }
  .slow { @apply h-10 w-50; @motion { layout: slow; } }
  .box { @adopt gliding; @apply absolute top-10 left-10 h-20 w-40; }
  .box.big { @apply top-30 left-60 h-60 w-100; }
  .label { @adopt gliding; @apply m-2 h-5 w-20; }
  .hover { @apply transition-transform duration-1000; }
`

const LIST = `<div id="list">${['a', 'b', 'c'].map((id) => `<div class="item" id="${id}">${id}</div>`).join('')}</div>`

type Box = [x: number, y: number, width: number, height: number]

let css: string | undefined

export function testLayout(name: 'chrome' | 'firefox') {
  testMode(name, false)
  testMode(name, true)
}

/**
 * `crowd`: pretends to be Safari, where many elements at once move in another
 * way. Others that nobody asks about make it many.
 */
function testMode(name: 'chrome' | 'firefox', crowd: boolean) {
  describe.skipIf(isMissing(name))(`layout in ${name}${crowd ? ', like Safari' : ''}`, () => {
    let browser: Browser
    beforeAll(async () => {
      browser = await BROWSERS[name]()
    }, 30_000)
    afterAll(() => browser?.close())

    async function open(body: string, options: Parameters<Browser['newPage']>[0] = {}) {
      css ??= (await build({ 'app.css': STYLES }, [tailwind()])).css
      let page = await browser.newPage({ viewport: { width: 800, height: 600 }, ...options })
      let others = `<div id="crowd" style="position: absolute; top: 0; right: 0">${'<i class="item other" style="display: block; width: 5px; height: 5px"></i>'.repeat(20)}</div>`
      await page.setContent(`<!doctype html><style>${css}</style>${body}${crowd ? others : ''}`)
      await loadRuntime(page)
      await page.evaluate((crowd) => {
        let global = window as any
        if (crowd) {
          global.GestureEvent = class {}
          let { layout } = global
          global.layout = (change: () => unknown) =>
            layout(() => {
              global.$('crowd').style.marginTop = global.$('crowd').style.marginTop ? '' : '50px'
              return change()
            })
        }
        global.animations = () =>
          document
            .getAnimations()
            .filter(({ effect }) => !(effect as KeyframeEffect).target!.matches('.other'))
        global.$ = (id: string) => document.getElementById(id)
        global.box = (id: string) => {
          let { x, y, width, height } = global.$(id).getBoundingClientRect()
          return [x, y, width, height]
        }
        // Slow frames must not matter, so animations are played by hand.
        global.seek = (time: number) => {
          for (let animation of global.animations()) {
            animation.pause()
            animation.currentTime = time
          }
        }
        global.finish = async () => {
          for (let animation of global.animations()) animation.finish()
          // What comes after an animation happens before the next frame is shown.
          await new Promise(requestAnimationFrame)
          await new Promise(requestAnimationFrame)
        }
      }, crowd)
      return page
    }

    /** Runs `change` in `layout()`, and says where `ids` are before and during it. */
    function run(page: Page, change: string, ids: string[], times: number[]) {
      return page.evaluate(
        async ({ change, ids, times }) => {
          let { box, seek, layout, animations, finish } = window as any
          let before: Box[] = ids.map(box)
          layout(new Function(change))
          let count: number = animations().length
          let during = times.map((time): Box[] => (seek(time), ids.map(box)))
          await finish()
          return { before, during, after: ids.map(box) as Box[], count }
        },
        { change, ids, times },
      )
    }

    function expectBox(actual: Box, expected: Box, tolerance = 0.5) {
      let errors = actual.map((value, i) => Math.abs(value - expected[i]!))
      expect(Math.max(...errors), `${actual} is not ${expected}`).toBeLessThan(tolerance)
    }

    /** Steps through a real spring. */
    function simulate(time: number, bounce = 0.3, duration = 300, speed = 0) {
      let frequency = (2 * Math.PI) / duration
      let [x, v] = [0, speed]
      for (let i = 0; i < time * 100; i++) {
        v += (frequency ** 2 * (1 - x) - 2 * (1 - bounce) * frequency * v) * 0.01
        x += v * 0.01
      }
      return { x, v }
    }

    const mix = (a: Box, b: Box, progress: number) =>
      a.map((value, i) => value + (b[i]! - value) * progress) as Box

    test('elements glide to their new place', async () => {
      let page = await open(LIST)
      let times = [0, 50, 100, 200]
      let { before, during, after } = await run(page, `$('list').append($('a'))`, ['a', 'b'], times)
      expect(after.map(([, y]) => y - before[1]![1])).toEqual([40, -40])
      times.forEach((time, i) => {
        for (let k of [0, 1]) {
          expectBox(during[i]![k]!, mix(before[k]!, after[k]!, simulate(time).x), 1)
        }
      })
      await page.close()
    })

    test.each([
      ['', ''],
      ['transform-origin', 'transform-origin: 0 100%'],
      ['an own transform', 'transform: translate(30px, 10px)'],
      ['an own translate and scale', 'translate: 20px 10px; scale: 0.5'],
    ])('changes in size are animated too %s', async (_, style) => {
      let page = await open(`<div class="box" id="el" style="${style}">Text</div>`)
      let change = `$('el').classList.add('big')`
      let { before, during, after } = await run(page, change, ['el'], [0, 60])
      expect(after[0]![2] / before[0]![2]).toBeCloseTo(2.5)
      expectBox(during[0]![0]!, before[0]!)
      expectBox(during[1]![0]!, mix(before[0]!, after[0]!, simulate(60).x), 2)
      await page.close()
    })

    test('an element in a growing one is not distorted', async () => {
      let page = await open(
        `<div class="box" id="el"><div><p class="label" id="label">Text</p></div></div>`,
      )
      let times = [0, 30, 60, 90, 150, 250]
      let change = `$('el').classList.add('big')`
      let { before, during, after } = await run(page, change, ['el', 'label'], times)
      expect(before[1]!.slice(2)).toEqual([80, 20])
      times.forEach((time, i) => {
        let progress = simulate(time).x
        expectBox(during[i]![0]!, mix(before[0]!, after[0]!, progress), 2)
        expectBox(during[i]![1]!, mix(before[1]!, after[1]!, progress), 2)
      })
      await page.close()
    })

    test.each([
      ['was hidden', '<p class="label" id="label" style="display: none">Text</p>', ''],
      ['is new', '', `$('el').innerHTML = '<p class="label" id="label">Text</p>';`],
    ])('an element that %s is not distorted either', async (_, html, add) => {
      let page = await open(`<div class="box" id="el">${html}</div>`)
      let result = await page.evaluate(async (add) => {
        let { $, box, layout, seek, finish } = window as any
        let change = `${add} $('label').style.display = ''; $('el').classList.add('big')`
        layout(new Function(change))
        let boxes = [0, 40, 80, 160].map((time) => (seek(time), [box('el'), box('label')]))
        await finish()
        return { boxes, end: [box('el'), box('label')], $: !!$ }
      }, add)
      let relative = ([outer, inner]: Box[]): Box => [
        inner![0] - outer![0],
        inner![1] - outer![1],
        inner![2],
        inner![3],
      ]
      expect(result.boxes[0]![0]![2]).toBeCloseTo(160)
      for (let boxes of result.boxes) expectBox(relative(boxes), relative(result.end))
      await page.close()
    })

    test('an element that stays in place does so while its parent moves', async () => {
      let page = await open(`<div class="box" id="el">
        <div class="label" id="label" style="position: absolute; left: 0; top: 0"></div></div>`)
      let change = `$('el').style.left = '140px'; $('label').style.left = '-100px'`
      let { before, during, after } = await run(page, change, ['label'], [0, 50, 100])
      expect(after).toEqual(before)
      for (let boxes of during) expectBox(boxes[0]!, before[0]!, 1.5)
      await page.close()
    })

    test('an element that moves with its parent needs no animation', async () => {
      let page = await open(`<div class="box" id="el"><div class="label" id="label"></div></div>`)
      let { count } = await run(page, `$('el').style.left = '140px'`, ['el', 'label'], [])
      expect(count).toBe(1)
      await page.close()
    })

    test('keeps position and speed when the layout changes again', async () => {
      let page = await open(LIST)
      let result = await page.evaluate(async () => {
        let { $, box, layout, seek, animations, finish } = window as any
        layout(() => $('list').append($('a')))
        let start = box('a')
        let [animation] = $('a').getAnimations()
        await animation.ready
        seek(80)
        await new Promise(requestAnimationFrame)
        // Speed is only kept if it's running.
        for (let animation of animations()) animation.play()
        let interrupted = Number(animation.currentTime)
        let before = box('a')
        layout(() => $('list').prepend($('a')))
        let positions = [0, 20, 40, 60, 100].map((time) => (seek(time), box('a')[1]))
        await finish()
        return { start, interrupted, before, positions, end: box('a') }
      })
      let first = simulate(result.interrupted)
      let range = 80
      let [from, to] = [result.before[1], result.end[1]]
      expect(Math.abs(from - (result.start[1] + range * first.x))).toBeLessThan(1)
      let speed = (first.v * range) / (to - from)
      ;[0, 20, 40, 60, 100].forEach((time, i) => {
        let expected = from + (to - from) * simulate(time, 0.3, 300, speed).x
        expect(Math.abs(result.positions[i] - expected)).toBeLessThan(1.5)
      })
      await page.close()
    })

    test('each one uses its own spring', async () => {
      let page = await open(LIST.replace('class="item" id="b"', 'class="slow" id="b"'))
      let { before, during, after } = await run(page, `$('list').append($('a'))`, ['a', 'b'], [100])
      expectBox(during[0]![0]!, mix(before[0]!, after[0]!, simulate(100).x), 1)
      expectBox(during[0]![1]!, mix(before[1]!, after[1]!, simulate(100, 0, 600).x), 1)
      await page.close()
    })

    test('leaves everything else alone', async () => {
      let page = await open(
        `<div id="space"></div>${LIST}<div style="height: 2000px"></div><div class="item" id="far"></div>`,
      )
      let animated = (change: string) =>
        page.evaluate(async (change) => {
          let { layout, animations, finish } = window as any
          layout(new Function(change))
          let targets = animations().map(({ effect }: Animation) => {
            return (effect as KeyframeEffect).target!.id
          })
          await finish()
          return targets
        }, change)
      // New ones, those that did not move, and those nobody can see.
      let add = `$('b').insertAdjacentHTML('beforebegin', '<div class="item" id="new"></div>')`
      expect(await animated(add)).toEqual(['b', 'c'])
      expect(await animated(`$('b').remove()`)).toEqual(['c'])
      expect(await animated(`$('list').style.color = 'red'`)).toEqual([])
      expect(await animated(`$('c').style.display = 'none'`)).toEqual([])
      expect(await animated(`$('c').style.display = ''`)).toEqual([])
      expect(
        await page.evaluate(
          () => document.querySelectorAll('[style*=transform]:not(.other)').length,
        ),
      ).toBe(0)
      await page.close()
    })

    // Safari needs a graphics layer for each animated `transform`, which takes long for many.
    test(`${crowd ? 'does not animate' : 'animates'} \`transform\` itself`, async () => {
      let page = await open(LIST.replace('id="c"', 'id="c" style="transform: scale(0.5)"'))
      let result = await page.evaluate(async () => {
        let { $, layout, finish } = window as any
        let read = () => ['a', 'b', 'c'].map((id) => $(id).style.transform)
        $('b').classList.add('hover')
        layout(() => $('list').prepend($('c')))
        let properties = ['a', 'b', 'c'].map((id) => {
          let [animation, ...rest] = $(id).getAnimations()
          let [frame] = animation.effect.getKeyframes()
          return [rest.length, 'transform' in frame, animation instanceof CSSTransition]
        })
        // Somebody else changes one of them on the way.
        $('a').style.transform = 'scale(2)'
        await finish()
        return { properties, after: read(), left: $('b').getAnimations().length }
      })
      // With a transition for `transform`, setting it would start that.
      expect(result.properties).toEqual([
        [0, !crowd, false],
        [0, true, false],
        [0, !crowd, false],
      ])
      expect(result.after).toEqual(['scale(2)', '', 'scale(0.5)'])
      expect(result.left).toBe(0)
      await page.close()
    })

    test('does not move with reduced motion', async () => {
      let page = await open(LIST, { reducedMotion: 'reduce' })
      let { count, after } = await run(page, `$('list').append($('a'))`, ['a'], [])
      expect(count).toBe(0)
      expect(after[0]![1]).toBe(80)
      await page.close()
    })

    test('waits for a change that takes time, and passes on its result', async () => {
      let page = await open(LIST)
      let result = await page.evaluate(async () => {
        let { $, layout, box, seek } = window as any
        let sync = layout(() => 1)
        let promise = layout(async () => {
          await Promise.resolve()
          $('list').append($('a'))
          return 2
        })
        let value = await promise
        seek(0)
        let error = await layout(() => Promise.reject(new Error('no'))).catch(
          (e: Error) => e.message,
        )
        return [sync, value, box('a')[1], error]
      })
      expect(result).toEqual([1, 2, 0, 'no'])
      await page.close()
    })

    test('moves 500 elements without a freeze', async () => {
      let page = await open(
        `<div id="list" style="display: flex; flex-wrap: wrap">${'<i class="item" style="width: 10px; height: 10px"></i>'.repeat(500)}</div>`,
      )
      let [count, times] = await page.evaluate(() => {
        let { $, layout } = window as any
        let times = [0, 1, 2].map(() => {
          let start = performance.now()
          layout(() => $('list').prepend(...[...$('list').children].reverse()))
          return performance.now() - start
        })
        return [(window as any).animations().length, times.sort((a, b) => a - b)] as const
      })
      expect(count).toBeGreaterThan(400)
      // Generous, as other tests run at the same time.
      expect(times[1]).toBeLessThan(150)
      await page.close()
    })
  })
}
