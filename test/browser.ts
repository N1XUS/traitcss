import tailwind from '@tailwindcss/postcss'
import fs from 'node:fs'
import path from 'node:path'
import { chromium, firefox, type Browser, type Page } from 'playwright-core'
import { build as bundle } from 'vite'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { build } from './helpers.js'

const root = path.resolve(import.meta.dirname, '..')

// Uses the installed Chrome. Set `CHROME_PATH` for another Chromium.
const chromePath = process.env.CHROME_PATH
export const BROWSERS = {
  chrome: () =>
    chromium.launch(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }),
  // Optional: `npx playwright-core install firefox`
  firefox: () => firefox.launch(),
}

let css: string | undefined
let runtime: string | undefined

export async function buildRuntime() {
  let result = await bundle({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: true,
      lib: { entry: path.join(root, 'src/runtime.ts'), formats: ['es'] },
    },
  })
  let output = (Array.isArray(result) ? result[0]! : result) as { output: { code: string }[] }
  return output.output[0]!.code
}

/** Makes `snapTo` and `layout` global in a page. */
export async function loadRuntime(page: Page) {
  runtime ??= await buildRuntime()
  let url = `data:text/javascript,${encodeURIComponent(runtime).replaceAll("'", '%27')}`
  await page.addScriptTag({
    type: 'module',
    content: `import * as runtime from '${url}'; Object.assign(window, runtime)`,
  })
  await page.waitForFunction(() => 'snapTo' in window)
}

export const TAILWIND = `@import "${root}/node_modules/tailwindcss/index.css" source(none);`

async function buildStyles() {
  let result = await build(
    {
      'app.css': `
        ${TAILWIND}
        @import './traits.css';
        @spring snappy { duration: 300ms; bounce: 0.3; }
        @spring bouncy { duration: 300ms; bounce: 0.7; }
        .plain { @motion { enter: opacity-0 translate-y-4; exit: opacity-0 scale-50; } }
        .springy {
          @apply ease-snappy duration-snappy;
          @motion { enter: opacity-0 translate-y-4; exit: opacity-0 scale-50; }
        }
        .shared { @adopt appearing; }
        .pop { @apply ease-bouncy duration-bouncy; @motion { exit: scale-50; } }
        .flex-dialog { @apply flex; @motion { exit: opacity-0; } }
        .linear { transition: opacity 1s linear; @motion { exit: opacity-0; } }
        .enter-only { @motion { enter: opacity-0; } }
        .backdrop {
          @motion { exit: opacity-0; }
          &::backdrop { @motion { enter: opacity-0; } }
          &:not([open])::backdrop { @apply opacity-0; }
        }
        .button { @apply transition-transform ease-snappy duration-snappy; }
        .button.pressed { @apply scale-50 opacity-50; }
        .uses-spring { transition: opacity var(--transition-duration-snappy) var(--ease-snappy); }`,
      'traits.css': `@trait appearing { @motion { enter: opacity-0 translate-y-4; exit: opacity-0 scale-50; } }`,
    },
    [tailwind()],
  )
  return result.css
}

export function isMissing(name: keyof typeof BROWSERS) {
  return name === 'firefox' && !fs.existsSync(firefox.executablePath())
}

export function testBrowser(name: 'chrome' | 'firefox') {
  // Elsewhere the backdrop is gone as soon as a dialog closes.
  let keepsBackdrop = name === 'chrome'
  describe.skipIf(isMissing(name))(name, () => {
    let browser: Browser
    beforeAll(async () => {
      browser = await BROWSERS[name]()
    }, 30_000)
    afterAll(() => browser?.close())

    async function open(body: string, reducedMotion: 'reduce' | 'no-preference' = 'no-preference') {
      css ??= await buildStyles()
      let page = await browser.newPage({ reducedMotion })
      await page.setContent(`<!doctype html><style>${css}</style>${body}`)
      return page
    }

    /** Run `action` on `#el`, stop the resulting transitions halfway and read the styles. */
    function halfway(page: Page, action: string) {
      return page.evaluate((action) => {
        let el = document.querySelector<HTMLElement>('#el')!
        el.getBoundingClientRect()
        new Function('el', action)(el)
        getComputedStyle(el).opacity
        let animations = el.getAnimations()
        for (let animation of animations) {
          animation.pause()
          animation.currentTime = Number(animation.effect!.getComputedTiming().duration) * 0.1
        }
        let isShown = () => {
          let { display, visibility, clipPath } = getComputedStyle(el)
          return display !== 'none' && visibility === 'visible' && clipPath === 'none'
        }
        let { opacity, translate, scale } = getComputedStyle(el)
        let box = el.getBoundingClientRect()
        let result = {
          shown: isShown(),
          center: [box.x + box.width / 2, box.y + box.height / 2].map(Math.round),
          opacity: Number(opacity),
          translate: parseFloat(translate.split(' ')[1] ?? '0'),
          scale: scale === 'none' ? 1 : parseFloat(scale),
          animated: animations.map((a) => (a as CSSTransition).transitionProperty).sort(),
        }
        for (let animation of animations) animation.finish()
        return { ...result, after: isShown() }
      }, action)
    }

    const ELEMENTS = [
      ['dialog', '<dialog id="el" class="CLASS">Hi</dialog>', 'el.showModal()', 'el.close()'],
      ['open dialog', '<dialog id="el" class="CLASS">Hi</dialog>', 'el.show()', 'el.close()'],
      [
        'popover',
        '<div popover id="el" class="CLASS">Hi</div>',
        'el.showPopover()',
        'el.hidePopover()',
      ],
      [
        'dialog popover',
        '<dialog popover id="el" class="CLASS">Hi</dialog>',
        'el.showPopover()',
        'el.hidePopover()',
      ],
    ] as const

    describe.each(['plain', 'springy', 'shared'])('.%s', (name) => {
      test.each(ELEMENTS)('%s enters and exits', async (_, html, show, hide) => {
        let page = await open(html.replace('CLASS', name))

        let enter = await halfway(page, show)
        expect(enter).toMatchObject({ shown: true, after: true })
        expect(enter.opacity).toBeGreaterThan(0)
        expect(enter.opacity).toBeLessThan(1)
        expect(enter.translate).toBeGreaterThan(0)

        let exit = await halfway(page, hide)
        expect(exit).toMatchObject({ shown: true, after: false })
        expect(exit.opacity).toBeGreaterThan(0)
        expect(exit.opacity).toBeLessThan(1)
        expect(exit.scale).toBeLessThan(1)
        await page.close()
      })

      test.each(ELEMENTS)('%s only fades with reduced motion', async (_, html, show, hide) => {
        let page = await open(html.replace('CLASS', name), 'reduce')

        let enter = await halfway(page, show)
        expect(enter).toMatchObject({ translate: 0, scale: 1 })
        expect(enter.opacity).toBeLessThan(1)

        let exit = await halfway(page, hide)
        expect(exit).toMatchObject({ shown: true, after: false, translate: 0, scale: 1 })
        expect(exit.opacity).toBeLessThan(1)
        await page.close()
      })
    })

    test.each(ELEMENTS)(
      '%s stays in place and leaves nothing behind',
      async (_, html, show, hide) => {
        let page = await open(`<div style="height: 200px"></div>${html.replace('CLASS', 'plain')}`)
        let state = () =>
          page.evaluate(() => {
            let el = document.querySelector<HTMLElement>('#el')!
            let { x, y, width, height } = el.getBoundingClientRect()
            return {
              center: [x + width / 2, y + height / 2].map(Math.round),
              scroll: document.documentElement.scrollHeight - innerHeight,
            }
          })
        expect((await state()).scroll).toBe(0)
        await halfway(page, show)
        let { center } = await state()
        let exit = await halfway(page, hide)
        expect(exit.center[0]).toBe(center[0])
        expect(Math.abs(exit.center[1]! - center[1]!)).toBeLessThanOrEqual(1)
        expect((await state()).scroll).toBe(0)

        // The slide of `enter` must also work after the first time.
        let again = await halfway(page, show)
        expect(again.translate).toBeGreaterThan(0)
        await page.close()
      },
    )

    test.each(ELEMENTS)('%s gets the same focus as without motion', async (_, html, show, hide) => {
      for (let content of ['<input autofocus>', '<div><button>Ok</button></div>', '<p>Text</p>']) {
        let focus = []
        for (let className of ['', 'plain']) {
          let page = await open(html.replace('CLASS', className).replace('Hi', content))
          for (let action of [show, hide, show]) {
            focus.push(
              await page.evaluate((action) => {
                new Function('el', action)(document.querySelector('#el'))
                return document.activeElement!.tagName
              }, action),
            )
            await halfway(page, '')
          }
          await page.close()
        }
        expect(focus.slice(3)).toEqual(focus.slice(0, 3))
      }
    })

    test('a bouncy exit does not come back', async () => {
      let page = await open('<dialog id="el" class="pop">Hi</dialog>')
      let shown = await page.evaluate(() => {
        let el = document.querySelector<HTMLDialogElement>('#el')!
        el.show()
        getComputedStyle(el).opacity
        for (let animation of el.getAnimations()) animation.finish()
        el.close()
        getComputedStyle(el).opacity
        let animations = el.getAnimations()
        for (let animation of animations) animation.pause()
        let result = ''
        for (let progress = 0.02; progress < 1; progress += 0.02) {
          for (let animation of animations) {
            animation.currentTime =
              Number(animation.effect!.getComputedTiming().duration) * progress
          }
          let { display, visibility } = getComputedStyle(el)
          result += display !== 'none' && visibility === 'visible' ? '1' : '0'
        }
        return result
      })
      expect(shown).toMatch(/^1+0*$/)
      await page.close()
    })

    test('without a fade, reduced motion closes at once', async () => {
      let page = await open('<dialog id="el" class="pop">Hi</dialog>', 'reduce')
      await halfway(page, 'el.show()')
      expect((await halfway(page, 'el.close()')).shown).toBe(false)
      await page.close()
    })

    test('keeps the display and easing of the component', async () => {
      let page = await open('<dialog id="el" class="flex-dialog linear">Hi</dialog>')
      await halfway(page, 'el.show()')
      expect(await halfway(page, 'el.close()')).toMatchObject({ shown: true, after: false })
      await page.evaluate(() => document.querySelector<HTMLDialogElement>('#el')!.show())
      let result = await page.evaluate(() => {
        let el = document.querySelector<HTMLDialogElement>('#el')!
        for (let animation of el.getAnimations()) animation.finish()
        el.close()
        let { display } = getComputedStyle(el)
        let fade = el
          .getAnimations()
          .find((animation) => (animation as CSSTransition).transitionProperty === 'opacity')!
        return { display, easing: fade.effect!.getTiming().easing }
      })
      expect(result).toEqual({ display: 'flex', easing: 'linear' })
      await page.close()
    })

    test('without an exit, closing is immediate', async () => {
      let page = await open('<dialog id="el" class="enter-only">Hi</dialog>')
      expect((await halfway(page, 'el.showModal()')).opacity).toBeLessThan(1)
      expect((await halfway(page, 'el.close()')).shown).toBe(false)
      await page.close()
    })

    test('a spring moves the element, and is off with reduced motion', async () => {
      let press = `el.classList.add('pressed')`

      let page = await open('<button id="el" class="button">Hi</button>')
      let moving = await halfway(page, press)
      expect(moving.animated).toEqual(['scale'])
      expect(moving.scale).toBeGreaterThan(0.5)
      expect(moving.scale).toBeLessThan(1)
      await page.close()

      page = await open('<button id="el" class="button">Hi</button>', 'reduce')
      let reduced = await halfway(page, press)
      expect(reduced.animated).toEqual(['opacity'])
      expect(reduced.scale).toBe(0.5)
      await page.close()
    })

    test('a backdrop can fade in and out', async () => {
      let page = await open('<dialog id="el" class="backdrop">Hi</dialog>')
      let opacity = (action: string) =>
        page.evaluate((action) => {
          let el = document.querySelector<HTMLElement>('#el')!
          new Function('el', action)(el)
          getComputedStyle(el, '::backdrop').opacity
          let animations = document.getAnimations()
          for (let animation of animations) {
            animation.pause()
            animation.currentTime = 50
          }
          let result = Number(getComputedStyle(el, '::backdrop').opacity)
          for (let animation of animations) animation.finish()
          return result
        }, action)

      for (let action of keepsBackdrop ? ['el.showModal()', 'el.close()'] : ['el.showModal()']) {
        let value = await opacity(action)
        expect(value).toBeGreaterThan(0)
        expect(value).toBeLessThan(1)
      }
      await page.close()
    })

    /** Property, its values (start, first target, second target), and what to measure. */
    const CARRIED = [
      ['translate', '0px', '300px', '0px', 'x'],
      ['translate', '0px', '200px', '400px', 'x'],
      ['translate', 'none', '0px 200px', '0px -100px', 'y'],
      ['translate', '0%', '100%', '-50%', 'x'],
      ['translate', '0px', 'calc(100% - 10px)', '0px', 'x'],
      ['transform', 'none', 'translateX(300px)', 'none', 'x'],
      ['scale', 'none', '3', '1', 'scale'],
      ['rotate', 'none', '90deg', '0deg', 'rotate'],
      ['border-top-left-radius', '0px', '40px', '10px', 'borderTopLeftRadius'],
      ['clip-path', 'inset(0px)', 'inset(40px)', 'inset(10px)', 'clipPath'],
      ['--size', '0px', '100px', '20px', '--size'],
    ] as const

    test.each(CARRIED)('carries the speed of %s: %s → %s → %s', async (property, a, b, c, read) => {
      runtime ??= await buildRuntime()
      let page = await open(`<style>
    @property --size { syntax: '<length>'; inherits: false; initial-value: 0px }
    #el { position: absolute; left: 200px; top: 200px; width: 100px; height: 100px;
      ${property}: ${a}; transition: ${property} var(--transition-duration-snappy) var(--ease-snappy);
      --motion-interrupt: carry; --motion-spring: 300 0.3; }
  </style><div id="el"></div>`)
      await page.addScriptTag({ content: runtime, type: 'module' })

      let result = await page.evaluate(
        async ({ property, b, c, read }) => {
          let el = document.querySelector<HTMLElement>('#el')!
          let frame = () => new Promise(requestAnimationFrame)
          let measure = () => {
            if (read === 'x' || read === 'y') return el.getBoundingClientRect()[read] - 200
            let style = getComputedStyle(el)
            let value = read.startsWith('--')
              ? style.getPropertyValue(read)
              : String(style[read as 'scale'])
            let number = value.match(/-?[\d.]+/)?.[0]
            return number === undefined ? (read === 'scale' ? 1 : 0) : Number(number)
          }
          let wait = async (ms: number) => {
            let end = performance.now() + ms
            while (performance.now() < end) await frame()
          }

          await wait(50)
          let values = [measure()]
          el.style.setProperty(property, b)
          let first = el.getAnimations()[0]!
          await first.ready
          let firstStart = Number(first.startTime)
          await wait(90)

          el.style.setProperty(property, c)
          let second = el.getAnimations()[0]!
          await frame()
          await frame()
          await frame()
          let interrupted = Number(second.startTime) - firstStart

          // Play the new transition by hand, so slow frames don't matter.
          second.pause()
          let positions = []
          for (let time = 0; time <= 300; time += 10) {
            second.currentTime = time
            positions.push(measure())
          }
          second.finish()
          values.push(measure())
          return { values, positions, interrupted }
        },
        { property, b, c, read },
      )
      await page.close()

      // The value of the first target, which was never reached.
      let target =
        {
          x:
            { '300px': 300, '200px': 200, '100%': 100, 'calc(100% - 10px)': 90 }[b as string] ??
            300,
          y: 200,
        }[read as string] ?? parseFloat(b.replace(/^\D+/, ''))

      // Step through a real spring that gets another target.
      let [x, v] = [result.values[0]!, 0]
      let frequency = (2 * Math.PI) / 0.3
      let step = (to: number) => {
        v += (frequency ** 2 * (to - x) - 2 * 0.7 * frequency * v) * 1e-5
        x += v * 1e-5
      }
      for (let i = 0; i < result.interrupted * 100; i++) step(target)
      let speed = v
      let expected = result.positions.map((_, time) => {
        if (time > 0) for (let i = 0; i < 1000; i++) step(result.values[1]!)
        return x
      })

      expect(result.interrupted).toBeGreaterThan(50)
      let range = Math.abs(target - result.values[0]!)
      expect(Math.abs(speed)).toBeGreaterThan(range)
      let errors = result.positions.map((value, i) => Math.abs(value - expected[i]!) / range)
      expect(Math.max(...errors)).toBeLessThan(0.02)
    })

    test('interrupts 300 elements without a freeze', async () => {
      runtime ??= await buildRuntime()
      let page = await open(`<style>
    .many { position: absolute; width: 10px; height: 10px; --motion-interrupt: carry; --motion-spring: 300 0.3;
      transition: translate, scale, rotate; transition-duration: var(--transition-duration-snappy); transition-timing-function: var(--ease-snappy); }
    .on .many { translate: 100px; scale: 2; rotate: 90deg; }
  </style><div id="el">${'<div class="many"></div>'.repeat(300)}</div>`)
      await page.addScriptTag({ content: runtime, type: 'module' })
      let result = await page.evaluate(async () => {
        let el = document.querySelector<HTMLElement>('#el')!
        let frame = () => new Promise<number>(requestAnimationFrame)
        let change = async () => {
          el.classList.toggle('on')
          let slowest = 0
          let last = await frame()
          for (let i = 0; i < 8; i++) {
            let now = await frame()
            slowest = Math.max(slowest, now - last)
            last = now
          }
          return slowest
        }
        await frame()
        await change()
        let easing = document.getAnimations()[0]!.effect!.getTiming().easing
        let slowest = [await change(), await change(), await change()].sort((a, b) => a - b)
        return {
          slowest,
          carried: easing !== document.getAnimations()[0]!.effect!.getTiming().easing,
        }
      })
      expect(result.carried).toBe(true)
      // Generous, as other tests run at the same time. It took over a second once.
      expect(result.slowest[1]).toBeLessThan(150)
      await page.close()
    })

    test('starts from zero speed again when the previous transition is long gone', async () => {
      runtime ??= await buildRuntime()
      let page =
        await open(`<style>#el { opacity: 0; transition: opacity var(--transition-duration-snappy) var(--ease-snappy);
    --motion-interrupt: carry; --motion-spring: 300 0.3; }</style><div id="el"></div>`)
      await page.addScriptTag({ content: runtime, type: 'module' })
      let easing = await page.evaluate(async () => {
        let el = document.querySelector<HTMLElement>('#el')!
        let wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
        await wait(50)
        let before = getComputedStyle(el).transitionTimingFunction
        el.style.opacity = '1'
        await wait(100)
        el.style.display = 'none'
        await wait(250)
        el.style.opacity = '0'
        el.style.display = 'block'
        el.getBoundingClientRect()
        el.style.opacity = '1'
        await wait(60)
        return [before, el.getAnimations()[0]!.effect!.getTiming().easing]
      })
      expect(easing[1]).toBe(easing[0])
      await page.close()
    })
  })
}
