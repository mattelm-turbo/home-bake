# Food icons (Product, 18 Dec)

One consistent SVG set to replace the food emoji in the app: the item and shop picker (`EMOJIS` in `src/theme.js`) and everywhere an `emoji` / `avatar_emoji` is shown.

- 64×64 viewBox, 2.5 px #5b3a29 outline, warm flat fills. Each file is under 1 KB, so they load almost instantly and stay sharp at any size.
- Each has `role="img"` and an `aria-label`. Where the text next to it already names the item, use `alt=""`.
- `preview.png` shows them at 52, 28 and 20 px on the app's tile colours.

| Emoji (stored value) | File |
|---|---|
| 🍰 | cake-slice.svg |
| 🧁 | cupcake.svg |
| 🍪 | cookie.svg |
| 🫙 | jar.svg |
| 🍫 | chocolate.svg |
| 🥐 | croissant.svg |
| 🍓 | strawberry.svg |
| 🍋 | lemon.svg |
| 🍊 | orange.svg |
| 🎂 | birthday-cake.svg |
| 🍯 | honey.svg |
| 🥜 | nuts.svg |
| anything else (e.g. 🥧, 🧪 on dev) | baked-treat.svg |

The database keeps storing the emoji; the app maps it to a file when it renders. No migration is needed.
