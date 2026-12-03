# HomeBaked: product & UX review

> **Work queue moved (3 Dec 2026).** This review is reference only. The single work queue is the backlog doc **"HomeBaked: Order & Email Fixes"**, and the Developer makes every change on `dev`. Mapping: B3 → backlog item 8 · E1 → items 11 (done on dev) and 14 · B1 → item 15 · X1 → item 16 · SEC1 → items 1, 5–7. The "Suggested order of work" section below is superseded by that backlog.

**Date:** 2 Dec 2026 · **Scope:** the two core journeys, mobile layout, accessibility, and how consistent the design is.
**Method:** I read all of `src/App.jsx` and the email edge function. I ran the app at 375 px and 1280 px against mocked Supabase data, ran axe-core on five buyer screens, and did keyboard and tap-target checks. I could not run the logged-in seller screens live, so those findings come from reading the code. Line numbers refer to `src/App.jsx` at `478e8d6`.

> **How to use this doc.** Every finding has an ID. A UI change should name the ID it fixes. If a change doesn't fix a finding here, it waits. That keeps us out of another round of open-ended "ui tweaks" commits. The "Not doing" list at the end matters as much as the findings.

---

## Top 10, in priority order

| # | ID | Problem | Why it matters |
|---|----|---------|----------------|
| 1 | **X1** | Screens are defined *inside* `App()`, so every toast, resize or modal remounts them and wipes their state | Bugs in both flows come from this (B5, B6, S6, M2). It's the root cause behind the "search bar fix" and "scroll to top" commits |
| 2 | **B1** | After sign-in, the user always lands on **Sell**, whatever they were doing | A buyer who taps "Add" and signs in ends up on "Start Baking & Earning" |
| 3 | **B2** | The order confirmation screen shows only "🎉 Order Placed" | No items, seller, pickup place or time, order number or next step |
| 4 | **S1** | The seller's order card never shows the **delivery address** or a way to contact the buyer | A seller can't fulfil a delivery order without messaging back and forth |
| 5 | **B3** | Delivery fee: the cart shows $8.50 once, but each seller's order is charged $8.50 | With two sellers in the cart, the buyer is shown one total and the orders record a higher one |
| 6 | **S2** | The seller has no in-app sign of a new order. Orders are three taps away under Account → Selling | Sellers who miss the email miss the order |
| 7 | **A1** | Baker cards, menu items, gallery tiles and settings toggles are clickable `<div>`s | A keyboard or screen-reader user **can't open a single baker**, so the main flow is blocked |
| 8 | **E1** | Email totals have no `$`, and two different emails share the subject "✅ Order confirmed" | The buyer's "confirmed" email arrives before the seller has confirmed anything |
| 9 | **S3** | "Go Live!" reports success even when saving fails, and a failed geocode silently shows the seller in every city | Sellers think they're live when they aren't, or they show up for buyers 3,000 km away |
| 10 | **T1** | Sellers mark themselves ✓ verified with one tap ("I've notified my council ✓") | Buyers see a trust badge that nothing backs up |

Outside UX, but it needs to go to engineering now: **SEC1**. The `send-notification` edge function sends any `to`/`subject`/`html` it receives, from `notifications@homebaked.com.au`, and user text is put into email HTML without escaping. As written, anyone could use it to send phishing email from our domain.

---

## Flow 1: First-time buyer finds a baker → orders → gets a confirmation

**What works:** the landing page is focused (one address field plus "Use current location"). Browse cards are easy to scan. The "That's everyone within 20 km. Try 50 km →" nudge is good. The item sheet shows allergens clearly. Nothing scrolls horizontally at 375 px.

| ID | Sev | Finding | Where | Recommendation |
|----|-----|---------|-------|----------------|
| B1 | P0 | The auth listener is registered once with `[]` deps, so `authReturnTo` is always `null` inside it and every sign-in runs `setTab("sell")`. The return-to logic never works. | 132 | Read the return target from a ref, or move the redirect out of the listener. Default to **Browse**, not Sell. |
| B2 | P0 | The confirmation screen has nothing on it. `order` holds `{method,total}`, but none of it is shown. | 531 | Show: order number(s), per-seller items, total, pickup suburb or delivery address, "what happens next" ("Rosa will confirm within X; you'll get an email"), and a "View order" link to Account → Buying. |
| B3 | P0 | The cart adds one $8.50 fee (530, 538), but `placeOrder` adds 8.5 per seller (183). A multi-seller cart also creates N orders silently. | 530–539, 183 | Group the cart by seller with a subtotal and fee for each, or limit the cart to one seller. Decide which (see Q3). |
| B4 | P0 | Pickup has no location or time. The buyer never learns where or when to collect, and the "ready" email says "Contact the seller to arrange pickup". There is also no payment step and no copy explaining how payment works. | 531, 999 | Minimum: say in the cart how payment and pickup work ("Pay Rosa on collection; she'll message you a pickup time"). Better: the seller sets pickup windows and the buyer picks one. (Q1) |
| B5 | P1 | Tapping "Add to Order" while logged out closes the item sheet (remount), opens a sign-in modal that doesn't say why, and doesn't add the item afterwards. | 278, 522 | Allow a guest cart and ask for sign-in at **checkout**. The modal title should give the reason ("Sign in to order from Nonna Rosa's"). |
| B6 | P1 | In the cart, choosing Delivery without an address and tapping Place Order fires a toast. The toast remounts the Cart, so the method **resets to Pickup** and the address field disappears. | 530, 539 | Fixed by X1. Use inline validation, not a toast. |
| B7 | P1 | Sign-up asks for 9 fields, including phone, street address and postcode, before a buyer can add anything. Google sign-in then puts up a second "Complete profile" wall. | 334–344, 384 | For buyers, ask for name, email and password only. Ask for address at checkout if they choose delivery, and phone only if the product needs it. |
| B8 | P1 | Location handling is fragile: (a) logged-in users get a hard-coded "Perth" and their own suburb is ignored (134). (b) "Change" while logged in sets the location to null, which **disables the radius filter** but the header still says Perth (443). (c) Sellers with no coordinates get `dist=-1`, so they show for every buyer and sort as *nearest*. (d) Without the Places key, the address field does nothing and gives no feedback. | 134, 285–288, 443 | Default to the profile's geocoded suburb. Exclude sellers without coordinates from distance search, or show "distance unknown" and sort them last. Show "No matches" or "Search unavailable" in the dropdown. |
| B9 | P2 | "Top Rated" sorts with `b.rating - a.rating` while ratings can be `null`, which gives NaN comparisons and an arbitrary order. | 456 | Treat null as 0 and use review count to break ties. |
| B10 | P2 | The cart lives only in memory, so a refresh or the Google OAuth redirect empties it. | 111 | Store the cart in `localStorage`. |
| B11 | P2 | Buyers can review only after the seller marks the order "completed", and can report an issue only *before* that. A seller who never completes an order blocks reviews. A seller who completes one blocks disputes. | 958–961 | Allow review and report for N days after "ready", whatever the status. |

## Flow 2: New seller signs up → lists items → receives an order

**What works:** the two-step onboarding (About you → First item) is short. The council notice is shown at the right moment. Emoji fallback for items without a photo is a good idea. Status changes automatically post a chat message and send an email.

| ID | Sev | Finding | Where | Recommendation |
|----|-----|---------|-------|----------------|
| S1 | P0 | The sales card shows buyer name, suburb, items, total and method. `delivery_address` is fetched but **never displayed**, and there's no phone number or pickup instructions. | 974–979 | Show the delivery address and buyer contact on the card. This is the information the seller needs to act on the order. |
| S2 | P0 | No in-app sign of new orders: no badge on the Sell nav, and no orders section on "Your Kitchen". Sellers have to know to go to Account → Selling. | 597–620, 418 | Add an "Orders" section at the top of Your Kitchen and a count badge on the Sell nav item. Make Account → Selling the history view. |
| S3 | P0 | "Go Live!" ignores the return values from `saveProfile` and `addMenuItem` and always shows "You're live! 🎉". If Places isn't loaded, geocoding returns null, `lat/lng` are saved as null, and the seller then shows for every buyer anywhere (see B8c). | 574, 166–169 | Check results, keep the user on the step if something fails, and tell the seller if their location couldn't be found. |
| S4 | P1 | Step 1 asks for display name and suburb again, though sign-up just collected them. `saveProfile` then overwrites the account `name` with the kitchen name, so a seller who also buys shows up to other sellers under their kitchen name. | 573, 166 | Prefill from the profile. Store the kitchen name separately from the person's name. |
| S5 | P1 | Order management has no guard rails: "✕ Cancel" has no confirmation, the seller can jump from pending straight to completed, and after any status tap the remount (X1) **bounces the seller back to the Overview tab**. | 984–1008 | Confirm before cancelling and ask for a reason. Show only the next valid status as the primary action. X1 fixes the bounce. |
| S6 | P1 | Menu items can't be **edited**, only deleted (an unlabelled trash icon with no confirmation). There's no "sold out" or "paused" state and no lead time. | 601 | Add edit, plus an "available" toggle. Lead time ("48 h notice") is the most-requested field in marketplaces like this one, so put it on the item. |
| S7 | P1 | The new-order email says "Someone just ordered", with no buyer name, order number or delivery address. The button links to the home page, not the order. | 201–210 | Include who, what, how and where, and deep-link to the order. |
| S8 | P1 | Messages don't update live. Each side has to leave and reopen the thread to see a reply. | 671–676 | Use a Supabase realtime subscription on `messages` for the open thread. |
| S9 | P2 | A seller can't preview their public store page. | – | Add a "View as buyer" link on Your Kitchen. |
| S10 | P2 | Price input is `type=number` with `"$"` as a placeholder and no validation (0 and negative prices are accepted). | 1081 | Add a `$` prefix inside the field, `min=0.5`, and `inputMode="decimal"`. |

## Emails

| ID | Sev | Finding | Where |
|----|-----|---------|-------|
| E1 | P0 | Totals render as `28.00`, with no `$`. The buyer's "Order received" email and the seller-confirmed email share the subject **"✅ Order confirmed — HomeBaked"**, so the buyer is told the order is confirmed before the seller has seen it. | 207, 214, 219, 997 |
| E2 | P1 | Every CTA links to `home-bake.pages.dev` root. None deep-link to the order or thread. The CTA HTML is copy-pasted 6 times. | 209, 221, 705, 785, 1005 |
| SEC1 | P0 (eng) | The edge function relays any recipient and content. Item names, messages and dispute text are put into HTML without escaping. `console.log` prints recipient addresses in the browser. | `supabase/functions/send-notification/index.ts`, 241–263 |

## Mobile layout (375 px)

No horizontal scroll on any screen I tested. The bottom nav and safe-area padding are handled correctly.

| ID | Sev | Finding | Recommendation |
|----|-----|---------|----------------|
| M1 | P1 | Tap targets are tiny. Measured heights: Sort and radius chips **18 px**, "Change" location **12 px**, "Try 50 km →" 15 px, header "Sign in" 28 px, cart −/+ about 22 px, gallery delete 24 px. | 44 px minimum height for touch, which a shared `Chip`/`Button` can enforce. |
| M2 | P1 | Rotating the phone resets the seller-page category filter and closes the open item sheet (confirmed in the browser). The cause is that `useBreakpoint` is React state, so every resize re-renders and remounts everything (X1). | Fix X1. Move layout breakpoints to CSS media queries where possible. |
| M3 | P1 | All inputs use 14 px text, so **iOS Safari zooms in** on every focus. | 16 px for inputs. |
| M4 | P2 | The bottom-nav "Order (2)" label reads like an order history, not a cart. Inactive labels are 10 px at 2.5:1 contrast. | Rename it "Cart" or "Basket", use 11–12 px labels, and darken the inactive colour. |
| M5 | P2 | Category chips scroll sideways with no scrollbar or fade, so "Sweets" is off-screen with no hint that more exist. | Add an edge fade, or wrap onto two lines. |
| M6 | P2 | The message thread is a fixed `maxHeight:400` box inside a scrolling page, so there are two scroll areas on a phone. | Make the thread a full-height view with the input pinned above the nav. |

## Accessibility

axe-core on the buyer screens found: **critical** `button-name` (unlabelled buttons), **serious** `color-contrast` (22 nodes on Browse), plus no `<main>`, no `<h1>`, and no landmarks.

| ID | Sev | Finding | Recommendation |
|----|-----|---------|----------------|
| A1 | P0 | Clickable `<div>`s: baker cards, menu cards, gallery tiles, message-thread rows and the settings toggles. Tabbing through Browse reaches every chip and then jumps back to the nav. **No baker can be opened from the keyboard.** The settings toggle hides its checkbox with `display:none` and uses a `div` `onClick`, so it can't be operated by keyboard or screen reader. | Use `<button>` or `<a>` for cards, and a real `<input type="checkbox" role="switch">`. |
| A2 | P0 | 35 `<label>`s with 0 `htmlFor`, so no input has an accessible name. The forgot-password field has no label at all. | A `Field` primitive that generates the id and connects label, input and error. |
| A3 | P0 | Icon-only buttons with no name: back arrows, auth-modal ✕, lightbox ✕/‹/›, and the trash icon. | An `IconButton` that *requires* `label`. |
| A4 | P1 | The auth modal, item sheet and lightbox have no `role="dialog"`, no focus move, no focus trap, and **Esc doesn't close them** (confirmed). | A shared `Modal`/`Sheet` primitive. |
| A5 | P1 | Contrast: `t.lit #a8a29e` is **2.5:1** on white (used for nav labels, "No reviews yet", timestamps, "or"). `t.acc #ea580c` is **3.3:1** on the cream background (used for small links: "Create account", "Change", chip text). The white-on-green toast is 3.3:1. | Use `t.pri #c2410c` (5.2:1) for small accent text. Darken `lit` to about `#78716c` (4.5:1). |
| A6 | P1 | Inputs set `outline:none` with no replacement, so focus is invisible. | Add a global `:focus-visible` ring. |
| A7 | P2 | Toasts aren't announced (no `aria-live`). Star ratings are read out as "black star black star white star…". | `role="status"` on the toast. `aria-label="Rated 4.2 out of 5"` on `Stars`. |

## Design consistency (all-inline styling)

There is a start of a system: the `t` colour tokens and `mkCss` helpers (`btn`, `btnS`, `inp`, `card`). It isn't followed:

- 612 inline `style={{…}}` objects, **22 font sizes** (10–120 px), **12 border radii**, and 23 hex colours outside `t`, including a typo'd `#166634` next to `#166534`.
- The label + input block is hand-written about 35 times, the State `<select>` 5 times, and the email CTA 6 times.
- `fontFamily: 'Inter'` is set but Inter is never loaded. Playfair is loaded with a `<link>` in the body on one screen. `src/index.css` and `src/App.css` are unused Vite template files.

**Recommendation: a small set of primitives, not a design-system project.** Make one pass that adds:

1. **Tokens:** type scale `12 / 14 / 16 / 20 / 24 / 32`, radii `8 / 12 / 20 / pill`, colours fixed per A5. Put them in `t`.
2. **Six components:** `Button` (primary/secondary/ghost, 44 px min), `IconButton` (label required), `Chip`, `Field` (label/input/error wiring, 16 px text), `Card` (with `as="button"` for clickable cards), `Modal`/`Sheet` (dialog role, focus trap, Esc).
3. **Module-scope screens (X1):** move `Browse`, `SellerPage`, `Cart`, `Sell`, `Account`, `MenuItemForm` and `CompleteProfile` out of `App()` and pass props or context. This is the bug fix in X1 and it makes splitting `App.jsx` possible.

Those primitives would fix A1–A4, A6, M1 and M3 everywhere at once, so they don't have to be patched screen by screen.

---

## Suggested order of work

1. **Correctness (small, high value):** X1, B1, B3, E1, S1, S3, SEC1 (eng).
2. **Primitives + accessibility:** the six components plus tokens, then migrate screens. This closes A1–A7 and M1–M4.
3. **Flow gaps (each needs a product decision first):** B2/B4 confirmation and pickup details, S2 seller order inbox, B5/B7 guest cart and lighter sign-up, T1 badge meaning, S6 edit/pause items, S8 realtime messages.

## Open product questions (owner decides)

- **Q1 Payment and pickup.** Is payment always off-platform (cash or transfer on collection)? When should a buyer see the seller's pickup address: at order time or once the order is confirmed?
- **Q2 Verified badge (T1).** Should ✓ mean "council notified (self-declared)", or "checked by HomeBaked"? If it's self-declared, the label should say so.
- **Q3 Multi-seller cart.** Keep it (cart grouped by seller, one fee per seller) or limit the cart to one seller (simpler, and the norm for food marketplaces)?
- **Q4 Buyer data.** Do we need a buyer's phone and street address at sign-up, or only at checkout for delivery?

## Not doing (until the above is done)

- Palette, logo or font changes, beyond the contrast fixes in A5.
- New emoji, animations, illustrations or micro-interactions.
- Moving to Tailwind or a component library. Six primitives are enough for an app with one file.
- New features not listed here (favourites, search by item name, push notifications).
- The 🫖 418 easter egg stays as it is.
