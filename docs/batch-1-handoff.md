# Batch 1 handoff: X1, B1, B3, E1

Four fixes from `docs/ux-review.md`. Each one links back to its ID in that review. No visual redesign is in scope. If you're tempted to adjust styling while you're in the file, don't; note it instead.

Line numbers refer to `src/App.jsx` at commit `478e8d6` (current `main`).

---

## Version control rules for this batch

1. **Tag a rollback point first.** Tag `main` before any of this merges:
   ```bash
   git tag -a v0.3.0 478e8d6 -m "Before batch 1 fixes"
   ```
   ```bash
   git push origin v0.3.0
   ```
2. **One branch and one PR per fix**, cut from `main`:
   `fix/e1-email-totals`, `fix/b1-auth-redirect`, `fix/b3-delivery-fee`, `fix/x1-hoist-screens`.
3. **Merge in this order: E1 → B1 → B3 → X1.** The first three are small diffs. X1 moves most of `App.jsx`, so if it lands first every other branch conflicts. Rebase X1 onto `main` after the other three merge.
4. **Commit messages start with the finding ID**, e.g. `B1: return to the right tab after sign-in`. Every PR description links the ID in `docs/ux-review.md` and pastes the acceptance checklist below with each box ticked.
5. **No unrelated changes in these PRs.** That includes reformatting, restyling and tidy-ups. Reviewers should be able to read each diff as exactly one fix.
6. **Quality bar.** There are no automated tests. Before each PR:
   - `npm run build` passes (it does today).
   - `npm run lint` shows **no new errors**. The baseline on `main` is 8 errors and 5 warnings; don't fix those here.
   - Run the acceptance steps by hand on a phone-width window (375 px) and on desktop.
7. **Bump the version string** shown in Account → Overview (`HomeBaked v0.3.0`, line 937) to `v0.3.1` in the last PR (X1). Tag `v0.3.1` after it merges.

---

## E1: Email totals have no `$`, and two different emails say "Order confirmed"

**Branch:** `fix/e1-email-totals` · **Size:** XS · **Files:** `src/App.jsx`

**Problem**
- The new-order email (line 207) and the buyer's order email (line 219) print `total.toFixed(2)`. The result is `28.00`, not `$28.00`.
- The buyer's email sent when the order is *placed* (line 214) uses the subject "✅ Order confirmed — HomeBaked" and the heading "Your order is confirmed!". The email sent when the *seller* confirms (line 997) uses the same subject. The buyer is told the order is confirmed before the seller has seen it.

**Change**
- Lines 207 and 219: use the existing `money(total)` helper (line 277) in place of `total.toFixed(2)`.
- Lines 214–215: subject `🧾 Order received — HomeBaked`, heading `We've sent your order to {seller name}`.
- Line 220: body copy `{seller name} will confirm your order soon. We'll email you when they do.`
- Leave the seller-confirmation email (line 997) as "✅ Order confirmed".

**Not in scope:** HTML-escaping user text in emails and locking down the edge function. That's SEC1, a separate ticket with higher priority for engineering.

**Acceptance**
- [ ] Place an order. The buyer receives "🧾 Order received" and the total shows `$`.
- [ ] The seller's new-order email shows the total with `$`.
- [ ] The seller taps Confirm. The buyer receives "✅ Order confirmed".

---

## B1: After sign-in, the user always lands on the Sell tab

**Branch:** `fix/b1-auth-redirect` · **Size:** S · **Files:** `src/App.jsx`

**Problem** (line 132)
The `onAuthStateChange` listener is registered once with `[]` dependencies, so `authReturnTo` inside it is always `null`. Every auth event runs `setTab("sell")`. That has two effects:
- A buyer who taps "+ Add" while logged out and then signs in lands on "Start Baking & Earning", not where they were.
- Supabase also fires the listener on `TOKEN_REFRESHED` and similar events, so a signed-in user can be moved to Sell in the middle of a session.

**Change**
1. Hold the return target in a ref (`const authReturnToRef = useRef(null)`). Set it in `requireAuth` (line 238) and read it in the listener.
2. In the listener, change tabs only when `event === "SIGNED_IN"` **and** the sign-in was user-initiated. "User-initiated" means the ref is set or the auth modal is open. Ignore `INITIAL_SESSION`, `TOKEN_REFRESHED` and `USER_UPDATED`.
3. When no return target is set, go to **Browse**, not Sell.
4. Google sign-in redirects away and back, so in-memory state is lost. Before calling `signInWithOAuth` (line 236), save the return target to `sessionStorage`. Read it once on load and then clear it. Wrap storage access in `try/catch`.
5. Clear the ref and the storage key after using them.

**Not in scope:** adding the pending item to the cart after sign-in, and guest carts (B5). Returning to the right place is enough for this PR.

**Acceptance**
- [ ] Logged out → open a baker → "+ Add" → sign in with email. You land on the **Order** tab, not Sell.
- [ ] Logged out → tap "Sell" → sign in. You land on Sell.
- [ ] Sign in from the header "Sign in" button with no prior action. You land on Browse.
- [ ] Same three checks using "Continue with Google".
- [ ] Signed in, stay on the Account tab for over an hour (or force a token refresh). The tab doesn't change.

---

## B3: The cart shows one delivery fee, but each seller is charged one

**Branch:** `fix/b3-delivery-fee` · **Size:** S · **Files:** `src/App.jsx`

**Problem**
- The cart adds `$8.50` once (lines 530 and 538).
- `placeOrder` creates one order per seller and adds `8.5` to *each* (line 183).
- With items from two bakers, the buyer sees, for example, $40.50, but the orders record $49.00 in total. The confirmation screen also records the wrong total (line 539).

**Change (works whichever way product decision Q3 goes)**
1. Add one constant, `DELIVERY_FEE = 8.5`, next to the other constants (around line 21). Use it in both places, removing the literals `8.50` and `8.5`.
2. In `Cart`, count the sellers in the cart: `sellerCount = new Set(cart.map(c => c.seller.id)).size`. Then `fee = method === "delivery" ? DELIVERY_FEE * sellerCount : 0`.
3. Label the fee row: one seller shows `Delivery`; more than one shows `Delivery (2 bakers × $8.50)`. The delivery button reads `🚗 Delivery +$17.00` when there are two sellers.
4. If more than one seller is in the cart, show a one-line note above Place Order: `This will be sent as 2 separate orders, one to each baker.`

**Not in scope:** grouping the cart list by seller, or limiting the cart to one seller. Both wait for product decision Q3.

**Acceptance**
- [ ] One baker, delivery: the fee is $8.50, and the cart total equals the order total in Supabase.
- [ ] Two bakers, delivery: the fee is $17.00, and the cart total equals the **sum** of both order totals in Supabase.
- [ ] Two bakers, pickup: there is no fee, and the totals match.
- [ ] The two-order note appears only when there is more than one baker.

---

## X1: Screens remount on every App re-render and lose their state

**Branch:** `fix/x1-hoist-screens` · **Size:** M–L · **Files:** `src/App.jsx`, plus new files in commit 2

**Problem**
`CompleteProfile`, `Browse`, `SellerPage`, `Cart`, `Sell`, `Account`, `MenuItemForm`, `NavBar` and `NavIcon` are defined **inside** `App()`. Every render of `App` creates a new component type, so React unmounts and remounts the screen and throws away its `useState`. Anything that updates App state triggers this, including a toast, a window resize or phone rotation (`useBreakpoint`), and opening the sign-in modal.

Effects confirmed in the browser or traced in the code:
- Rotating the phone resets the seller-page category filter and closes the open item sheet.
- Tapping "Add to Order" while logged out closes the item sheet.
- Cart: choose Delivery, leave the address empty, tap Place Order. The toast resets the method to **Pickup**.
- Seller taps Confirm or Ready on an order. The toast sends them back to Account → **Overview**.
- Every remount of `Account` re-fetches orders, unread count and notification preferences.
- The browse search box uses a workaround (a ref with a manually attached `input` listener, line 431) because a normal controlled input lost focus.

**Change: split into two commits so the diff can be reviewed**
1. **Commit 1, `X1: hoist screens to module scope`.** Keep everything in `App.jsx`.
   - Move each component listed above out of `App()` to the top level of the file.
   - Pass what they need through **one React context** (`AppContext`), not dozens of props. The context holds: `session, profile, sellers, cart, bp, s, showToast, money, addCart, rmCart, updQty, setTab, setView, go, back, requireAuth, loadProfile, loadSellers, placeOrder, openLightbox, mobileHeader, chosenSuburb, radius`, and anything else the compiler flags.
   - **Don't call them as plain functions** (`{Browse()}`). They use hooks, so this breaks the rules of hooks.
   - Don't change behaviour, markup or styles.
2. **Commit 2, `X1: move screens into src/screens/`.** A pure file move, with imports and nothing else, so `git log --follow` and blame stay useful. Suggested layout: `src/screens/{Browse,SellerPage,Cart,Sell,Account,CompleteProfile}.jsx`, `src/components/{NavBar,MenuItemForm}.jsx`, `src/AppContext.js`.
3. **Optional commit 3, `X1: controlled browse search input`.** Replace the ref-and-listener workaround at line 431 with a normal debounced controlled input, now that it no longer remounts. Leave it out if the PR is already large.

**Acceptance** (run each on a 375 px window and on desktop)
- [ ] Seller page: select "Biscuits", then resize or rotate the window. The filter stays on Biscuits.
- [ ] Open an item sheet, then resize the window. The sheet stays open.
- [ ] Logged out: tap "+ Add to Order" in the sheet. The sign-in modal opens and the sheet is still there behind it.
- [ ] Cart: pick Delivery, leave the address empty, tap Place Order. The toast appears and **Delivery stays selected**.
- [ ] Seller: Account → Selling → tap Confirm. You **stay on the Selling tab**.
- [ ] Typing in the browse address search never loses focus.
- [ ] In React DevTools Profiler, a toast doesn't mount the current screen again.
- [ ] Commit 2 shows up as renames (`git show --stat -M`), not as deletes and adds.

---

## Out of batch 1 (tracked in `docs/ux-review.md`)

The other batch-1 items are tracked separately:
- **S1** – show the delivery address and buyer contact to the seller.
- **S3** – "Go Live!" error handling.
- **SEC1** – email edge function and HTML escaping.

**SEC1 should be scheduled right after this batch.** It is a security fix, not UX.
