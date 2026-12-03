# Engineering backlog

Owner: the one session that writes app code and deploys. Other sessions send findings to it.
Process: work lands on `dev` (dev site + dev Supabase) first. Nothing goes to `main`, the live
site or the live Supabase project without the PM's explicit go-ahead.

Sources: QA doc "HomeBaked: Order & Email Fixes" (items 1–13), `docs/batch-1-handoff.md`
and `docs/ux-review.md` on `claude/brave-cray-le1wx2` (product review).

## Done on dev

| What | Where |
|---|---|
| QA 1, 5, 6, 7, 11, 12: emails built server-side, JWT + caller checks, opt-outs, escaping, CORS, `$` totals, error reporting | `ab2c342`, edge function v3 on dev |
| QA 3: frontend reads only public `profiles` columns; own profile via `get_my_profile()` | `7391615` (DB side by Security on dev) |
| QA 4 (DB side, by Security on dev): prices and totals set by triggers, status moves restricted | dev database only, not yet in a migration file here |
| QA 8 / Batch 1 B3: $8.50 per baker, shown per baker, split-order note | `8d0e046` |
| Batch 1 E1 (part): totals as `$12.00` | `ab2c342` |
| CI (lint, test, build on PRs and on pushes to `main`/`dev`) + pre-prod reviewer | `7391615` |

## To do, in order

1. **QA 2: sender domain and the live function.** Verify `homebaked.com.au` in Resend; deploy the
   repo's function to live (replacing v7, which sends every email to one address). Waits on the PM
   confirming the dev email test. Live deploy needs the PM's go-ahead.
2. **QA 3 follow-up:** commit Security's dev migration (column grants, `get_my_profile`) as a file in
   `supabase/migrations/` so live gets exactly what dev has.
3. **QA 4, 9, 10: checkout and status.**
   - 9: `place_order` RPC so a multi-baker checkout writes everything or nothing; idempotency key.
   - 10: check the status update's error before messaging/emailing; same for dispute buttons.
   - 4: remove client-sent `total`/`unit_price` (the triggers ignore them now); commit the trigger migration.
   - App offers `completed → cancelled` (`nextStatuses`) but the dev trigger rejects it. Align them.
4. **QA 13:** drop unused `notify_*` columns on `profiles`.
5. **Batch 1 E1 (rest):** buyer's order-placed email becomes "🧾 Order received" / "We've sent your order
   to {seller}"; seller-confirm email stays "✅ Order confirmed". Now lives in
   `supabase/functions/send-notification/templates.ts`.
6. **Batch 1 B1:** after sign-in return to where the user was (ref + `sessionStorage` for Google),
   only on user-initiated `SIGNED_IN`; default Browse. Turns the App known-bug test
   "token refresh yanks the user to the Sell tab" into a normal test.
7. **Batch 1 X1 (last):** hoist screens out of `App()` via one `AppContext`, then move them to
   `src/screens/` as a pure rename commit. Turns the "cart forgets Delivery" known-bug test into a
   normal test. Bump the version to v0.3.1.

## Findings for others (not scheduled)

- **Self-verification:** the "✓ badge" reminder has a button that sets `profiles.verified = true`
  on the user's own row, and the column grants allow it. Any seller can verify themselves.
  Needs a product decision; the DB should revoke UPDATE on `verified` for `authenticated`.
- **UX S1 vs column grants:** S1 wants sellers to see buyer contact details. Buyers' phone and
  address are now private, so this needs a deliberate server-side path (e.g. an RPC that returns
  the buyer's contact only to the seller of an order they share).
- **Batch 1 process rules** (one branch per fix off `main`, "no automated tests", keep the 8 lint
  errors) predate the dev branch, CI and test suite. Fixes follow the dev → `main` flow instead.
