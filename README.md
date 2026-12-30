# traitcss

Traits, slots, states, connections and spring motion for component CSS. Runs in front of stock Tailwind CSS v4.

- Share styles between components without repeating them, and without wrapper classes in HTML.
- Springs, enter and exit, drag and layout animations, written in CSS.
- Not a fork. A Vite and PostCSS plugin, also works without Tailwind.
- CSS only, except for `interrupt: carry`, `drag` and `layout`. Those need a runtime of 3.5–5 kB gzip.

```css
@trait surface {
  @apply rounded-xl border border-neutral-200 bg-white;
}

.card {
  @adopt surface;
}

.modal {
  @adopt surface;
  @apply fixed;
}
```

- Output: `:where(.card, .modal) { … }` once, in `@layer traits`.

## Install

```sh
npm install -D traitcss
```

- Vite, any plugin order:

```js
// vite.config.js
import tailwindcss from '@tailwindcss/vite'
import traitcss from 'traitcss/vite'

export default { plugins: [traitcss(), tailwindcss()] }
```

- PostCSS, before Tailwind:

```js
// postcss.config.js
import tailwindcss from '@tailwindcss/postcss'
import traitcss from 'traitcss'

export default { plugins: [traitcss(), tailwindcss()] }
```

- Only for `interrupt`, `drag` and `layout`, once per page:

```js
import 'traitcss/motion'
```

## What it adds

| Syntax             | What it does                                                     | Docs                                                    |
| ------------------ | ---------------------------------------------------------------- | ------------------------------------------------------- |
| `@trait`, `@adopt` | Styles that several components share                             | [Traits](./docs/traits.md#trait-adopt)                  |
| `@slot`            | Styles for parts of a component, each one names its own elements | [Slots](./docs/traits.md#slot)                          |
| `@state`           | Styles for a state, each component says when it applies          | [States](./docs/traits.md#state)                        |
| `@connect`         | Styles for children that adopt a trait                           | [Connections](./docs/traits.md#connect)                 |
| `@spring`          | A named spring as `ease-*` and `duration-*` utilities            | [Springs](./docs/motion.md#spring)                      |
| `enter`, `exit`    | Animates dialogs and popovers in and out                         | [Enter and exit](./docs/motion.md#motion-1)             |
| `interrupt: carry` | An interrupted spring keeps its speed                            | [Interrupted springs](./docs/motion.md#interrupt-carry) |
| `drag`, `snap`     | Follows the finger, then springs to a snap point                 | [Drag and snap](./docs/motion.md#drag-snap)             |
| `layout`           | Glides to a new place when the layout changes                    | [Layout](./docs/motion.md#layout)                       |

```css
@spring snappy {
  duration: 300ms;
  bounce: 0.2;
}

.sheet {
  @apply ease-snappy duration-snappy;
  @motion {
    drag: y;
    snap: 0 100%;
    enter: translate-y-full;
    exit: translate-y-full;
  }
}
```

- With reduced motion, only fades are left.
- [Which rule wins, and how files work together](./docs/traits.md#precedence)
- [Frame rates on a real iPhone](./docs/performance.md)
- [How the animation engine works](./docs/animation-design.md)

## Browsers

- Tailwind CSS v4 needs Safari 16.4, Chrome 111, Firefox 128.
- Springs need Safari 17.2, Chrome 113. Older ones use `ease`.
- `enter` needs Safari 17.5, Chrome 117, Firefox 129. Older ones show the element at once.

## Development

- `npm test`, `npm run typecheck`, `npm run build`
- Tests need Google Chrome, or `CHROME_PATH` set to another Chromium. Firefox tests are skipped without `npx playwright-core install firefox`.
- `npm run demo`: button group from the design proposal, on http://localhost:5178
- `npm run demo:motion`: springs, dialog and popover, on http://localhost:5179
- `npm run demo:stress`: heavy animations and morphs with frame rates, on http://localhost:5181. For a phone in the same network: `npm run demo:stress -- --host`

## License

[MIT](./LICENSE)
