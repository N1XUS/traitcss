# Traits

- Reference for `@trait`, `@adopt`, `@slot`, `@state` and `@connect`. Motion: [motion.md](./motion.md).

## `@trait`, `@adopt`

- Trait body: declarations, `@apply`, `@variant`, nested selectors, media queries.
- `@adopt a, b;` adopts several traits.
- `@adopt` inside `@media`, `&:hover`, `@variant dark`: trait applies under that condition.

### Traits in traits

```css
@trait surface {
  @apply rounded-xl bg-white;
}

@trait panel {
  @adopt surface;
  @apply p-6 shadow-xl;
}

.dialog {
  @adopt panel;
}
```

- `.dialog` has both traits. `surface` is still one shared rule, for everyone who has it.
- The adopting trait wins: `panel` can change what `surface` sets.
- `.dialog` also joins every `@connect surface`.
- Slots and states of the inner trait are bound right there, `&` is the component: `@adopt selectable { selected: &.is-active; }`.
- Works in `@slot`, `@media` and `&:hover` too, not in `@state`.

## `@slot`

```css
@trait sectioned {
  @slot heading {
    @apply flex items-center px-5 py-4;
  }
  @slot actions {
    @apply flex justify-end gap-2;
  }
}

.card {
  @adopt sectioned {
    heading: .card__header;
    actions: none;
  }
}
```

- Every slot and state needs a binding. `none` = component doesn't have it.
- `.card__header` is used as written. `& > .title` or `> .title` is scoped to the component.
- `h2` or `[open]` alone is an error: would match the whole page.

## `@state`

```css
@trait selectable {
  @state selected {
    @apply bg-neutral-900 text-white;
  }
  @state disabled {
    @apply opacity-50;
  }
}

.toggle {
  @adopt selectable {
    selected: &[aria-pressed='true'];
    disabled: '&:disabled';
  }
}
```

- Needs `&`: `&.is-active`, `&.toggle--on`, `.theme-dark &`. `.is-active` alone is an error: would style every `.is-active` on the page.
- Quote a selector with a pseudo-class. PostCSS and Prettier can't parse `disabled: &:disabled;`.
- Optional with Vite, and in files loaded with `@import`, but Prettier still fails on it.
- Alternative for PostCSS: set `parser` to the default export of `traitcss/parser`.

## `@connect`

```css
@trait groupable {
}

.button {
  @adopt groupable;
}

.button-group {
  @connect groupable {
    @apply rounded-none first:rounded-s-lg last:rounded-e-lg;
  }
}
```

- Styles direct children that adopt the trait. New adopters join without a change to the group.
- `first:` and `last:` count all children, participating or not.

### `marked`: connect through HTML

```css
/* button-group.css */
.button-group {
  @connect groupable marked {
    @apply rounded-none first:rounded-s-lg last:rounded-e-lg;
  }
}
```

```html
<div class="button-group">
  <button class="button" data-trait="groupable">Save</button>
</div>
```

- For CSS that is split by component: the group's file doesn't have to know any button, and the other way round. Works across CSS modules.
- Generates `.button-group > :where([data-trait~='groupable'])`. Several traits: `data-trait="groupable selectable"`.
- `data-trait` only counts for `@connect … marked`. It doesn't replace `@adopt`, and an `@adopt` without the mark is not connected here.
- The trait still needs a definition, e.g. through `@reference`. A typo in CSS is an error, a typo in HTML isn't noticed.

## Precedence

- `theme, base, traits, components, connections, states, utilities`. Last wins.
- Order is generated. Your own `@layer` order is kept, missing layers are added around `components`.
- Rules with `@adopt` or `@connect` move to `@layer components`, unless already in a layer.
- **Other rules stay where you wrote them.** Unlayered CSS beats every layer, whatever the specificity:
  - `button { border-radius: 0; }` loses to `.button`, until `.button` gets an `@adopt`, even of an empty trait. Then `button` wins. Put element styles in `@layer base`.
  - Modifiers like `.button--pill` beat connections and states. Put them in `@layer components`.
- Build warning for the first one: element selectors like `button` or `*`, in the same file, its imports or its `@reference`. Not for other selectors, a separate `<link>` or `<style>`.
- Two traits set the same property on the same element: the one defined last wins, plus a build warning.
- Includes `@apply`: `rounded-xl` against `rounded-none`. Needs Tailwind in the file, its imports or its `@reference`.
- Not detected: a shorthand against a longhand (`p-4` and `px-2`), utilities of a JavaScript plugin.

## Files

- Imports that lead to trait syntax are inlined. All others are left to Tailwind.
- Separately built files (Vue `<style>`, CSS modules): `@reference './app.css';` first, then `@adopt`.
- A new adopter in such a file joins connections from the referenced file.
- CSS modules rename classes per file, so connections don't cross from one module to another. Use [`marked`](#marked-connect-through-html).
