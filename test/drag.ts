import tailwind from '@tailwindcss/postcss'
import type { Browser, Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { BROWSERS, isMissing, loadRuntime, TAILWIND } from './browser.js'
import { build } from './helpers.js'

const STYLES = `
  ${TAILWIND}
  @spring snappy { duration: 300ms; bounce: 0; }
  @trait draggable { @motion { drag: y; snap: 0 50% 100%; } }
  .sheet {
    @adopt draggable;
    @apply fixed inset-x-0 bottom-0 m-0 h-75 w-full max-w-none bg-white p-0 ease-snappy transition-all duration-snappy;
  }
  .list { @apply h-40 overflow-auto; }
  .tall { @apply h-200; }
  .row { @apply fixed top-0 left-0 h-20 w-50; @motion { drag: x; snap: 0 calc(-1 * --spacing(25)); } }
  .modal { @apply fixed inset-x-0 top-auto bottom-0 m-0 h-75 w-full max-w-none p-0 ease-snappy duration-snappy;
    @motion { drag: y; snap: 0 100%; enter: translate-y-full; exit: translate-y-full; } }
`

const SHEET = `<div id="el" class="sheet"><button id="button">Ok</button><input id="input">
  <div class="row-area" style="height: 60px">Text to select</div>
  <div class="list" id="list"><div class="tall">List</div></div></div>`

let css: string | undefined

type Snap = { index: number; y: number }

export function testDrag(name: 'chrome' | 'firefox') {
  describe.skipIf(isMissing(name))(`drag in ${name}`, () => {
    let browser: Browser
    beforeAll(async () => {
      browser = await BROWSERS[name]()
    }, 30_000)
    afterAll(() => browser?.close())

    async function open(body = SHEET, options: Parameters<Browser['newPage']>[0] = {}) {
      css ??= (await build({ 'app.css': STYLES }, [tailwind()])).css
      let page = await browser.newPage({ viewport: { width: 800, height: 600 }, ...options })
      await page.setContent(`<!doctype html><style>${css}</style>${body}`)
      await loadRuntime(page)
      await page.evaluate(() => {
        let global = window as any
        global.snaps = []
        global.clicks = 0
        document.addEventListener('motion-snap', (event) => {
          let { index } = (event as CustomEvent).detail
          let y = (event.target as Element).getBoundingClientRect().y
          global.snaps.push({ index, y: Math.round(y) })
        })
        document.addEventListener('click', () => global.clicks++)
      })
      return page
    }

    /** How far it is from where the component puts it. */
    function offset(page: Page) {
      return page.evaluate(() => {
        let el = document.querySelector('#el')!
        let { x, y } = el.getBoundingClientRect()
        return el.classList.contains('row') ? x : y - (innerHeight - el.clientHeight)
      })
    }

    async function press(page: Page, x: number, y: number) {
      await page.mouse.move(x, y)
      await page.mouse.down()
    }

    async function landed(page: Page, count = 1): Promise<Snap> {
      await page.waitForFunction((count) => (window as any).snaps.length >= count, count)
      return page.evaluate((count) => (window as any).snaps[count - 1], count)
    }

    /** Moves in a straight line, and stands still before letting go. */
    async function dragSlowly(page: Page, from: [number, number], to: [number, number]) {
      await press(page, ...from)
      await page.mouse.move(...to, { steps: 10 })
      await page.waitForTimeout(150)
      await page.mouse.up()
    }

    test('follows the pointer and lands on the nearest point', async () => {
      let page = await open()
      await press(page, 400, 350)
      await page.mouse.move(400, 450, { steps: 10 })
      await page.waitForTimeout(150)
      let y = await offset(page)
      // It starts to move after a few pixels, without a jump.
      expect(y).toBeGreaterThan(90)
      expect(y).toBeLessThan(100)

      await page.mouse.up()
      expect(await landed(page)).toEqual({ index: 1, y: 450 })
      await page.close()
    })

    test('goes back if it was not moved far enough', async () => {
      let page = await open()
      await dragSlowly(page, [400, 350], [400, 410])
      expect(await landed(page)).toEqual({ index: 0, y: 300 })
      // The component is in charge of its position again.
      expect(await page.locator('#el').evaluate((el) => (el as HTMLElement).style.cssText)).toBe('')
      await page.close()
    })

    test('a flick goes to the next point', async () => {
      let page = await open()
      await press(page, 400, 350)
      await page.mouse.move(400, 420, { steps: 2 })
      await page.mouse.up()
      expect(await landed(page)).toMatchObject({ index: 1 })

      await press(page, 400, 500)
      await page.mouse.move(400, 430, { steps: 2 })
      await page.mouse.up()
      expect(await landed(page, 2)).toMatchObject({ index: 0 })
      await page.close()
    })

    test('keeps the speed of the pointer when it lets go', async () => {
      let page = await open()
      await page.evaluate(() => {
        let global = window as any
        let moves: PointerEvent[] = []
        addEventListener('pointermove', (event) => moves.push(event))
        addEventListener('pointerup', (event) => {
          let recent = moves.filter((move) => event.timeStamp - move.timeStamp < 100)
          let first = recent[0]!
          let finger = (event.clientY - first.clientY) / (event.timeStamp - first.timeStamp)
          let el = document.querySelector<HTMLElement>('#el')!
          let [animation] = el.getAnimations()
          animation!.pause()
          let at = (time: number) => {
            animation!.currentTime = time
            return el.getBoundingClientRect().y
          }
          let positions = []
          for (let time = 0; time <= 300; time += 10) positions.push(at(time) - 300)
          global.result = { finger, positions }
          animation!.currentTime = 0
          animation!.play()
        })
      })
      await press(page, 400, 350)
      for (let y = 355; y <= 440; y += 5) {
        await page.mouse.move(400, y)
        await page.waitForTimeout(8)
      }
      let before = await offset(page)
      await page.mouse.up()
      let { finger, positions } = await page.evaluate(() => (window as any).result)
      let { index } = await landed(page)
      expect(finger).toBeGreaterThan(0.1)
      expect(Math.abs(positions[0] - before)).toBeLessThan(6)

      // Step through a real spring that starts with the speed of the pointer.
      let target = index * 150
      let [x, v] = [positions[0], finger]
      let frequency = (2 * Math.PI) / 300
      let errors = positions.map((position: number, i: number) => {
        for (let n = 0; i > 0 && n < 1000; n++) {
          v += (frequency ** 2 * (target - x) - 2 * frequency * v) * 0.01
          x += v * 0.01
        }
        return Math.abs(position - x)
      })
      expect(Math.max(...errors)).toBeLessThan(2)
      await page.close()
    })

    test('resists past the last point', async () => {
      let page = await open()
      await press(page, 400, 500)
      await page.mouse.move(400, 300, { steps: 10 })
      await page.waitForTimeout(150)
      let y = await offset(page)
      expect(y).toBeLessThan(-40)
      expect(y).toBeGreaterThan(-120)
      await page.mouse.up()
      expect(await landed(page)).toEqual({ index: 0, y: 300 })
      await page.close()
    })

    test('can be caught while it moves', async () => {
      let page = await open()
      await press(page, 400, 350)
      await page.mouse.move(400, 420, { steps: 2 })
      await page.mouse.up()
      await page.waitForTimeout(60)
      let jump = await page.evaluate(async () => {
        let el = document.querySelector<HTMLElement>('#el')!
        let animation = el.getAnimations()[0]!
        animation.pause()
        await animation.ready
        return el.getBoundingClientRect().y
      })
      await press(page, 400, 500)
      await page.mouse.move(400, 505)
      await page.waitForTimeout(50)
      expect(Math.abs((await offset(page)) + 300 - jump)).toBeLessThan(3)
      expect(await page.evaluate(() => (window as any).snaps.length)).toBe(0)
      await page.mouse.up()
      await landed(page)
      await page.close()
    })

    test('moves sideways, and ignores the other direction', async () => {
      let page = await open('<div id="el" class="row">Row</div>')
      await press(page, 100, 20)
      await page.mouse.move(100, 70, { steps: 5 })
      expect(await offset(page)).toBe(0)
      await page.mouse.up()
      await dragSlowly(page, [150, 20], [70, 20])
      expect(await landed(page)).toMatchObject({ index: 1 })
      expect(await offset(page)).toBe(-100)
      await page.close()
    })

    test('stays at a percentage when its size changes', async () => {
      let page = await open()
      await dragSlowly(page, [400, 350], [400, 500])
      await landed(page)
      await page.evaluate(
        () => (document.querySelector<HTMLElement>('#el')!.style.height = '200px'),
      )
      await page.waitForTimeout(500)
      expect(await offset(page)).toBe(100)
      await page.close()
    })

    test('only a press without a drag is a click', async () => {
      let page = await open()
      let clicks = () => page.evaluate(() => (window as any).clicks)
      await page.click('#button')
      expect(await clicks()).toBe(1)
      let { x, y } = (await page.locator('#button').boundingBox())!
      await dragSlowly(page, [x + 5, y + 5], [x + 5, y + 60])
      await landed(page)
      expect(await clicks()).toBe(1)
      await page.click('#button')
      expect(await clicks()).toBe(2)
      await page.close()
    })

    test('does not start in a field, and does not select text', async () => {
      let page = await open()
      let { x, y } = (await page.locator('#input').boundingBox())!
      await press(page, x + 5, y + 5)
      await page.mouse.move(x + 5, y + 100, { steps: 5 })
      expect(await offset(page)).toBe(0)
      await page.mouse.up()

      await dragSlowly(page, [30, 345], [100, 480])
      await landed(page)
      expect(await page.evaluate(() => String(getSelection()))).toBe('')
      await page.close()
    })

    test('follows the pointer with reduced motion, but lands at once', async () => {
      let page = await open(SHEET, { reducedMotion: 'reduce' })
      await press(page, 400, 350)
      await page.mouse.move(400, 450, { steps: 10 })
      await page.waitForTimeout(150)
      expect(await offset(page)).toBeGreaterThan(90)
      await page.mouse.up()
      let [animations, snaps] = await page.evaluate(() => [
        document.querySelector('#el')!.getAnimations().length,
        (window as any).snaps,
      ])
      expect(animations).toBe(0)
      expect(snaps).toEqual([{ index: 1, y: 450 }])
      await page.close()
    })

    test('snapTo moves without a drag', async () => {
      let page = await open()
      let snapTo = (index: number) =>
        page.evaluate((index) => {
          let el = document.querySelector('#el')!
          ;(window as any).snapTo(el, index)
          return el.getAnimations().length
        }, index)
      expect(await snapTo(2)).toBe(1)
      expect(await landed(page)).toEqual({ index: 2, y: 600 })
      await snapTo(0)
      expect(await landed(page, 2)).toEqual({ index: 0, y: 300 })
      await expect(snapTo(3)).rejects.toThrow(/no snap point 3/i)
      await page.close()
    })

    test('writes once per frame', async () => {
      let page = await open()
      await page.evaluate(() =>
        addEventListener('pointerdown', (event) => ((window as any).id = event.pointerId)),
      )
      await press(page, 400, 350)
      await page.mouse.move(400, 370, { steps: 5 })
      await page.waitForTimeout(100)
      let writes = await page.evaluate(async () => {
        let el = document.querySelector('#el')!
        let count = 0
        let observer = new MutationObserver((records) => void (count += records.length))
        observer.observe(el, { attributes: true })
        for (let i = 0; i < 20; i++) {
          let init = { pointerId: (window as any).id, clientX: 400, clientY: 370 + i, buttons: 1 }
          el.dispatchEvent(new PointerEvent('pointermove', { ...init, bubbles: true }))
        }
        await new Promise(requestAnimationFrame)
        await new Promise(requestAnimationFrame)
        return count
      })
      expect(writes).toBe(1)
      await page.mouse.up()
      await page.close()
    })

    test('a dialog can be swiped away and opens in place again', async () => {
      let page = await open('<dialog id="el" class="modal"><p>Text</p></dialog>')
      let openDialog = () =>
        page.evaluate(async () => {
          let el = document.querySelector<HTMLDialogElement>('#el')!
          el.showModal()
          await Promise.allSettled(el.getAnimations().map((animation) => animation.finished))
          await new Promise((resolve) => setTimeout(resolve, 500))
          return Math.round(el.getBoundingClientRect().y)
        })
      await page.evaluate(() =>
        document.addEventListener('motion-snap', (event) => {
          if ((event as CustomEvent).detail.index === 1) (event.target as HTMLDialogElement).close()
        }),
      )
      for (let count of [1, 2]) {
        expect(await openDialog()).toBe(300)
        await dragSlowly(page, [400, 350], [400, 560])
        expect(await landed(page, count)).toEqual({ index: 1, y: 600 })
        // Opens again right after it was closed, and once it's hidden.
        if (count === 2) await page.waitForTimeout(600)
        expect(await page.evaluate(() => document.querySelector('dialog')!.open)).toBe(false)
      }
      expect(await openDialog()).toBe(300)

      // Closing without a drag is up to `exit`.
      let moving = await page.evaluate(() => {
        let el = document.querySelector<HTMLDialogElement>('#el')!
        el.close()
        return el
          .getAnimations()
          .map((animation) => (animation as CSSTransition).transitionProperty)
      })
      expect(moving).toContain('translate')
      await page.close()
    })

    test.runIf(name === 'chrome')('touch drags the sheet and scrolls a list in it', async () => {
      let page = await open(SHEET, { hasTouch: true })
      let client = await page.context().newCDPSession(page)
      let swipe = async (from: number, to: number) => {
        let send = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
          client.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: y === undefined ? [] : [{ x: 400, y }],
          })
        await send('touchStart', from)
        for (let i = 1; i <= 10; i++) {
          await send('touchMove', from + ((to - from) * i) / 10)
          await page.waitForTimeout(16)
        }
        await page.waitForTimeout(150)
        let y = await offset(page)
        await send('touchEnd')
        return y
      }
      await page.evaluate(() => {
        let el = document.querySelector('#el')!
        new MutationObserver(() => ((window as any).touched = true)).observe(el, {
          attributes: true,
        })
      })
      await swipe(500, 420)
      expect(await page.evaluate(() => (window as any).touched)).toBe(undefined)
      expect(await page.locator('#list').evaluate((el) => el.scrollTop)).toBeGreaterThan(30)

      expect(await swipe(345, 450)).toBeGreaterThan(70)
      expect(await landed(page)).toMatchObject({ index: 1 })
      await page.close()
    })
  })
}
