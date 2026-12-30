# Performance

- iPhone 16 Pro Max, Safari 27.2, Low Power Mode off, 60 Hz. Each test runs for a few seconds, everything changes every 200 ms.
- Measured with the pages in [`examples/stress`](../examples/stress). Late: a frame that took over 1.5 times as long as usual.

| Test                                     | fps   | Late frames | Slowest frame |
| ---------------------------------------- | ----- | ----------- | ------------- |
| 200 springs, interrupted                 | 60    | 0 of 181    | 25 ms         |
| 300 springs, interrupted                 | 59    | 5 of 176    | 29 ms         |
| 300 springs, plain CSS for comparison    | 60    | 4 of 181    | 30 ms         |
| Card grows into a sheet                  | 60    | 1 of 180    | 41 ms         |
| 12 corner morphs                         | 60    | 0 of 181    | 20 ms         |
| 12 `clip-path` morphs                    | 60    | 0 of 180    | 22 ms         |
| Blurred glass over 60 springs            | 60    | 3 of 181    | 28 ms         |
| `layout`: 200 small elements shuffled    | 60    | 6 of 181    | 38 ms         |
| `layout`: 40 cards with shadows shuffled | 60    | 0 of 181    | 21 ms         |
| `layout`: 6 growing cards with text      | 60    | 3 of 181    | 33 ms         |
| `drag`: card, sheets with text or cards  | 60    | see below   | 39 ms         |
| `drag`: blurred glass over 60 springs    | 57–60 | see below   | 43 ms         |

- `drag`: cards and sheets have no late frame when a drag starts, on release or on landing. Touching something that moves costs one frame of 39 ms. That is iOS: a plain CSS animation has the same without this runtime.
- Low Power Mode limits every page, to 24 fps on this phone.
- Not measured on real devices: Android, older iPhones, Safari on the Mac.

## Size

| Import                       | gzip   |
| ---------------------------- | ------ |
| None, CSS only               | 0 kB   |
| `import 'traitcss/motion'`   | 3.5 kB |
| The same, with `layout` used | 5.0 kB |

## Run it yourself

```sh
npm run demo:stress -- --host
```

- Open port 5181 of this computer on a phone in the same network. `/drag.html` measures dragging.
