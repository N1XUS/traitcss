# Motion

- Reference for `@spring` and `@motion`. Measured frame rates: [performance.md](./performance.md). Why it works this way: [animation-design.md](./animation-design.md).
- `interrupt`, `drag` and `layout` need `import 'traitcss/motion'` once per page. Everything else is CSS only.

## `@spring`

```css
@spring snappy {
  duration: 300ms;
  bounce: 0.2;
}

.button {
  @apply transition-transform ease-snappy duration-snappy active:scale-95;
}
```

- Creates `ease-snappy` and `duration-snappy`, for `@apply` and HTML. Use both together.
- `duration`: how long it seems to take. `bounce`: from 0 (default) up to, not including, 1.
- `duration-snappy` is longer than `duration`: includes the time to settle.
- Needs Tailwind. Browsers without `linear()` use `ease`.

## `@motion`

```css
.dialog {
  @apply ease-snappy duration-snappy;
  @motion {
    enter: opacity-0 translate-y-2;
    exit: opacity-0 scale-95;
  }
}
```

- `enter`: styles to start from, whenever the element appears.
- `exit`: styles to end with. Only for `<dialog>` and `popover`.
- Values are Tailwind utilities. Quote them if they contain a variant: `enter: 'dark:opacity-0';`.
- Sets `transition-property` to colors, opacity, shadow, filters, `transform`, `translate`, `scale`, `rotate`. Replaces `transition-*` in the same rule. Duration and easing are kept.
- In Firefox and Safari a closed dialog or popover stays rendered, but hidden, as they can't delay `display: none`:
  - Not focusable, not clickable, adds no scroll. Focus on opening is the same as without `@motion`.
  - Put text of a dialog into an element. Safari's screen reader can still find bare text when it's closed.
  - While closing, it's in front through `z-index` only. An ancestor with `overflow`, `transform` or its own `z-index` can cut it off or cover it.
  - The backdrop is gone at once.
  - Opening also plays back what only `exit` changes. If both change the same property, it starts from the value of `exit`.
  - Safari: opened within moments after it was added to the page, it only fades.
- Backdrop: `enter` works inside `&::backdrop`, `exit` doesn't. Instead:

```css
.dialog {
  &::backdrop {
    @motion {
      enter: opacity-0;
    }
  }
  &:not([open])::backdrop {
    @apply opacity-0;
  }
}
```

## `interrupt: carry`

```css
.button {
  @apply transition-transform ease-snappy duration-snappy active:scale-95;
  @motion {
    interrupt: carry;
  }
}
```

```js
import 'traitcss/motion'
```

- Without it, CSS restarts an interrupted transition from zero speed, visible as a hitch. With it, the movement goes on at the same speed.
- Needs the import once per page, 3.5 kB gzip together with `drag`, 5.0 kB if `layout` is imported. Without JavaScript: normal CSS transition. Vite warns if the import is missing in a build.
- Needs a named spring on the element: `ease-snappy`.
- JavaScript runs once per interruption, not per frame.
- Works for `translate`, `scale`, `rotate`, `transform`, `opacity`, colors, lengths, `clip-path` with the same shape function.
- Falls back to plain CSS: inside shadow DOM, with `transition-delay`, when units or shape functions differ.
- Speed is kept along the new direction only. A turn by 90° starts from zero.

## `drag`, `snap`

```css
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

```js
import { snapTo } from 'traitcss/motion'

sheet.addEventListener('motion-snap', ({ detail }) => {
  if (detail.index === 1) sheet.close()
})
button.onclick = () => snapTo(sheet, 1)
```

- `drag`: `x` or `y`. Follows mouse, finger or pen.
- `snap`: where it can stop, any length or percentage of its own size. Past the first and last one it gets harder to pull.
- A sheet at the edge of the screen shows a gap there when it's pulled too far, or when its spring bounces. Fill it: `&::after { @apply absolute inset-x-0 top-full h-full bg-inherit content-['']; }`. A `<dialog>` needs `overflow-visible` for that.
- On release: a flick goes to the next point, otherwise the nearest one. A spring takes over at the speed of the pointer: the one from `ease-<name>`, or 400 ms without bounce.
- `motion-snap`: event once it has landed, `detail.index` counts from 0. Bubbles.
- `snapTo(element, index)`: same without dragging. Always offer a button as well, not everybody can drag.
- A dialog or popover opens in its own place again after it was swiped away.
- JavaScript runs per frame only while dragging.
- Position is an inline `translate`, so classes with `translate-*` don't move it until it's back at the component's own position. Use `snapTo`.
- Touch:
  - Content with `overflow: auto` scrolls instead of dragging, even if there is nothing to scroll. Leave a handle or header outside of it.
  - The element itself doesn't scroll in the direction of `drag`. Put long content into a child.
- Never starts in form fields and `draggable="true"`. Mouse can't select text in it.
- Reduced motion: follows the pointer, but lands at once.
- Without JavaScript it doesn't move and touch scrolls as usual. Needs the same import as `interrupt`, Vite warns if it's missing.

## `layout`

```css
.card {
  @motion {
    layout: snappy;
  }
}
```

```js
import { layout } from 'traitcss/motion'

layout(() => list.append(card))
// React
layout(() => flushSync(() => setCards(sorted)))
// Vue
layout(async () => {
  cards.value = sorted
  await nextTick()
})
```

- `layout: <spring>`: glides to its new place and size with that spring, whenever a change runs inside of `layout()`. Changes outside of it are immediate.
- Finds all elements with it on the page. Returns what the function returns.
- Interrupted halfway: goes on from there at the same speed.
- Size: the element is scaled, so its content is stretched while it moves. Give the content its own `layout` to prevent that: title, text and image each, not a wrapper that changes its own size. Corners and borders stretch as well.
- New elements don't glide, use `enter`. With their own `layout` they travel with a parent that does. Removed ones are gone at once.
- Needs a box: no effect on `display: inline` and `contents`.
- Not made for elements that are rotated, or in something rotated.
- JavaScript measures twice per change, then the browser plays it with `transform`.
- Safari, 16 or more elements at once: they get an inline `transform` while they glide, because a graphics layer for each takes too long. Yours is put back afterwards. Elements with a transition for `transform` keep their layer, so many of those can start with a late frame.
- Reduced motion or no import: the change is immediate.

## Motion defaults

- Reduced motion: `enter`, `exit` and transitions with a named spring only fade. `animation` and transitions without a spring are not changed.
- Build warning when `@motion` or a named spring is used with `width`, `height`, `margin`, `top` and the like. Seen only within one CSS rule, not in HTML classes.
