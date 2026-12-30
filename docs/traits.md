# Traits

- Reference for `@trait`, `@adopt`, `@slot`, `@state` and `@connect`. Motion: [motion.md](./motion.md).

## `@trait`, `@adopt`

- Trait body: declarations, `@apply`, `@variant`, nested selectors, media queries.
- `@adopt a, b;` adopts several traits.
- `@adopt` inside `@media`, `&:hover`, `@variant dark`: trait applies under that condition.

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

## Precedence

- `theme, base, traits, components, connections, states, utilities`. Last wins.
- Order is generated. Your own `@layer` order is kept, missing layers are added around `components`.
- Rules with `@adopt` or `@connect` move to `@layer components`, unless already in a layer.
- **Other component rules stay where you wrote them.** Unlayered CSS beats every layer, connections and states included. Put modifiers like `.button--pill` in `@layer components`.
- Two traits set the same property on the same element: the one defined last wins, plus a build warning.
- Conflicts between `@apply` lists are not detected, only between declarations.

## Files

- Imports that lead to trait syntax are inlined. All others are left to Tailwind.
- Separately built files (Vue `<style>`, CSS modules): `@reference './app.css';` first, then `@adopt`.
- A new adopter in such a file joins connections from the referenced file.
- CSS modules rename classes per file, so connections don't cross from one module to another.
