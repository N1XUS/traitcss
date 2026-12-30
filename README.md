<div align="center">

# traitcss

**Share styles between components. Animate them with real springs. All in CSS.**

A plugin for Tailwind CSS v4, for Vite and PostCSS.

**[Try it on a ski map](https://n1xus.github.io/traitcss/)**

[![npm](https://img.shields.io/npm/v/traitcss)](https://www.npmjs.com/package/traitcss) [![license](https://img.shields.io/npm/l/traitcss)](./LICENSE)

|           Springs that keep their speed           |        Sheets that follow the finger        |            Layouts that glide             |
| :-----------------------------------------------: | :-----------------------------------------: | :---------------------------------------: |
| ![Interrupted springs](./docs/images/springs.gif) | ![Dragging a sheet](./docs/images/drag.gif) | ![Cards moving](./docs/images/layout.gif) |
|                `interrupt: carry;`                |           `drag: y; snap: 0 60%;`           |             `layout: snappy;`             |

</div>

```css
@spring snappy {
  duration: 300ms;
  bounce: 0.2;
}

/* Write it once. */
@trait surface {
  @apply rounded-xl border border-neutral-200 bg-white;
}

/* Any component can have it. */
.card {
  @adopt surface;
}

.sheet {
  @adopt surface;
  @apply ease-snappy duration-snappy;
  @motion {
    drag: y;
    snap: 0 100%;
    enter: translate-y-full;
    exit: translate-y-full;
  }
}
```

## Why

Two things are still hard in component CSS:

**1. Components have things in common, but no way to say so.** A button group has to know every kind of button. Each new one means another edit to the group:

```css
/* Before: the group lists everyone. */
.button-group > :is(.button, .icon-button, .toggle-button, .split-button) {
  @apply rounded-none first:rounded-s-lg last:rounded-e-lg;
}
```

```css
/* After: the group names an ability, buttons sign up for it. */
@trait groupable {
}

.button-group {
  @connect groupable {
    @apply rounded-none first:rounded-s-lg last:rounded-e-lg;
  }
}

.split-button {
  @adopt groupable;
}
```

**2. Good motion means leaving CSS.** An interrupted CSS transition loses its speed, and CSS can't follow a finger or animate a new layout. The usual way out is a JavaScript library, with the animation far from the styles it belongs to. Here it's one line in the same rule, and a trait can share it like any other style.

## What you get

- **One place per decision.** Change `surface` once, every component that adopts it follows.
- **Components stay independent.** A new one joins in its own file. Nobody else's CSS changes.
- **Clean HTML.** No wrapper elements, no extra classes.
- **Easy to override.** Traits have zero specificity and their own layer, so a component's own styles win.
- **Little JavaScript.** None for traits, springs, enter and exit. 3.5 kB for interrupted springs and drag, 5 kB with layout.
- **Smooth on a phone.** 200 interrupted springs or 40 gliding cards at 60 fps on an iPhone 16 Pro Max. [All results](./docs/performance.md), the weak spots too.
- **Reduced motion is built in.** Movement goes, fades stay.
- **Any framework.** It's CSS plus one import, so all it needs is Vite or PostCSS.

## Get started

```sh
npm install -D traitcss
```

**Vite**

```js
// vite.config.js
import tailwindcss from '@tailwindcss/vite'
import traitcss from 'traitcss/vite'

export default { plugins: [traitcss(), tailwindcss()] }
```

**PostCSS**

```js
// postcss.config.js
import tailwindcss from '@tailwindcss/postcss'
import traitcss from 'traitcss'

export default { plugins: [traitcss(), tailwindcss()] }
```

**A button with a spring**

```css
@import 'tailwindcss';

@spring snappy {
  duration: 300ms;
  bounce: 0.2;
}

.button {
  @apply transition-transform ease-snappy duration-snappy active:scale-95;
  @motion {
    interrupt: carry;
  }
}
```

```js
// Once per page, only for `interrupt`, `drag` and `layout`.
import 'traitcss/motion'
```

## Features

| Syntax                                                 | What it does                                                     |
| ------------------------------------------------------ | ---------------------------------------------------------------- |
| [`@trait`, `@adopt`](./docs/traits.md#trait-adopt)     | Styles that several components share                             |
| [`@slot`](./docs/traits.md#slot)                       | Styles for parts of a component, each one names its own elements |
| [`@state`](./docs/traits.md#state)                     | Styles for a state, each component says when it applies          |
| [`@connect`](./docs/traits.md#connect)                 | A parent styles children that adopt a trait                      |
| [`@spring`](./docs/motion.md#spring)                   | A named spring as `ease-*` and `duration-*` utilities            |
| [`enter`, `exit`](./docs/motion.md#motion-1)           | Dialogs and popovers animate in and out                          |
| [`interrupt: carry`](./docs/motion.md#interrupt-carry) | An interrupted spring keeps its speed                            |
| [`drag`, `snap`](./docs/motion.md#drag-snap)           | Follows the finger, then springs to a snap point                 |
| [`layout`](./docs/motion.md#layout)                    | Glides to a new place when the layout changes                    |

Read more: [which rule wins](./docs/traits.md#precedence), [how the animation engine works](./docs/animation-design.md).

## Alternatives

**For sharing styles**

| Instead                                      | Good for                                       | What traits add                                                                  |
| -------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------- |
| Utilities in HTML, plus a `<Card>` component | Most apps. Start here                          | Sharing between _different_ components, without a common parent component        |
| `@apply`, `@utility`                         | Reusing a few declarations                     | Parts, states and parent-child relations. Shared rules appear once in the output |
| Sass mixins                                  | Projects that use Sass already                 | The same, and it works with Tailwind utilities                                   |
| Native `@mixin`                              | The future. Today only behind a flag in Chrome | Works in current browsers                                                        |

**For motion**

| Instead                                                                                  | Size          | Good for                                                                             | Why this one                                      |
| ---------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------- |
| CSS transitions                                                                          | 0&nbsp;kB     | Hover, fades, anything that isn't interrupted                                        | Keeps speed, drags, animates layout               |
| [View transitions](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API) | 0&nbsp;kB     | Changing between pages or whole views                                                | Animates the live elements, not a picture of them |
| [Motion](https://motion.dev)                                                             | 35&nbsp;kB    | Shared element transitions, gestures and sequences in React, Vue or plain JavaScript | Smaller, and motion stays in CSS                  |
| [GSAP](https://gsap.com)                                                                 | 46&nbsp;kB    | Timelines, scroll stories, SVG, text effects                                         | Smaller, and motion stays in CSS                  |
| **traitcss**                                                                             | **5&nbsp;kB** | Springs, sheets, dialogs and lists in component CSS                                  |                                                   |

- Sizes: gzip, measured with Vite 8 in December 2026. Motion 15.0 is the `motion` component for React, without React. Its `LazyMotion` loads less at first. GSAP 3.15 is with Flip and Draggable.

**Better not use traitcss if**

- you need timelines, scroll effects, or shared element transitions between pages.
- you style everything with utilities in HTML and are happy with it.
- you need an API that never changes. This is version 0.1.

## Browsers

- Everything Tailwind CSS v4 supports: Safari 16.4, Chrome 111, Firefox 128.
- Springs need Safari 17.2 or Chrome 113, `enter` needs Safari 17.5, Chrome 117 or Firefox 129. Older ones get a normal easing, or show the element at once.
- Automated tests run in Chrome and Firefox. Safari is checked by hand, mostly on an iPhone.

## Development

- `npm test`, `npm run typecheck`, `npm run build`
- Tests need Google Chrome, or `CHROME_PATH` set to another Chromium. Firefox tests are skipped without `npx playwright-core install firefox`.
- `npm run site`: the ski map, on http://localhost:5183/traitcss/. Its mountain is made by `site/terrain/render.js`.
- `npm run demo`: button group from the design proposal, on http://localhost:5178
- `npm run demo:motion`: springs, dialog and popover, on http://localhost:5179
- `npm run demo:stress`: heavy animations and morphs with frame rates, on http://localhost:5181. For a phone in the same network: `npm run demo:stress -- --host`

## License

[MIT](./LICENSE)
