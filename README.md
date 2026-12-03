# home-bake

[Edit in StackBlitz next generation editor ⚡️](https://stackblitz.com/~/github.com/mattelm-turbo/home-bake)

## Tests

```bash
npm test          # run once
npm run test:watch
```

Tests live in `tests/` and use [Vitest](https://vitest.dev). They cover the order flow
(`src/lib/orders.js`), email helpers (`src/lib/email.js`) and the `send-notification`
edge function handler. Supabase is replaced by the small fake in `tests/fakeSupabase.js`,
so tests never touch a real database or send real email.

**Known bugs are written as `it.fails(...)`** tests named `KNOWN BUG (item N): …`, where N is the item number in the backlog doc "HomeBaked: Order & Email Fixes". They pass while
the bug exists. When you fix one, that test will start failing: change `it.fails` to `it`.
