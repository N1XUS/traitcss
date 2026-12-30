# Animation engine: design

**Status:** approved. All four steps built, see [motion.md](./motion.md).

## Goal

- Write motion in CSS. The build decides what stays CSS and what needs JS.
- JS computes, browser animates. JS runs per frame only while a finger or mouse drags.
- Without JS the page still works: motion falls back to plain CSS.

## Who does what

| Motion                              | Runs as      | Why                                                       |
| ----------------------------------- | ------------ | --------------------------------------------------------- |
| Hover, press, state change          | CSS          | Browser can run `transform`/`opacity` off the main thread |
| Spring curve                        | CSS          | Computed at build time into `linear()`                    |
| Enter, exit of dialog and popover   | CSS          | `@starting-style`, `allow-discrete`                       |
| Scroll-linked                       | CSS          | `animation-timeline`, plain Tailwind, nothing to add      |
| Spring interrupted halfway          | CSS + JS     | CSS restarts from zero speed, visible as a hitch          |
| Drag, swipe, snap                   | JS, then CSS | CSS has no access to pointer speed                        |
| Element moves after a layout change | CSS + JS     | CSS can't animate between two layouts                     |

- Fixed table, no runtime guessing. Same source, same result.

## Syntax

- Named spring. Becomes theme values, so normal Tailwind utilities work:

```css
@spring snappy {
  duration: 300ms;
  bounce: 0.2;
}

.button {
  @apply transition-transform ease-snappy duration-snappy active:scale-95;
}
```

- `@motion` for everything Tailwind can't express. Allowed in components and traits:

```css
@trait pressable {
  @apply transition-transform ease-snappy duration-snappy active:scale-95;
  @motion {
    interrupt: carry;
  }
}

.dialog {
  @motion {
    enter: opacity-0 translate-y-2;
    exit: opacity-0 scale-95;
  }
}

.sheet {
  @motion {
    drag: y;
    snap: 0 100%;
  }
}

.list-item {
  @motion {
    layout: snappy;
  }
}
```

- `enter`, `exit`: utilities, like `@apply`. Compile to CSS only.
- `interrupt`, `drag`, `layout`: need the runtime.

## How CSS and JS connect

- Build writes settings as custom properties, e.g. `--motion-drag: y`. Registered as non-inheriting.
- Runtime reads them from computed style when something happens.
- Result: traits, media queries, `@layer` and separately built files all just work. No selector list to keep in sync.
- Loading: one line, `import 'traitcss/motion'`. Build warns if CSS needs it.
- One set of listeners on `document`. No per-component setup, no framework binding.

### Interrupted spring

- Browser starts its normal CSS transition.
- Runtime catches `transitionrun`, works out position and speed of the previous spring.
- Replaces easing and duration of that same transition with a curve that starts at that speed.
- Browser plays it. No per-frame JS.

### Drag

- During drag: one `translate` write per frame.
- On release: pick snap point from position and speed, hand over to a spring. Own animation instead of a CSS transition, so it doesn't depend on what the component transitions.
- `drag` and `snap` always go together.

### Layout

- Explicit call around the change: `layout(() => list.append(item))`.
- Measure before, run change, measure after, animate the difference with `transform`.
- Automatic tracking left out: needs constant measuring, which costs the performance we want.

## Guard rails

- **Reduced motion:** movement off, fades stay. On by default for everything the engine generates.
- **Slow properties:** build warning when `@motion` or a named spring animates `width`, `height`, `top`, `left`, `margin`. Suggests `scale`, `translate` or `layout`.
- **No automatic `will-change`:** costs memory when used everywhere.

## Browser support

- MDN data, 2026-12-17, first supporting version:

| Feature                                        | Chrome | Firefox | Safari |
| ---------------------------------------------- | ------ | ------- | ------ |
| `linear()`                                     | 113    | 112     | 17.2   |
| `@starting-style`                              | 117    | 129     | 17.5   |
| Changing a running transition (`updateTiming`) | 75     | 63      | 13.1   |
| `animation-timeline`                           | 115    | 159     | 26     |
| `overlay`                                      | 117    | no      | no     |

- Older browsers: no `linear()` → `ease`. No `@starting-style` → appears instantly.
- `exit` needs `display` to be animated. Firefox and Safari 27 can't, so a closed dialog stays rendered there and is hidden.
- No `overlay` in Safari 18–26: popover and dialog can drop behind other content while fading out.

## Findings from step 2

- Editing a running transition is smooth in Chrome 159, Firefox 162, Safari 27.2 and iOS Safari 26.4.
- Safari shows the first frame twice unless `startTime` is set to the moment of the interruption.
- `element.getAnimations()` goes through the whole page in Chrome. 900 calls took 1.2 s, one `document.getAnimations()` is enough.
- Safari slows down with the number of `linear()` points, so curves use as few as possible.

## Findings from fixing `exit`

- Hiding with `visibility` breaks focus in Safari: it checks the styles from before opening. Its content has to be `display: none`.
- Firefox can't delay `display: none` for the content either, but has no focus problem with `visibility`. So there is one way for each.
- What hides a dialog needs its own timing function. With the spring's, it came back when a bouncy spring swung back, in Chrome too.

## Findings from step 3

- iOS Safari ignores a later change of `touch-action` where text is already painted. So the build writes it, not the runtime. `@media (scripting: none)` turns it off.
- Chrome and iOS Safari treat every `overflow: auto` as something to scroll, even if it has no overflow. They only cancel the pointer after the first movement, so the runtime checks for it on press.
- iOS Safari is late by one frame whenever a finger touches the page while something moves, 39 ms on an iPhone 16 Pro Max, also without the runtime. Nothing to fix. Measure touches against a plain page first.
- The iOS simulator draws a sheet with 40 cards again when `translate` changes between `none` and a value, 50–70 ms each. On the phone those frames are not late, so there is nothing against it.

## Findings from step 4

- Finding elements by computed style is cheap: 5000 elements take 1–3 ms in Chrome and Firefox. So `layout()` needs no scope.
- `composite: 'add'` would keep an own `transform` for free, but browsers may play it on the main thread (not measured). The own one is written into the keyframes instead.
- Inside of a parent that is scaled, no single curve keeps a child undistorted. Those get one keyframe per 16 ms, calculated once.
- Safari creates a graphics layer for each element with an animated `transform`, all in the first frame. On an iPhone 16 Pro Max that frame took 44 ms for 40 cards with shadows and 56 ms for 200 small tiles. Curves and own JavaScript hardly matter.
- Animating a registered property that `transform` uses creates no layer: 16–18 ms for the cards, 23 ms for the tiles, and 17 ms per frame after that. So Safari does this from 16 elements on. Below that, layers are fast enough and don't depend on the main thread. Chrome and Firefox gain nothing from it.
- The iOS simulator gets this wrong: it draws slowly, so cards without layers look slower there. Only a real phone counts.
- Safari ignores animated properties in the `var()` of a keyframe. So `transform` has to be set inline, and not where that would start a transition.

## Approaches considered

| Approach                                          | Plus                                             | Minus                                             |
| ------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------- |
| **A. Build decides, small runtime (recommended)** | JS only where CSS can't; settings live in traits | Two parts to build and test                       |
| B. CSS only                                       | No JS at all                                     | No drag, no smooth interruption, no layout moves  |
| C. JS library driven by HTML attributes           | Most control, familiar                           | Motion leaves CSS, can't be shared through traits |

- Native view transitions instead of `layout()`: rejected as default. They animate snapshots, so content isn't live during the move.

## Order of work

1. **CSS part:** `@spring`, `enter`, `exit`, reduced motion, warnings. Useful alone, ships no JS.
2. **Interrupted spring.** Biggest risk, so throwaway test first in Chrome, Firefox and Safari. If editing a running transition isn't smooth, runtime starts its own animation instead.
3. **Drag and snap.**
4. **Layout.**

- Each step usable without the next.

## Done when

- Runtime at most 3 kB gzip with all features. **Missed:** 5.0 kB. 3.5 kB for those who don't import `layout`.
- Interrupted spring: speed just before and after differs by less than 5%.
- Main thread blocked for 200 ms: a running `transform` spring keeps moving in Chrome. Firefox and Safari measured and documented.
- Same tests pass in Chrome, Firefox and WebKit.
- With JS disabled, every demo stays usable.

## Not included

- Timelines, sequences, stagger.
- SVG morphing, smooth scrolling.
- Exit animation for elements a framework removes from the page. Only `dialog` and popover.
- Physics other than springs.
