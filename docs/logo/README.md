# HB logo, softened (owner request, 18 Dec)

The same HB mark with gentler colours: the dark brown letters become a warmer cocoa (about 20% less saturated, a little lighter), and the wheat is about 22% less saturated. `compare.png` shows today's logo, A (chosen) and B (too pink at small sizes, rejected).

| File | Use |
|---|---|
| logo-hb-soft@2x.webp / .png | Header mark at 32 px tall (5 KB webp instead of today's 49 KB png) |
| logo-hb-soft@3x.webp / .png | Header on 3x phones |
| logo-hb-soft-full.png | Master, 262×188, for anywhere else the HB mark appears |

Use `<picture>` with the webp first and the png as the fallback, or webp with `srcset="…@2x.webp 2x, …@3x.webp 3x"`. Give it explicit width/height (45×32 at 32 px tall) so nothing shifts.

## Landing logo, softened (owner request, 18 Dec)

The same treatment on `public/logo-full.png` (the muffin + "HomeBaked / Support local bakers" lockup on the landing page). `compare-full.png` shows today's version next to the softened one.

| File | Use |
|---|---|
| logo-full-soft.webp | Landing logo (36 KB instead of today's 144 KB png) |
| logo-full-soft.png | Fallback, same 419×373 size |

Keep the alt text "HomeBaked", and give it explicit width/height in proportion (419×373) so nothing shifts.
