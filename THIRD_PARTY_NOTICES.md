# Third-Party Notices (`public/design-system/ds.js`)

OpenBoard bundles an offline, zero-external-dependency motion kernel inside `public/design-system/ds.js`, built from the pinned MIT packages listed below.

## Pinned Packages

| Package | Version | License | Purpose |
| --- | --- | --- | --- |
| `motion` / `motion-dom` | `15.0.3` | MIT | Analytical velocity-preserving `spring` generator, `stagger`, and `motion/mini` `animate` |
| `number-flow` | `0.6.2` | MIT | `<number-flow>` continuous spinning digit Web Component and `continuous` plugin |

> Note: `<number-flow>` registers four CSS custom properties (`--_number-flow-*`) via `CSS.registerProperty` once per document. Avoid loading a second independent copy of `number-flow` on the same page; reuse `ds.numberFlow` / `ds.motionKernel().NumberFlow`.


---

## Motion (`motion` / `motion-dom` 15.0.3)

The MIT License (MIT)

Copyright (c) 2024 Motion B.V.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

## NumberFlow (`number-flow` 0.6.2)

MIT License

Copyright (c) 2024 Maxwell Barvian

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
