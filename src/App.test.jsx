import { feeOf, radiusOf } from "./lib/delivery.js";
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, act, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeSupabase } from "./test/fakeSupabase";
import { _setPlacesKey } from "./lib/places.js";
import { SUBURBS_FIXTURE } from "./test/suburbsFixture.js";
import { addDays, fmtDate, stateTimezone, todayIn, validDates } from "./lib/timing.js";

// App.jsx imports this module; swap in a fresh in-memory fake per test.
let fake;
vi.mock("./supabaseClient", () => ({ get supabase() { return fake.client; } }));
const { default: App } = await import("./App.jsx");

const PERTH = { lat: -31.9505, lng: 115.8605 };
const buyer = { id: "buyer-1", email: "buyer@test.dev", first_name: "Bea", last_name: "Buyer", name: "Bea Buyer",
  phone: "0400000000", address: "1 Test St, Perth WA 6000", suburb: "Perth", state: "WA", postcode: "6000" };
const nearSeller = { id: "seller-near", email: "near@test.dev", first_name: "Nell", name: "Nell's Kitchen", phone: "1",
  address: "x", suburb: "Subiaco", state: "WA", lat: PERTH.lat + 0.02, lng: PERTH.lng - 0.03, pickup: true, delivery: true,
  created_at: "2026-01-02" };
const farSeller = { id: "seller-far", email: "far@test.dev", first_name: "Fay", name: "Faraway Bakes", phone: "1",
  address: "x", suburb: "Rockingham", state: "WA", lat: -32.25, lng: 115.77, pickup: true, delivery: false,
  created_at: "2026-01-01" };
const lamington = { id: "item-1", seller_id: "seller-near", name: "Lamington", category: "Cakes", price: 6, emoji: "🍰", active: true, allergens: [] };
const scones = { id: "item-2", seller_id: "seller-far", name: "Scones", category: "Pastries", price: 4, emoji: "🥐", active: true, allergens: [] };

// Order timing: pick the first open date and time for every kitchen in the cart.
async function pickTimes(u) {
  for (const g of screen.queryAllByRole("radiogroup", { name: "Date" })) await u.click(within(g).getAllByRole("radio")[0]);
  for (const g of screen.queryAllByRole("radiogroup", { name: "Time" })) {
    const r = within(g).getAllByRole("radio").find(x => !x.disabled);
    if (r) await u.click(r);
  }
}

// Checkout's delivery address in parts (20261216000300).
async function fillAddress(u, { number = "9", street = "Oven Rd", postcode = "6000", unit = "", instructions = "" } = {}) {
  // The buyer's profile address may already be filled in; replace it.
  for (const [lbl, v] of [["Unit", unit], ["Number *", number], ["Street *", street], ["Postcode *", postcode]]) {
    const el = screen.getByLabelText(lbl); await u.clear(el); if (v) await u.type(el, v);
  }
  if (instructions) await u.type(screen.getByLabelText("Delivery instructions (optional)"), instructions);
}

function seed(extra = {}) {
  fake = createFakeSupabase({ profiles: [buyer, nearSeller, farSeller], menu_items: [lamington, scones], ...extra });
}

// For #admin tests: the app opens on Admin, so there's no Browse list to wait for.
async function renderSignedInAt(user = buyer) {
  fake.signIn({ id: user.id, email: user.email, user_metadata: {} });
  const u = userEvent.setup();
  render(<App />);
  return u;
}

async function renderSignedIn(user = buyer) {
  fake.signIn({ id: user.id, email: user.email, user_metadata: {} });
  const u = userEvent.setup();
  render(<App />);
  // On sign-in App calls loadSellers twice (before and after the session resolves), and the
  // list flashes to skeletons in between. Wait for both loads so clicks don't hit a detached card.
  await waitFor(() => expect(fake.writes("reviews", "select").length).toBeGreaterThanOrEqual(2));
  await screen.findByText("Nell's Kitchen");
  return u;
}

// The cart/browse chrome renders twice on desktop widths (nav + mobile header), so pin a mobile width.
beforeEach(() => { window.innerWidth = 400; seed(); });

describe("smoke", () => {
  test("logged-out visitor sees the landing page and can open sign-in", async () => {
    const u = userEvent.setup();
    render(<App />);
    expect(await screen.findByPlaceholderText("Enter your suburb...")).toBeTruthy();
    await u.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByText("Sign in", { selector: "div" })).toBeTruthy();
  });

  test("the teapot easter egg still blocks a 'teapot' listing", async () => {
    // Guard: addMenuItem must short-circuit before inserting.
    // Item 23: Sell asks for the council declaration first; this buyer has already declared.
    seed({ profiles: [{ ...buyer, council_declared_at: "2026-12-01T00:00:00Z" }, nearSeller, farSeller] });
    const u = await renderSignedIn();
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    await u.click(await screen.findByRole("button", { name: "+ Add Item" }));
    await u.type(screen.getByPlaceholderText("e.g. Lemon Drizzle Cake"), "Teapot");
    await u.type(screen.getByPlaceholderText("$"), "5");
    await u.click(screen.getByRole("button", { name: "Add to Menu" }));
    expect(await screen.findByText("I'm a Teapot")).toBeTruthy();
    expect(fake.writes("menu_items", "insert")).toHaveLength(0);
  });
});

describe("browse", () => {
  test("lists only sellers within the selected radius, nearest first", async () => {
    await renderSignedIn();
    expect(screen.getByText("Nell's Kitchen")).toBeTruthy();
    expect(screen.queryByText("Faraway Bakes")).toBeNull(); // ~34km away, default radius 25km
    expect(screen.getByText("1 baker near you")).toBeTruthy();
  });

  test("widening the radius brings in further sellers", async () => {
    await renderSignedIn();
    // Moves freely from 1 to 50 km (owner removed the snapping, 18 Dec); starts at 25.
    const slider = screen.getByRole("slider", { name: /Within 25 km/ });
    expect(slider.getAttribute("aria-valuetext")).toBe("25 km");
    expect([slider.min, slider.max, slider.value, slider.step]).toEqual(["1", "50", "25", "1"]);
    fireEvent.change(slider, { target: { value: "37" } });
    expect(screen.getByRole("slider", { name: /Within 37 km/ })).toBeTruthy();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "50" } });
    expect(await screen.findByText("Faraway Bakes")).toBeTruthy();
    expect(screen.getByRole("slider", { name: /Within 50 km/ })).toBeTruthy();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "5" } });
    expect(screen.getByRole("slider", { name: /Within 5 km/ })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Faraway Bakes")).toBeNull());
  });

  test("loads sellers without asking for private profile columns", async () => {
    await renderSignedIn();
    const sellerLoads = fake.writes("profiles", "select");
    expect(sellerLoads.length).toBeGreaterThan(0);
    expect(screen.queryByText(/permission denied/)).toBeNull();
  });

  test("sellers with no active menu items are hidden", async () => {
    seed({ menu_items: [{ ...lamington, active: false }, { ...scones, active: false }] });
    fake.signIn({ id: buyer.id, email: buyer.email, user_metadata: {} });
    render(<App />);
    expect(await screen.findByText("No bakers found nearby")).toBeTruthy();
  });

  test("a nearest baker beyond 50 km is named but not offered as a jump (QA)", async () => {
    // Faraway Bakes moved to Albany, about 400 km from Perth; Nell's items inactive.
    seed({ profiles: [buyer, nearSeller, { ...farSeller, lat: -35.02, lng: 117.88 }], menu_items: [{ ...lamington, active: false }, scones] });
    fake.signIn({ id: buyer.id, email: buyer.email, user_metadata: {} });
    render(<App />);
    expect(await screen.findByText(/^The nearest baker is [\d.]+ km away\.$/)).toBeTruthy();
    expect(screen.getByText("That's further than 50 km. Try a different suburb or be the first to sell!")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Show within/ })).toBeNull();
  }, 15000);

  test("with no bakers in range, it says how far the nearest is and jumps the slider there (Product P2)", async () => {
    seed({ menu_items: [{ ...lamington, active: false }, scones] });
    fake.signIn({ id: buyer.id, email: buyer.email, user_metadata: {} });
    const u = userEvent.setup();
    render(<App />);
    const msg = await screen.findByText(/^The nearest baker is [\d.]+ km away\.$/);
    const km = Math.ceil(Number(msg.textContent.match(/([\d.]+) km/)[1]));
    expect(screen.queryByText("No bakers found nearby")).toBeNull();
    await u.click(screen.getByRole("button", { name: `Show within ${km} km` }));
    expect(await screen.findByText("Faraway Bakes")).toBeTruthy();
    expect(screen.getByRole("slider", { name: `Within ${km} km` })).toBeTruthy();
  }, 15000);
});

async function addLamingtonAndOpenCart(u) {
  await u.click(screen.getByText("Nell's Kitchen"));
  await u.click(await screen.findByRole("button", { name: "Add" }));
  // Let the "Added …" toast expire first, so its timer doesn't land mid-test (see known bugs below).
  await waitFor(() => expect(screen.queryByText(/Added Lamington/)).toBeNull(), { timeout: 3000 });
  await u.click(screen.getByRole("button", { name: /Order \(1\)/ }));
}

describe("ordering", () => {
  // Item 9: checkout is one place_order call. The browser sends only item ids and
  // quantities; names, prices and totals come from the database.
  test("pickup order is placed in one call with only item ids and quantities", async () => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await u.click(screen.getByRole("button", { name: "+" })); // qty 1 → 2
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order · \$12\.00/ }));
    expect(await screen.findByText("Order Placed")).toBeTruthy();

    const [call] = fake.writes("rpc:place_order");
    expect(call.payload).toEqual({ items: [{ menu_item_id: "item-1", qty: 2 }], method: "pickup", delivery_address: "", idempotency_key: expect.any(String),
      fulfil: { [nearSeller.id]: { date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), window: expect.any(String), notes: "" } } });
    expect(fake.writes("orders", "insert")).toHaveLength(0);
    expect(fake.writes("order_items", "insert")).toHaveLength(0);
    expect(fake.db.orders).toEqual([expect.objectContaining({ buyer_id: buyer.id, seller_id: nearSeller.id, method: "pickup", total: 12 })]);
    expect(fake.db.order_items).toEqual([expect.objectContaining({ menu_item_id: "item-1", item_name: "Lamington", quantity: 2, unit_price: 6 })]);
  }, 10000);

  test("delivery order adds the $8.50 fee and requires an address", async () => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await u.click(screen.getByRole("button", { name: /Delivery \+\$8\.50/ }));
    await pickTimes(u);
    expect(screen.getByText("1 Test St, Perth WA 6000")).toBeTruthy(); // filled in from the profile
    await u.clear(screen.getByLabelText("Number *"));
    expect(screen.getByRole("button", { name: /Place Order/ }).disabled).toBe(true);
    expect(screen.getByText("Enter your street number.")).toBeTruthy();
    await fillAddress(u);
    expect(screen.getByText("9 Oven Rd, Perth WA 6000")).toBeTruthy(); // the "Delivering to:" line
    await u.click(screen.getByRole("button", { name: /Place Order · \$14\.50/ }));
    expect(await screen.findByText("Order Placed")).toBeTruthy();
    expect(fake.writes("rpc:place_order")[0].payload).toMatchObject({ method: "delivery", delivery_address: "9 Oven Rd, Perth WA 6000" });
    expect(fake.db.orders[0]).toMatchObject({ method: "delivery", total: 14.5, delivery_address: "Perth WA" }); // orders keep only the suburb
    expect(fake.db.order_contacts[0].address_line).toBe("9 Oven Rd, Perth WA 6000");
  }, 10000);

  test("a failed checkout keeps the cart, and the retry reuses the same checkout key", async () => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    const real = fake.client.rpc.getMockImplementation();
    // Fail only the place_order call (the cart also asks for fully booked dates).
    fake.client.rpc.mockImplementation(async (name, args) => name === "place_order" ? ({ data: null, error: { message: "network timeout" } }) : real(name, args));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order/ }));
    expect(await screen.findByText(/Couldn't place your order/)).toBeTruthy();
    expect(fake.db.orders).toHaveLength(0);
    fake.client.rpc.mockImplementation(real);
    await u.click(await screen.findByRole("button", { name: /Place Order/ }));
    expect(await screen.findByText("Order Placed")).toBeTruthy();
    const keys = fake.client.rpc.mock.calls.filter(([n]) => n === "place_order").map(([, a]) => a.idempotency_key);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  }, 15000);

  test("a two-baker delivery cart shows $8.50 per baker and says it will split", async () => {
    const second = { ...nearSeller, id: "seller-2", name: "Second Oven", email: "s2@test.dev", created_at: "2026-01-03" };
    const brownie = { id: "item-3", seller_id: "seller-2", name: "Brownie", category: "Slices", price: 5, emoji: "🍫", active: true, allergens: [] };
    seed({ profiles: [buyer, nearSeller, second, farSeller], menu_items: [lamington, scones, brownie] });
    const u = await renderSignedIn();
    for (const [baker, item] of [["Nell's Kitchen", "Lamington"], ["Second Oven", "Brownie"]]) {
      await u.click(screen.getByText(baker));
      await u.click(await screen.findByRole("button", { name: "Add" }));
      await waitFor(() => expect(screen.queryByText(new RegExp(`Added ${item}`))).toBeNull(), { timeout: 3000 });
      await u.click(screen.getAllByRole("button", { name: /Browse/ })[0]);
      await screen.findByText("Second Oven");
    }
    await u.click(screen.getByRole("button", { name: /Order \(2\)/ }));
    await u.click(screen.getByRole("button", { name: /Delivery \+\$17\.00/ }));
    expect(screen.getByText(/This will be sent as 2 separate orders, one to each baker/)).toBeTruthy();
    expect(screen.getAllByText("$8.50")).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Place Order · \$28\.00/ })).toBeTruthy(); // 6 + 5 + 2 × 8.50
  }, 20000);

  // Who gets emailed, opt-outs and the email text are decided by the send-notification edge
  // function (tests/send-notification.test.ts). The browser only reports the event.
  test("placing an order asks the email function to notify about that order", async () => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order/ }));
    await screen.findByText("Order Placed");
    await waitFor(() => expect(fake.client.functions.invoke).toHaveBeenCalledTimes(1));
    const [[name, { body }]] = fake.client.functions.invoke.mock.calls;
    expect(name).toBe("send-notification");
    expect(body).toEqual({ type: "new_order", order_id: fake.db.orders[0].id });
  }, 10000);

  test("the browser does not look up other users' email settings or addresses", async () => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order/ }));
    await screen.findByText("Order Placed");
    await waitFor(() => expect(fake.client.functions.invoke).toHaveBeenCalled());
    expect(fake.writes("notification_prefs", "select").filter(c => c.filters.some(([, v]) => v === nearSeller.id))).toHaveLength(0);
  }, 10000);
});

// ─── Trust (item 22): no self-awarded badge ────────────────────────────────────
// Item 15: after signing in, the user lands where they were going; nothing else moves them.
describe("sign-in landing (item 15)", () => {
  const signedOutBrowsing = async () => {
    Object.defineProperty(navigator, "geolocation", { configurable: true,
      value: { getCurrentPosition: ok => ok({ coords: { latitude: PERTH.lat, longitude: PERTH.lng } }) } });
    const u = userEvent.setup();
    render(<App />);
    await u.click(await screen.findByRole("button", { name: /Use current location/ }));
    await screen.findByText("Nell's Kitchen");
    return u;
  };
  const completeSignIn = async () => {
    fake.signIn({ id: buyer.id, email: buyer.email, user_metadata: {} });
    act(() => fake.emitAuth("SIGNED_IN"));
    await waitFor(() => expect(screen.queryByText("Sign in", { selector: "div" })).toBeNull());
  };

  test('"Add" then sign in lands on the Order tab', async () => {
    const u = await signedOutBrowsing();
    await u.click(screen.getByText("Nell's Kitchen"));
    await u.click(await screen.findByRole("button", { name: "Add" }));
    expect(screen.getByText("Sign in", { selector: "div" })).toBeTruthy();
    await completeSignIn();
    expect(await screen.findByText("Your Order")).toBeTruthy();
  }, 10000);

  test("tapping Sell then signing in lands on Sell", async () => {
    // Item 23: Sell asks for the council declaration first; this buyer has already declared.
    seed({ profiles: [{ ...buyer, council_declared_at: "2026-12-01T00:00:00Z" }, nearSeller, farSeller] });
    const u = await signedOutBrowsing();
    await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
    await completeSignIn();
    expect(await screen.findByRole("button", { name: "+ Add Item" })).toBeTruthy();
  }, 10000);

  test("the plain Sign in button lands on Browse, not Sell", async () => {
    const u = userEvent.setup();
    render(<App />);
    await u.click(await screen.findByRole("button", { name: "Sign in" }));
    await completeSignIn();
    await screen.findByText("Nell's Kitchen");
    expect(screen.queryByRole("button", { name: "+ Add Item" })).toBeNull();
  }, 10000);

  test("closing the sign-in box forgets where it was going", async () => {
    const u = await signedOutBrowsing();
    await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
    await u.click(screen.getByText("Sign in", { selector: "div" }).closest("div[style]").parentElement.querySelector("button"));
    expect(screen.queryByText("Sign in", { selector: "div" })).toBeNull();
    fake.signIn({ id: buyer.id, email: buyer.email, user_metadata: {} });
    act(() => fake.emitAuth("SIGNED_IN"));
    await screen.findByText("Nell's Kitchen");
    expect(screen.queryByRole("button", { name: "+ Add Item" })).toBeNull();
  }, 10000);

  // Was "BUG: a background token refresh yanks the user to the Sell tab".
  test.each(["TOKEN_REFRESHED", "USER_UPDATED", "INITIAL_SESSION", "SIGNED_IN"])("a %s the user didn't start never changes the tab", async event => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    expect(screen.getByText("Your Order")).toBeTruthy();
    act(() => fake.emitAuth(event));
    expect(screen.getByText("Your Order")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "+ Add Item" })).toBeNull();
  }, 10000);

  test("Google sign-in remembers the return tab across the redirect", async () => {
    const u = await signedOutBrowsing();
    await u.click(screen.getByText("Nell's Kitchen"));
    await u.click(await screen.findByRole("button", { name: "Add" }));
    await u.click(screen.getByRole("button", { name: /Google/ }));
    expect(sessionStorage.getItem("hb.authReturnTo")).toBe("cart");
    expect(fake.client.auth.signInWithOAuth).toHaveBeenCalled();
    sessionStorage.clear();
  }, 10000);
});

describe("checkout limits (Security S-1, S-2)", () => {
  test("a seller can't order from their own shop", async () => {
    const u = await renderSignedIn(nearSeller);
    await addLamingtonAndOpenCart(u);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/You can't order from your own shop\./);
    expect(fake.db.orders).toHaveLength(0);
  }, 10000);

  test("an 11th order within an hour is refused with a clear message", async () => {
    const recent = Array.from({ length: 10 }, (_, i) => ({ id: `o-${i}`, buyer_id: buyer.id, seller_id: nearSeller.id, method: "pickup", status: "pending", total: 6, created_at: new Date().toISOString() }));
    seed({ orders: recent });
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/placed a lot of orders in the last hour/);
    expect(fake.db.orders).toHaveLength(10);
  }, 10000);
});

describe("seller order actions (items 4, 10, 21)", () => {
  const sale = (status, extra = {}) => ({ id: "sale-1", buyer_id: buyer.id, seller_id: nearSeller.id, method: "pickup", status, total: 6,
    created_at: new Date().toISOString(), order_items: [{ quantity: 1, item_name: "Lamington" }], ...extra });
  const openSelling = async u => {
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: "Selling (1)" }));
  };

  test("Confirm changes the status through set_order_status, then messages and emails the buyer", async () => {
    seed({ orders: [sale("pending")] });
    const u = await renderSignedIn(nearSeller);
    await openSelling(u);
    for (const name of ["Confirm", "Cancel"]) {
      expect((await screen.findByRole("button", { name })).style.minHeight).toBe("44px"); // Product P2: 44px targets
    }
    await u.click(await screen.findByRole("button", { name: "Confirm" }));
    await screen.findByText(/Order confirmed/);
    expect(fake.db.orders[0].status).toBe("confirmed");
    expect(fake.writes("rpc:set_order_status")[0].payload).toEqual({ order_id: "sale-1", status: "confirmed" });
    expect(fake.db.messages).toEqual([expect.objectContaining({ order_id: "sale-1", receiver_id: buyer.id })]);
    await waitFor(() => expect(fake.client.functions.invoke).toHaveBeenCalledWith("send-notification", { body: { type: "order_status", order_id: "sale-1" } }));
  }, 15000);

  test("a status change the database refuses shows a red error and tells nobody", async () => {
    seed({ orders: [sale("pending")] });
    const u = await renderSignedIn(nearSeller);
    await openSelling(u);
    const confirm = await screen.findByRole("button", { name: "Confirm" });
    fake.db.orders[0].status = "completed"; // changed elsewhere since the page loaded
    vi.spyOn(console, "error").mockImplementation(() => {});
    await u.click(confirm);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't update the order/);
    expect(fake.db.messages).toHaveLength(0);
    expect(fake.client.functions.invoke).not.toHaveBeenCalled();
  }, 15000);

  test("Mark Resolved closes the dispute and completes the order in one call, then emails the buyer", async () => {
    seed({ orders: [sale("disputed")], disputes: [{ id: "d-1", order_id: "sale-1", buyer_id: buyer.id, seller_id: nearSeller.id, reason: "damaged", description: "x", status: "open" }] });
    const u = await renderSignedIn(nearSeller);
    await openSelling(u);
    await u.click(await screen.findByRole("button", { name: /Mark Resolved/ }));
    await screen.findByText(/Dispute resolved/);
    expect(fake.db.orders[0].status).toBe("completed");
    expect(fake.db.disputes[0]).toMatchObject({ status: "resolved", resolution: "resolved_by_seller" });
    await waitFor(() => expect(fake.client.functions.invoke).toHaveBeenCalledWith("send-notification", { body: { type: "order_status", order_id: "sale-1" } }));
  }, 15000);
});

describe("toasts", () => {
  test("a validation error shows in red as an alert and stays for 5 seconds", async () => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await u.click(screen.getByRole("button", { name: /Delivery \+\$8\.50/ }));
    await fillAddress(u);
    const real = fake.client.rpc.getMockImplementation();
    fake.client.rpc.mockImplementation(async (name, args) => name === "place_order" ? ({ data: null, error: { code: "22023", message: "Enter your street name" } }) : real(name, args));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Enter your street name/);
    expect(alert.style.background).toBe("rgb(220, 38, 38)");
    await new Promise(r => setTimeout(r, 3000)); // a normal toast would be gone after 2.5s
    expect(screen.getByRole("alert").textContent).toMatch(/Enter your street name/);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull(), { timeout: 3000 });
  }, 15000);
});

describe("account overview", () => {
  const order = (i, status, extra = {}) => ({ id: `o-${i}`, buyer_id: buyer.id, seller_id: nearSeller.id, method: "pickup", status, total: 6,
    created_at: new Date(Date.UTC(2026, 10, i)).toISOString(), order_items: [{ quantity: 1, item_name: `Cake ${i}` }], ...extra });

  test("completed orders move to a collapsed Overview section, 10 per page", async () => {
    seed({ orders: [...Array.from({ length: 12 }, (_, i) => order(i + 1, "completed")), order(20, "confirmed")] });
    const u = await renderSignedIn();
    await u.click(screen.getAllByText("Account")[0]);
    const toggle = await screen.findByRole("button", { name: /Completed orders \(12\)/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: "Buying (1)" })).toBeTruthy();

    await u.click(toggle);
    expect(screen.getAllByText(/^Bought from/)).toHaveLength(10);
    expect(screen.getByText(/Cake 12/)).toBeTruthy(); // newest first
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    await u.click(screen.getByRole("button", { name: /Older/ }));
    expect(screen.getAllByText(/^Bought from/)).toHaveLength(2);
    expect(screen.getByText(/Cake 1 ·/)).toBeTruthy();

    await u.click(screen.getByRole("button", { name: "Buying (1)" }));
    expect(screen.queryByText(/Cake 1 ·|1x Cake 1$/)).toBeNull();
    expect(screen.getByText("1x Cake 20")).toBeTruthy();
  }, 15000);
});

describe("trust", () => {
  test("no ✓ badge shows for a seller, even one marked verified in the database", async () => {
    seed({ profiles: [buyer, { ...nearSeller, verified: true }, farSeller] });
    const u = await renderSignedIn();
    expect(screen.queryByText("✓")).toBeNull();
    await u.click(screen.getByText("Nell's Kitchen"));
    await screen.findByRole("button", { name: "Add" });
    expect(screen.queryByText("✓")).toBeNull();
  }, 10000);

  test("every seller page says what HomeBaked does and doesn't check", async () => {
    const u = await renderSignedIn();
    await u.click(screen.getByText("Nell's Kitchen"));
    expect(await screen.findByText("Home kitchen. Sellers declare they've notified their local council. HomeBaked doesn't inspect kitchens.")).toBeTruthy();
  }, 10000);

  test("a seller's kitchen has a plain council reminder and no way to verify themselves", async () => {
    const u = await renderSignedIn(nearSeller);
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    expect(await screen.findByText(/Rules differ by state and council\. Check with your council's environmental health team before you start selling\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /notified my council/ })).toBeNull();
    expect(screen.queryByText(/Pending/)).toBeNull();
    expect(fake.writes("profiles", "update").filter(c => c.payload && "verified" in c.payload)).toHaveLength(0);
  }, 10000);

});

// ─── Known bugs ────────────────────────────────────────────────────────────────
// `test.fails` passes while the bug exists. When someone fixes it, the test goes red:
// flip it to a plain `test` so the fix can't regress.
describe("known bugs (fix, then change test.fails → test)", () => {
  // Was KNOWN BUG (item 16): Cart/Sell/Account/SellerPage were components defined inside
  // App, so every App re-render (any toast, loadSellers, profile reload) remounted them and
  // wiped their local state. They now live at module scope and read App state from AppCtx.
  test("cart keeps 'Delivery' and the address field when a toast appears (item 16)", async () => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await u.click(screen.getByRole("button", { name: /Delivery \+\$8\.50/ }));
    await fillAddress(u);
    const real = fake.client.rpc.getMockImplementation();
    fake.client.rpc.mockImplementation(async (name, args) => name === "place_order" ? ({ data: null, error: { code: "22023", message: "Enter your street name" } }) : real(name, args));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order/ })); // refused → validation toast
    expect(await screen.findByText(/Enter your street name/)).toBeTruthy();
    expect(screen.getByLabelText("Street *").value).toBe("Oven Rd"); // still on Delivery, address kept
  }, 10000);

  test("the item sheet stays open when the window is resized (item 16)", async () => {
    const u = await renderSignedIn();
    await u.click(screen.getByText("Nell's Kitchen"));
    await u.click(await screen.findByText("Lamington"));
    expect(await screen.findByRole("button", { name: /\+ Add to Order/ })).toBeTruthy();
    const before = window.innerWidth;
    act(() => { window.innerWidth = before < 640 ? 1200 : 400; window.dispatchEvent(new Event("resize")); });
    try {
      expect(screen.getByRole("button", { name: /\+ Add to Order/ })).toBeTruthy();
    } finally {
      act(() => { window.innerWidth = before; window.dispatchEvent(new Event("resize")); });
    }
  }, 10000);

  test("the seller stays on Selling after Confirm (item 16)", async () => {
    seed({ orders: [{ id: "sale-1", buyer_id: buyer.id, seller_id: nearSeller.id, method: "pickup", status: "pending", total: 6,
      created_at: new Date().toISOString(), order_items: [{ quantity: 1, item_name: "Lamington" }] }] });
    const u = await renderSignedIn(nearSeller);
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: "Selling (1)" }));
    await u.click(await screen.findByRole("button", { name: "Confirm" }));
    await screen.findByText(/Order confirmed/);
    // Still on Selling, now showing the next step for the confirmed order.
    expect(await screen.findByRole("button", { name: "Ready for Pickup" })).toBeTruthy();
  }, 15000);

  // Luxe Block 4: one status pill, one solid next step, charcoal tabs.
  test("seller order cards: sentence-case pill, Confirm solid, Cancel outlined red, Selling tab charcoal (Block 4)", async () => {
    seed({ orders: [{ id: "sale-1", buyer_id: buyer.id, seller_id: nearSeller.id, method: "delivery", status: "pending", total: 6,
      created_at: new Date().toISOString(), order_items: [{ quantity: 1, item_name: "Lamington" }] }] });
    const u = await renderSignedIn(nearSeller);
    await u.click(screen.getAllByText("Account")[0]);
    const tab = await screen.findByRole("button", { name: "Selling (1)" });
    await u.click(tab);
    expect(tab.style.background).toBe("rgb(28, 25, 23)");
    expect(await screen.findByText("Pending")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirm" }).style.background).toBe("rgb(194, 65, 12)");
    // Product P1: only the next step is solid while pending.
    expect(screen.getByRole("button", { name: "Out for Delivery" }).style.background).toBe("transparent");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel.style.background).toBe("transparent");
    expect(cancel.style.color).toBe("rgb(185, 28, 28)");
    expect(screen.getByRole("heading", { name: "My Sales" })).toBeTruthy();
  }, 15000);

  test("the empty cart offers Browse bakers (Block 4)", async () => {
    const u = await renderSignedIn();
    await u.click(screen.getAllByRole("button", { name: /Order/ })[0]);
    await screen.findByText("Nothing here yet");
    await u.click(screen.getByRole("button", { name: "Browse bakers" }));
    expect(await screen.findByPlaceholderText("Search suburb...")).toBeTruthy();
  }, 15000);

  test("the browse search box keeps focus while the app updates (item 16)", async () => {
    const u = await renderSignedIn();
    const box = screen.getByPlaceholderText("Search suburb...");
    await u.click(box);
    await u.type(box, "Subi");
    await new Promise(r => setTimeout(r, 400)); // past the 300ms debounce, which re-renders App
    expect(document.activeElement).toBe(screen.getByPlaceholderText("Search suburb..."));
  }, 10000);


  // Fixed: the browser no longer sends email HTML at all. The edge function builds it and
  // escapes user text (tests/email-templates.test.ts).
  test("user-supplied text is never sent as email HTML from the browser", async () => {
    seed({ menu_items: [{ ...lamington, name: '<a href="https://evil.test">Verify your account</a>' }, scones] });
    const u = await renderSignedIn();
    await u.click(screen.getByText("Nell's Kitchen"));
    await u.click(await screen.findByRole("button", { name: "Add" }));
    await u.click(screen.getByRole("button", { name: /Order \(1\)/ }));
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order/ }));
    await waitFor(() => expect(fake.client.functions.invoke).toHaveBeenCalled());
    const { body } = fake.client.functions.invoke.mock.calls[0][1];
    expect(body).not.toHaveProperty("html");
    expect(body).not.toHaveProperty("to");
    expect(JSON.stringify(body)).not.toContain("evil.test");
  }, 10000);

  // Was KNOWN BUG (item 23): the onboarding steps holding the council declaration (and the
  // save of council_declared_at) couldn't be reached. Sell now gates on the declaration itself.
  const fresh = { id: "fresh-1", email: "fresh@test.dev", first_name: "Fred", last_name: "F", name: "Fred F",
    phone: "0400000001", address: "2 Test St, Perth WA 6000", suburb: "Perth", state: "WA", postcode: "6000" };
  test("a newly signed-up seller must declare council notification before listing (item 23)", async () => {
    seed({ profiles: [buyer, nearSeller, farSeller, fresh] });
    const u = await renderSignedIn(fresh);
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    await screen.findByText(/environmental health team/);
    expect(screen.getByText("Next: set up your kitchen and add your first item.")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /checked my state and council rules/ })).toBeTruthy();
  }, 15000);

  // Batch 28-37: the gate is the only place to declare (item 34), the server sets the time
  // (item 2), and step 1 starts with the first name only (item 4).
  test("the gate records the declaration on the server; Go Live has no second declaration and never sends verified (item 23)", async () => {
    seed({ profiles: [buyer, nearSeller, farSeller, fresh] });
    const u = await renderSignedIn(fresh);
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    const start = await screen.findByRole("button", { name: "Get Started" });
    expect(start.disabled).toBe(true);
    await u.click(screen.getByRole("checkbox", { name: /checked my state and council rules/ }));
    await waitFor(() => expect(start.disabled).toBe(false));
    await u.click(start);
    expect((await screen.findByPlaceholderText("e.g. Sarah")).value).toBe("Fred"); // first name only
    expect(screen.getByText("Shown to buyers")).toBeTruthy();
    expect(fake.calls.filter(c => c.table === "rpc:declare_council")).toHaveLength(1);
    expect(fake.db.profiles.find(p => p.id === fresh.id).council_declared_at).toBeTruthy();
    await u.click(screen.getByRole("button", { name: /Add First Item/ }));
    await u.type(screen.getByPlaceholderText("e.g. Lemon Drizzle Cake"), "Anzac Biscuits");
    await u.type(screen.getByPlaceholderText("$"), "5");
    expect(screen.queryByRole("checkbox")).toBeNull(); // item 34: no second declaration
    expect(screen.queryByText("Before you go live")).toBeNull();
    const goLive = screen.getByRole("button", { name: "Go Live!" });
    expect(goLive.disabled).toBe(false);
    await u.click(goLive);
    await screen.findByText(/You're live/);
    // The browser never sends a declaration time or verified.
    expect(fake.calls.filter(c => c.table === "profiles" && c.payload && [].concat(c.payload).some(p => "verified" in p || "council_declared_at" in p))).toHaveLength(0);
    expect(fake.db.menu_items.some(m => m.seller_id === fresh.id && m.name === "Anzac Biscuits")).toBe(true);
  }, 20000);

  test("About You: offer heading and tip, and answers survive leaving the Sell tab before Go Live", async () => {
    seed({ profiles: [buyer, nearSeller, farSeller, fresh] });
    const u = await renderSignedIn(fresh);
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    await u.click(await screen.findByRole("checkbox", { name: /checked my state and council rules/ }));
    const start = await screen.findByRole("button", { name: "Get Started" });
    await waitFor(() => expect(start.disabled).toBe(false));
    await u.click(start);
    const offer = await screen.findByRole("group", { name: "My kitchen will offer:" });
    expect(offer.getAttribute("aria-describedby")).toBe("sell-offer-hint");
    expect(screen.getByText("You can change these later in your shop (Sell → Edit).")).toBeTruthy();
    await u.type(screen.getByPlaceholderText("What do you love baking?"), "Sourdough and scones");
    await u.click(screen.getByRole("checkbox", { name: /Delivery/ }));
    await u.click(screen.getByRole("button", { name: /Add First Item/ }));
    await screen.findByRole("button", { name: "Go Live!" });
    // Leave the Sell tab and come back: still on step 2, with step 1's answers kept.
    await u.click(screen.getAllByRole("button", { name: /Browse/ })[0]);
    await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
    await u.type(await screen.findByPlaceholderText("e.g. Lemon Drizzle Cake"), "Scones");
    await u.type(screen.getByPlaceholderText("$"), "4");
    await u.click(screen.getByRole("button", { name: "Go Live!" }));
    await screen.findByText(/You're live/);
    const saved = fake.db.profiles.find(p => p.id === fresh.id);
    expect(saved).toMatchObject({ name: "Fred", suburb: "Perth", bio: "Sourdough and scones", delivery: false, pickup: true });
    expect(saved).toMatchObject({ lat: -31.949, lng: 115.861 }); // from the built-in suburb list, not Google
  }, 20000);

  test("About You: Save and add items later saves step 1, lands on the empty shop, and the shop stays out of Browse", async () => {
    seed({ profiles: [buyer, nearSeller, farSeller, fresh] });
    const u = await renderSignedIn(fresh);
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    await u.click(await screen.findByRole("checkbox", { name: /checked my state and council rules/ }));
    const start = await screen.findByRole("button", { name: "Get Started" });
    await waitFor(() => expect(start.disabled).toBe(false));
    await u.click(start);
    await u.type(await screen.findByPlaceholderText("What do you love baking?"), "Lamingtons");
    await u.click(screen.getByRole("button", { name: "Save and add items later" }));
    await screen.findByText(/Saved\. Add your first item when you're ready\./);
    expect(await screen.findByText("No items yet")).toBeTruthy();
    expect(screen.getByText("Check your state and council rules before you start selling.")).toBeTruthy();
    expect(fake.db.profiles.find(p => p.id === fresh.id)).toMatchObject({ name: "Fred", suburb: "Perth", bio: "Lamingtons" });
    expect(fake.db.menu_items.some(m => m.seller_id === fresh.id)).toBe(false);
    await u.click(screen.getAllByRole("button", { name: /Browse/ })[0]);
    await screen.findByText(nearSeller.name);
    expect(screen.queryByText("Fred")).toBeNull();
  }, 20000);

  test("an existing seller with items and no declaration declares once, and their items stay listed (item 23)", async () => {
    const u = await renderSignedIn(nearSeller);
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    const save = await screen.findByRole("button", { name: "Save and continue" });
    expect(save.disabled).toBe(true);
    await u.click(screen.getByRole("checkbox", { name: /checked my state and council rules/ }));
    await u.click(save);
    expect(await screen.findByText("Your Kitchen")).toBeTruthy();
    expect(fake.db.profiles.find(p => p.id === nearSeller.id).council_declared_at).toBeTruthy();
    expect(fake.calls.filter(c => c.table === "rpc:declare_council")).toHaveLength(1);
    expect(screen.queryByText("Next: set up your kitchen and add your first item.")).toBeNull();
    expect(fake.db.menu_items.find(m => m.id === lamington.id).active).toBe(true);
  }, 15000);
});


describe("account deletion (hotfix)", () => {
  const openSettings = async u => {
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: /Settings/ }));
  };

  test("records a request in the app and shows no email address", async () => {
    const u = await renderSignedIn();
    await openSettings(u);
    const btn = await screen.findByRole("button", { name: "Request account deletion" });
    expect(document.body.textContent).not.toMatch(/cannot be undone/i);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await u.click(btn);
    expect(confirm.mock.calls[0][0]).not.toMatch(/cannot be undone/i);
    expect(await screen.findByText(/Request received — we'll delete your account within 30 days/)).toBeTruthy();
    expect(fake.db.account_deletion_requests).toEqual([expect.objectContaining({ user_id: buyer.id })]);
    expect(document.body.textContent).not.toMatch(/support@|homebaked\.com/i);
  }, 15000);

  // Batch 28-37, item 3: the request shows next to the button, with its dates, and can be cancelled.
  test("after a request, shows the request and deletion dates next to the button and alerts the owner", async () => {
    const u = await renderSignedIn();
    await openSettings(u);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await u.click(await screen.findByRole("button", { name: "Request account deletion" }));
    const status = await screen.findByText(/^Deletion requested on/);
    const at = new Date(fake.db.account_deletion_requests[0].requested_at);
    const day = d => d.toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });
    expect(status.textContent).toBe(`Deletion requested on ${day(at)}. We'll delete your account by ${day(new Date(at.getTime() + 30 * 864e5))}.`);
    expect(screen.queryByRole("button", { name: "Request account deletion" })).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel request" })).toBeTruthy();
    // Owner alert: only the event goes to the function, no address.
    expect(fake.client.functions.invoke).toHaveBeenCalledWith("send-notification", { body: { type: "account_deletion" } });
  }, 15000);

  test("an existing request shows on load and can be cancelled", async () => {
    seed({ account_deletion_requests: [{ user_id: buyer.id, requested_at: "2026-12-01T02:00:00.000Z" }] });
    const u = await renderSignedIn();
    await openSettings(u);
    expect((await screen.findByText(/^Deletion requested on/)).textContent).toBe("Deletion requested on 1 December 2026. We'll delete your account by 31 December 2026.");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await u.click(screen.getByRole("button", { name: "Cancel request" }));
    expect(confirm.mock.calls.at(-1)[0]).toMatch(/Cancel your account deletion request/);
    await screen.findByText(/Deletion request cancelled/);
    expect(fake.db.account_deletion_requests).toEqual([]);
    expect(screen.queryByText(/^Deletion requested on/)).toBeNull();
    expect(fake.client.functions.invoke).toHaveBeenCalledWith("send-notification", { body: { type: "account_deletion_cancelled" } });
    expect(await screen.findByRole("button", { name: "Request account deletion" })).toBeTruthy();
  }, 15000);

  test("a failed cancel keeps the request on screen", async () => {
    seed({ account_deletion_requests: [{ user_id: buyer.id, requested_at: "2026-12-01T02:00:00.000Z" }] });
    const u = await renderSignedIn();
    await openSettings(u);
    await screen.findByText(/^Deletion requested on/);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const rpc = fake.client.rpc.getMockImplementation();
    fake.client.rpc.mockImplementation((name, args) => name === "cancel_account_deletion" ? Promise.resolve({ data: null, error: { message: "nope" } }) : rpc(name, args));
    await u.click(screen.getByRole("button", { name: "Cancel request" }));
    await screen.findByText(/Couldn't cancel your request/);
    expect(screen.getByText(/^Deletion requested on/)).toBeTruthy();
    expect(fake.db.account_deletion_requests).toHaveLength(1);
  }, 15000);

  test("a request refused for too many cancellations says to try tomorrow", async () => {
    const u = await renderSignedIn();
    await openSettings(u);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const rpc = fake.client.rpc.getMockImplementation();
    fake.client.rpc.mockImplementation((name, args) => name === "request_account_deletion" ? Promise.resolve({ data: null, error: { code: "54000", message: "too many requests, try again tomorrow" } }) : rpc(name, args));
    await u.click(await screen.findByRole("button", { name: "Request account deletion" }));
    await screen.findByText(/Too many requests today — please try again tomorrow/);
    expect(screen.queryByText(/^Deletion requested on/)).toBeNull();
  }, 15000);

  test("cancelling the confirmation records nothing", async () => {
    const u = await renderSignedIn();
    await openSettings(u);
    vi.spyOn(window, "confirm").mockReturnValue(false);
    await u.click(await screen.findByRole("button", { name: "Request account deletion" }));
    expect(fake.db.account_deletion_requests).toBeUndefined();
  }, 15000);
});

describe("sign out (QA)", () => {
  // QA, found testing dev 70f7ac1: Account reads session.user.email while rendering, and Sign Out
  // clears the session (SIGNED_OUT fires inside signOut) before handleLogout moves to Browse.
  test("signing out from Account > Settings on a phone lands on the landing page", async () => {
    const u = await renderSignedIn(buyer);
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: /Settings/ }));
    await u.click(await screen.findByRole("button", { name: /Sign Out/ }));
    expect(await screen.findByPlaceholderText("Enter your suburb...")).toBeTruthy();
  }, 15000);

  // Was KNOWN BUG (QA), fixed on dev: App leaves account screens when the session ends.
  test("a sign-out from elsewhere (another tab, expired session) while on Account doesn't crash", async () => {
    const u = await renderSignedIn(buyer);
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: /Settings/ }));
    await screen.findByRole("button", { name: /Sign Out/ });
    await act(async () => { await fake.client.auth.signOut(); }); // not via the app: as if from another tab
    await waitFor(() => expect(screen.queryByRole("button", { name: /Sign Out/ })).toBeNull());
  }, 15000);
});

describe("hotfix failure paths (QA)", () => {
  const fresh = { id: "fresh-2", email: "fresh2@test.dev", first_name: "Fay", last_name: "F", name: "Fay F",
    phone: "0400000002", address: "3 Test St, Perth WA 6000", suburb: "Perth", state: "WA", postcode: "6000" };
  const denied = { data: null, error: { code: "42501", message: "permission denied" } };
  // A write that fails: awaitable, and chainable through .eq() and .select().
  const failing = () => { const b = { eq: () => b, select: () => b, then: (res, rej) => Promise.resolve(denied).then(res, rej) }; return b; };
  // Makes the next writes to `table` (insert or update, as named) fail like a refused grant.
  function failWrites(table, ops) {
    const from = fake.client.from;
    fake.client.from = t => {
      const b = from(t);
      if (t !== table) return b;
      for (const op of ops) b[op] = () => failing();
      return b;
    };
  }
  async function toGoLive(u) {
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    await u.click(await screen.findByRole("checkbox", { name: /checked my state and council rules/ }));
    const start = await screen.findByRole("button", { name: "Get Started" });
    await waitFor(() => expect(start.disabled).toBe(false));
    await u.click(start);
    await u.click(await screen.findByRole("button", { name: /Add First Item/ }));
    await u.type(screen.getByPlaceholderText("e.g. Lemon Drizzle Cake"), "Anzac Biscuits");
    await u.type(screen.getByPlaceholderText("$"), "5");
    expect(screen.queryByRole("checkbox")).toBeNull(); // declared at the gate (item 34)
    const goLive = screen.getByRole("button", { name: "Go Live!" });
    expect(goLive.disabled).toBe(false);
    return goLive;
  }

  test("Go Live stops if the profile save fails: no item, no \"You're live\" (item 23)", async () => {
    seed({ profiles: [buyer, nearSeller, farSeller, fresh] });
    const u = await renderSignedIn(fresh);
    const goLive = await toGoLive(u);
    failWrites("profiles", ["update", "insert"]);
    await u.click(goLive);
    await screen.findByText(/Error saving/);
    expect(screen.queryByText(/You're live/)).toBeNull();
    expect(fake.db.menu_items.some(m => m.seller_id === fresh.id)).toBe(false);
  }, 20000);

  // QA, dev c6849d5: "Save and add items later" must not leave About You if the profile save fails.
  test("Save and add items later stays on About You if the profile save fails", async () => {
    seed({ profiles: [buyer, nearSeller, farSeller, fresh] });
    const u = await renderSignedIn(fresh);
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    await u.click(await screen.findByRole("checkbox", { name: /checked my state and council rules/ }));
    const start = await screen.findByRole("button", { name: "Get Started" });
    await waitFor(() => expect(start.disabled).toBe(false));
    await u.click(start);
    const later = await screen.findByRole("button", { name: "Save and add items later" });
    failWrites("profiles", ["update", "insert"]);
    await u.click(later);
    await screen.findByText(/Error saving/);
    expect(screen.queryByText(/Add your first item when you're ready/)).toBeNull();
    expect(screen.getByText("About You")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save and add items later" }).disabled).toBe(false);
  }, 20000);

  // Was KNOWN BUG (item 23): Go Live checked saveProfile's result but not addMenuItem's, so a
  // failed first item still showed "You're live! 🎉". It now stops when addMenuItem fails.
  test("Go Live says nothing about going live if the first item fails to save", async () => {
    seed({ profiles: [buyer, nearSeller, farSeller, fresh] });
    const u = await renderSignedIn(fresh);
    const goLive = await toGoLive(u);
    failWrites("menu_items", ["insert"]);
    await u.click(goLive);
    await waitFor(() => expect(fake.writes("profiles", "update").some(c => c.payload?.name === "Fay")).toBe(true));
    await new Promise(r => setTimeout(r, 300)); // let Go Live finish
    expect(fake.db.menu_items.some(m => m.seller_id === fresh.id)).toBe(false);
    expect(screen.queryByText(/You're live/)).toBeNull();
  }, 20000);

  test("an existing seller whose declaration fails to save stays on the declaration step (item 23)", async () => {
    const u = await renderSignedIn(nearSeller);
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    await u.click(await screen.findByRole("checkbox", { name: /checked my state and council rules/ }));
    const save = screen.getByRole("button", { name: "Save and continue" });
    await waitFor(() => expect(save.disabled).toBe(false));
    const rpc = fake.client.rpc.getMockImplementation();
    fake.client.rpc.mockImplementation((name, args) => name === "declare_council" ? failing() : rpc(name, args));
    await u.click(save);
    await screen.findByText(/Couldn't save — please try again/);
    expect(screen.queryByText("Your Kitchen")).toBeNull();
    expect(screen.getByRole("button", { name: "Save and continue" })).toBeTruthy();
    expect(fake.db.profiles.find(p => p.id === nearSeller.id).council_declared_at).toBeFalsy();
  }, 15000);

  test("a declared seller goes straight to Your Kitchen (item 23)", async () => {
    seed({ profiles: [buyer, { ...nearSeller, council_declared_at: "2026-12-01T00:00:00Z" }, farSeller] });
    const u = await renderSignedIn(nearSeller);
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    expect(await screen.findByText("Your Kitchen")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save and continue" })).toBeNull();
  }, 15000);

  test("a failed deletion request shows an error, not \"Request received\" (item 24)", async () => {
    const u = await renderSignedIn();
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: /Settings/ }));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const rpc = fake.client.rpc.getMockImplementation();
    fake.client.rpc.mockImplementation((name, args) => name === "request_account_deletion" ? failing() : rpc(name, args));
    await u.click(await screen.findByRole("button", { name: "Request account deletion" }));
    await screen.findByText(/Couldn't send your request — please try again/);
    expect(screen.queryByText(/Request received/)).toBeNull();
    expect(fake.db.account_deletion_requests).toBeUndefined();
  }, 15000);
});

// Batch 2 (backlog items 32-36). Written as known bugs before the fix; all fixed on dev
// (32-35 at 4b01351, 36 at 94c9709).
describe("batch 2", () => {
  const newSeller = { id: "fresh-3", email: "fresh3@test.dev", first_name: "Gina", last_name: "Longsurname", name: "Gina Longsurname",
    phone: "0400000003", address: "4 Test St, Perth WA 6000", suburb: "Perth", state: "WA", postcode: "6000" };
  async function startOnboarding(u) {
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    await u.click(await screen.findByRole("checkbox", { name: /checked my state and council rules/ }));
    const start = await screen.findByRole("button", { name: "Get Started" });
    await waitFor(() => expect(start.disabled).toBe(false));
    await u.click(start);
  }

  // QA, dev 70f7ac1: step 1 answers now live in App so they survive leaving the Sell tab. They (and the
  // step) must not survive a sign-out: the next person on the device must get their own gate and a clean form.
  // Was KNOWN BUG (70f7ac1), fixed on dev: onboarding state resets when the user changes.
  test("after a sign-out mid-onboarding, the next seller gets the council gate and a clean form", async () => {
    const other = { id: "fresh-4", email: "fresh4@test.dev", first_name: "Hana", last_name: "Other", name: "Hana Other",
      phone: "0400000004", address: "5 Test St, Perth WA 6000", suburb: "Perth", state: "WA", postcode: "6000" };
    seed({ profiles: [buyer, nearSeller, farSeller, newSeller, other] });
    const u = await renderSignedIn(newSeller);
    await startOnboarding(u);
    const bio = await screen.findByPlaceholderText("What do you love baking?");
    await u.type(bio, "Gina private bio");
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: /Settings/ }));
    await u.click(await screen.findByRole("button", { name: /Sign Out/ }));
    await act(async () => { fake.signIn({ id: other.id, email: other.email, user_metadata: {} }); fake.emitAuth("SIGNED_IN"); });
    await u.click(await screen.findByRole("button", { name: /Sell/ }));
    expect(await screen.findByText("Before you sell")).toBeTruthy();
    expect(screen.queryByDisplayValue("Gina private bio")).toBeNull();
    expect(screen.queryByDisplayValue("Gina")).toBeNull();
  }, 20000);

  // Was KNOWN BUG (item 34), fixed on dev 4b01351: a new seller declares on "Before you sell", then sees the same
  // checkbox again, already ticked, on the First Item step. Ask once.
  test("a new seller is asked for the council declaration only once (item 34)", async () => {
    seed({ profiles: [buyer, nearSeller, farSeller, newSeller] });
    const u = await renderSignedIn(newSeller);
    await startOnboarding(u);
    await u.click(await screen.findByRole("button", { name: /Add First Item/ }));
    await screen.findByPlaceholderText("e.g. Lemon Drizzle Cake");
    expect(screen.queryByRole("checkbox", { name: /checked my state and council rules/ })).toBeNull();
  }, 20000);

  // QA, dev e45b82b: the room-temperature rule is on the gate checkbox and as a hint linked to Category.
  test("the gate asks for state and council rules and room-temperature foods; Add Item shows the hint on Category (QA)", async () => {
    seed({ profiles: [buyer, nearSeller, farSeller, newSeller] });
    const u = await renderSignedIn(newSeller);
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    expect(await screen.findByText(/Rules differ by state and council\./)).toBeTruthy();
    expect(screen.queryByText(/Australian food law/)).toBeNull();
    expect(screen.queryByText(/shelf-stable/)).toBeNull();
    expect(screen.getByRole("checkbox", { name: /only sell foods that keep at room temperature/ })).toBeTruthy();
    await startOnboarding(u);
    await u.click(await screen.findByRole("button", { name: /Add First Item/ }));
    const cat = await screen.findByRole("combobox", { name: /Category/ }).catch(() => screen.getAllByRole("combobox")[0]);
    expect(cat.getAttribute("aria-describedby")).toBe("item-cat-hint");
    expect(document.getElementById("item-cat-hint").textContent).toMatch(/Only list foods that keep at room temperature/);
  }, 20000);

  // Was KNOWN BUG (item 35), fixed on dev 4b01351: onboarding prefills the public display name with the full name.
  // Buyers see this name, so prefill the first name only.
  test("onboarding prefills the display name with the first name only (item 35)", async () => {
    seed({ profiles: [buyer, nearSeller, farSeller, newSeller] });
    const u = await renderSignedIn(newSeller);
    await startOnboarding(u);
    expect((await screen.findByPlaceholderText("e.g. Sarah")).value).toBe("Gina");
  }, 20000);

  // Item 36: the gate says "local council" once in the text plus the checkbox (fixed at
  // dev 94c9709). Card heading is "Before you start selling" (owner decision A).
  test("the Before you sell gate mentions the local council at most twice (item 36)", async () => {
    seed({ profiles: [buyer, nearSeller, farSeller, newSeller] });
    const u = await renderSignedIn(newSeller);
    await u.click(screen.getByRole("button", { name: /Sell/ }));
    await screen.findByRole("checkbox", { name: /checked my state and council rules/ });
    expect(screen.getByText("Before you start selling")).toBeTruthy();
    expect(screen.queryByText("Council notification")).toBeNull();
    const main = screen.getByText("Before you sell").closest("div").parentElement;
    expect((main.textContent.match(/local council/gi) || []).length).toBeLessThanOrEqual(2);
  }, 15000);

  // Was KNOWN BUG (items 32, 33), fixed on dev 4b01351: after requesting deletion, Settings looks unchanged once the
  // toast fades (2.5 s), and there is no way to withdraw the request. Show the pending state
  // and a Cancel request button (dev has my_account_deletion_request and cancel_account_deletion).
  test("a deletion request stays visible as pending and can be cancelled (items 32, 33)", async () => {
    const u = await renderSignedIn();
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: /Settings/ }));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await u.click(await screen.findByRole("button", { name: "Request account deletion" }));
    await screen.findByText(/Request received/);
    await new Promise(r => setTimeout(r, 3000)); // the toast has gone
    expect(screen.getByText(/Deletion requested/i)).toBeTruthy();
    await u.click(screen.getByRole("button", { name: /Cancel request/i }));
    await waitFor(() => expect(fake.db.account_deletion_requests).toEqual([]));
    expect(await screen.findByRole("button", { name: "Request account deletion" })).toBeTruthy();
  }, 20000);
});

// Batch 2, item 3(d): owner's decision on deleted accounts (9 Dec).
describe("account deletion: hidden shop and deleted users (3d)", () => {
  test("a shop with a pending deletion request is not listed", async () => {
    seed({ profiles: [buyer, nearSeller, { ...farSeller, shop_hidden: true }] });
    await renderSignedIn();
    expect(screen.queryByText("Faraway Bakes")).toBeNull();
  }, 15000);

  test("requesting deletion hides the shop, and the dialog explains open and past orders", async () => {
    const u = await renderSignedIn(nearSeller);
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: /Settings/ }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await u.click(await screen.findByRole("button", { name: "Request account deletion" }));
    await screen.findByText(/^Deletion requested on/);
    const text = confirm.mock.calls[0][0];
    expect(text).toMatch(/Your shop is hidden straight away/);
    expect(text).toMatch(/still finish your open orders/);
    expect(text).toMatch(/cancelled when we delete your account/);
    expect(text).toMatch(/"Deleted user"/);
    expect(fake.db.profiles.find(p => p.id === nearSeller.id).shop_hidden).toBe(true);
  }, 15000);

  test("an order whose buyer deleted their account shows \"Deleted user\" and can't be messaged", async () => {
    const gone = { id: "sale-gone", buyer_id: null, seller_id: nearSeller.id, method: "pickup", status: "completed", total: 6,
      created_at: new Date().toISOString(), order_items: [{ quantity: 1, item_name: "Lamington" }] };
    seed({ orders: [gone], messages: [{ id: "m-1", order_id: "sale-gone", sender_id: null, receiver_id: nearSeller.id, body: "thanks!", created_at: new Date().toISOString(), read: true }] });
    const u = await renderSignedIn(nearSeller);
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: /Messages/ }));
    await u.click(await screen.findByText("Deleted user"));
    expect(await screen.findByText("Chat with Deleted user")).toBeTruthy();
    expect(screen.getByText("thanks!")).toBeTruthy();
    expect(screen.getByText(/has deleted their account, so you can't message them/)).toBeTruthy();
    expect(screen.queryByPlaceholderText("Type a message...")).toBeNull();
  }, 15000);

  test("a buyer's past order from a deleted seller shows \"Deleted user\" and can't be messaged (QA, D-4)", async () => {
    const past = { id: "buy-gone", buyer_id: buyer.id, seller_id: null, method: "pickup", status: "completed", total: 8,
      created_at: new Date().toISOString(), order_items: [{ quantity: 2, item_name: "I31 Scone", unit_price: 4 }] };
    seed({ orders: [past], messages: [{ id: "m-2", order_id: "buy-gone", sender_id: null, receiver_id: buyer.id, body: "enjoy!", created_at: new Date().toISOString(), read: true }] });
    const u = await renderSignedIn(buyer);
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: /Messages/ }));
    await u.click(await screen.findByText("Deleted user"));
    expect(await screen.findByText("Chat with Deleted user")).toBeTruthy();
    expect(screen.getByText("enjoy!")).toBeTruthy();
    expect(screen.getByText(/has deleted their account, so you can't message them/)).toBeTruthy();
    expect(screen.queryByPlaceholderText("Type a message...")).toBeNull();
  }, 15000);

  test("a message from the HomeBaked team is labelled HomeBaked, not shown as the other person (owner decision A)", async () => {
    const o = { id: "sale-adm", buyer_id: buyer.id, seller_id: nearSeller.id, method: "pickup", status: "cancelled", total: 6,
      created_at: new Date().toISOString(), order_items: [{ quantity: 1, item_name: "Lamington" }] };
    seed({ orders: [o], messages: [{ id: "m-a", order_id: "sale-adm", sender_id: "admin-1", receiver_id: buyer.id, from_admin: true, body: "We've cancelled this order because the kitchen is closed.", created_at: new Date().toISOString(), read: false }] });
    const u = await renderSignedIn(buyer);
    await u.click(screen.getAllByText("Account")[0]);
    await u.click(await screen.findByRole("button", { name: /Messages/ }));
    await u.click(await screen.findByText(/^Order #sale-adm/));
    const body = await screen.findByText("We've cancelled this order because the kitchen is closed.");
    expect(within(body.parentElement).getByText("HomeBaked")).toBeTruthy();
  }, 15000);
});

describe("pause orders (owner request)", () => {
  const PAUSED_MSG = "This kitchen is not currently accepting orders";

  test("a seller pauses and resumes orders from their kitchen page", async () => {
    const seller = { ...nearSeller, council_declared_at: "2026-12-01T00:00:00Z" };
    seed({ profiles: [buyer, seller, farSeller] });
    const u = await renderSignedIn(seller);
    await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
    // Product P2 (b): a plain button whose label is the action, no pressed state, at least 44px tall.
    const btn = await screen.findByRole("button", { name: /^Pause orders/ });
    expect(btn.getAttribute("role")).toBeNull();
    expect(btn.hasAttribute("aria-pressed")).toBe(false);
    expect(btn.style.minHeight).toBe("44px");
    expect(screen.getByText("Taking orders")).toBeTruthy();
    await u.click(btn);
    await screen.findByText("Orders paused", { selector: "h2" });
    expect(fake.db.profiles.find(p => p.id === seller.id).orders_paused).toBe(true);
    expect(screen.queryByRole("button", { name: /^Pause orders/ })).toBeNull();
    const pressed = screen.getByRole("button", { name: /^Resume orders/ });
    expect(pressed.hasAttribute("aria-pressed")).toBe(false);
    expect(screen.getByText(/Buyers see "This kitchen is not currently accepting orders"/)).toBeTruthy();
    await u.click(pressed);
    await screen.findByText("Taking orders");
    expect(fake.db.profiles.find(p => p.id === seller.id).orders_paused).toBe(false);
  }, 20000);

  // Luxe Block 3: encourage photos, never require them.
  describe("seller photos (Block 3)", () => {
    const seller = () => ({ ...nearSeller, council_declared_at: "2026-12-01T00:00:00Z", shop_image_url: null });
    test("the checklist shows what's missing and hides once both are done", async () => {
      seed({ profiles: [buyer, seller(), farSeller] });
      const u = await renderSignedIn(seller());
      await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
      const card = await screen.findByRole("region", { name: "Make your shop stand out" });
      expect(within(card).getByText(/Item photos: \d+ of \d+/)).toBeTruthy();
      const add = within(card).getByRole("button", { name: "Add cover photo" });
      expect(add.style.minHeight).toBe("44px");
      expect(add.style.backgroundColor).not.toBe("rgb(194, 65, 12)");
      await u.click(add);
      await screen.findByText("Customize Kitchen");
      const cover = screen.getByRole("button", { name: /Add cover photo/ });
      expect(cover.tagName).toBe("BUTTON");
      expect(document.activeElement).toBe(cover);
      expect(screen.getByText(/A landscape photo of your bakes or kitchen works best/)).toBeTruthy();
    }, 20000);

    test("no checklist when the cover and every item have photos", async () => {
      const done = { ...seller(), shop_image_url: "https://cdn.test/shop-icons/seller-near.jpg" };
      seed({ profiles: [buyer, done, farSeller], menu_items: [{ ...lamington, image_url: "https://cdn.test/a.jpg" }, { ...scones, image_url: "https://cdn.test/b.jpg" }] });
      const u = await renderSignedIn(done);
      await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
      await screen.findByText("Taking orders");
      expect(screen.queryByRole("region", { name: "Make your shop stand out" })).toBeNull();
    }, 20000);

    test("Add on item photos opens the first item without a photo, and saving an edit works", async () => {
      seed({ profiles: [buyer, seller(), farSeller] });
      const u = await renderSignedIn(seller());
      await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
      const card = await screen.findByRole("region", { name: "Make your shop stand out" });
      const first = fake.db.menu_items.filter(m => m.seller_id === "seller-near" && m.active !== false && !m.image_url)[0];
      await u.click(within(card).getByRole("button", { name: new RegExp(`Add a photo to`) }));
      await screen.findByText("Edit Item");
      const upload = screen.getByRole("button", { name: /Tap to upload/ });
      expect(upload.tagName).toBe("BUTTON");
      expect(upload.style.width).toBe("96px");
      expect(screen.getByText("Items with a photo stand out. No photo? We'll show the food icon.")).toBeTruthy();
      const name = screen.getByPlaceholderText("e.g. Lemon Drizzle Cake");
      expect(name.value).toBe(first.name);
      await u.clear(name); await u.type(name, "Renamed bake");
      await u.click(screen.getByRole("button", { name: "Save Changes" }));
      await screen.findByText("Taking orders");
      expect(fake.db.menu_items.find(m => m.id === first.id).name).toBe("Renamed bake");
    }, 20000);

    test("Photo tips opens a dialog that Escape closes", async () => {
      seed({ profiles: [buyer, seller(), farSeller] });
      const u = await renderSignedIn(seller());
      await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
      await u.click(await screen.findByRole("button", { name: /^Edit$/ }));
      await u.click(screen.getByRole("button", { name: "Photo tips" }));
      const dlg = screen.getByRole("dialog", { name: "Photo tips" });
      expect(within(dlg).getByText("Your own bakes only: no stock or internet photos.")).toBeTruthy();
      const close = within(dlg).getByRole("button", { name: "Close" });
      expect(close.style.width).toBe("44px");
      await u.keyboard("{Escape}");
      expect(screen.queryByRole("dialog", { name: "Photo tips" })).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Photo tips" }));
      expect(screen.getByText("Shop icon")).toBeTruthy();
    }, 20000);

    test("a cover photo shows Change and Remove; Remove clears it", async () => {
      const has = { ...seller(), shop_image_url: "https://cdn.test/storage/v1/object/public/shop-images/shop-icons/seller-near.jpg" };
      seed({ profiles: [buyer, has, farSeller] });
      const u = await renderSignedIn(has);
      await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
      await u.click(await screen.findByRole("button", { name: /^Edit$/ }));
      expect(screen.getByRole("button", { name: "Change cover photo" }).style.minHeight).toBe("44px");
      await u.click(screen.getByRole("button", { name: "Remove cover photo" }));
      await screen.findByRole("button", { name: /Add cover photo/ });
      expect(fake.db.profiles.find(p => p.id === "seller-near").shop_image_url).toBeNull();
    }, 20000);
  });

  // QA, dev f840f7c: a failed save must not show the kitchen as paused.
  test("if pausing fails to save, the kitchen stays open and the seller sees an error (QA)", async () => {
    const seller = { ...nearSeller, council_declared_at: "2026-12-01T00:00:00Z" };
    seed({ profiles: [buyer, seller, farSeller] });
    const u = await renderSignedIn(seller);
    await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
    const sw = await screen.findByRole("button", { name: /^Pause orders/ });
    const from = fake.client.from;
    fake.client.from = t => { const b = from(t); if (t === "profiles") b.update = () => ({ eq: async () => ({ error: { message: "network" } }) }); return b; };
    await u.click(sw);
    await screen.findByText(/Couldn't save — please try again/);
    fake.client.from = from;
    expect(screen.getByText("Taking orders")).toBeTruthy();
    const again = screen.getByRole("button", { name: /^Pause orders/ });
    expect(again.disabled).toBe(false);
    expect(fake.db.profiles.find(p => p.id === seller.id).orders_paused).toBeFalsy();
  }, 20000);

  test("buyers see a paused kitchen's message, a Browse label and no way to add its items", async () => {
    seed({ profiles: [buyer, { ...nearSeller, orders_paused: true }, farSeller] });
    const u = await renderSignedIn();
    expect(screen.getByText("Not taking orders")).toBeTruthy();
    await u.click(screen.getByText("Nell's Kitchen"));
    expect(await screen.findByText(PAUSED_MSG)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    await u.click(screen.getByText("Lamington"));
    expect(screen.queryByRole("button", { name: /Add to Order/ })).toBeNull();
    expect(screen.getAllByText(PAUSED_MSG).length).toBeGreaterThanOrEqual(2);
  }, 20000);

  test("a kitchen that pauses after its items went in the cart is named, its items can be removed, and the rest still orders", async () => {
    const second = { ...nearSeller, id: "seller-2", name: "Second Oven", email: "s2@test.dev", created_at: "2026-01-03" };
    const brownie = { id: "item-3", seller_id: "seller-2", name: "Brownie", category: "Slices", price: 5, emoji: "🍫", active: true, allergens: [] };
    seed({ profiles: [buyer, nearSeller, second, farSeller], menu_items: [lamington, scones, brownie] });
    const u = await renderSignedIn();
    for (const [baker, item] of [["Nell's Kitchen", "Lamington"], ["Second Oven", "Brownie"]]) {
      await u.click(screen.getByText(baker));
      await u.click(await screen.findByRole("button", { name: "Add" }));
      await waitFor(() => expect(screen.queryByText(new RegExp(`Added ${item}`))).toBeNull(), { timeout: 3000 });
      await u.click(screen.getAllByRole("button", { name: /Browse/ })[0]);
      await screen.findByText("Second Oven");
    }
    fake.db.profiles.find(p => p.id === nearSeller.id).orders_paused = true; // Nell pauses meanwhile
    await u.click(screen.getByRole("button", { name: /Order \(2\)/ }));
    // Opening the cart re-checks each kitchen: Nell's is named and its item is marked.
    expect(await screen.findByRole("button", { name: "Remove Nell's Kitchen items" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Nell's Kitchen is not currently accepting orders.");
    expect(screen.getByText(/· Not taking orders/)).toBeTruthy();
    // Checkout names the kitchen and places nothing.
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order/ }));
    expect(await screen.findByText(/Nell's Kitchen is not currently accepting orders\. Remove its items to order the rest\./)).toBeTruthy();
    expect(fake.db.orders).toHaveLength(0);
    // Removing Nell's items lets the rest of the cart through.
    await u.click(screen.getByRole("button", { name: "Remove Nell's Kitchen items" }));
    expect(screen.queryByRole("button", { name: "Remove Nell's Kitchen items" })).toBeNull();
    expect(screen.queryByText(/· Not taking orders/)).toBeNull();
    expect(screen.queryByText("Lamington")).toBeNull();
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order · \$5\.00/ }));
    expect(await screen.findByText("Order Placed")).toBeTruthy();
    expect(fake.db.orders).toEqual([expect.objectContaining({ seller_id: "seller-2", total: 5 })]);
  }, 30000);

  test("Browse lists paused kitchens after the others", async () => {
    const second = { ...nearSeller, id: "seller-2", name: "Second Oven", email: "s2@test.dev", created_at: "2026-01-03", lat: nearSeller.lat + 0.01 };
    const brownie = { id: "item-3", seller_id: "seller-2", name: "Brownie", category: "Slices", price: 5, emoji: "🍫", active: true, allergens: [] };
    seed({ profiles: [buyer, { ...nearSeller, orders_paused: true }, second, farSeller], menu_items: [lamington, scones, brownie] });
    await renderSignedIn();
    const nell = screen.getByText("Nell's Kitchen"), oven = screen.getByText("Second Oven");
    expect(oven.compareDocumentPosition(nell) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }, 20000);
});

describe("order timing + notes (owner spec)", () => {
  const second = { ...nearSeller, id: "seller-2", name: "Second Oven", email: "s2@test.dev", created_at: "2026-01-03" };
  const brownie = { id: "item-3", seller_id: "seller-2", name: "Brownie", category: "Slices", price: 5, emoji: "🍫", active: true, allergens: [] };

  test("a 2-kitchen cart is blocked until both kitchens have a date and time; notes and dates reach the order and confirmation", async () => {
    seed({ profiles: [buyer, nearSeller, second, farSeller], menu_items: [lamington, scones, brownie] });
    const u = await renderSignedIn();
    for (const [baker, item] of [["Nell's Kitchen", "Lamington"], ["Second Oven", "Brownie"]]) {
      await u.click(screen.getByText(baker));
      await u.click(await screen.findByRole("button", { name: "Add" }));
      await waitFor(() => expect(screen.queryByText(new RegExp(`Added ${item}`))).toBeNull(), { timeout: 3000 });
      await u.click(screen.getAllByRole("button", { name: /Browse/ })[0]);
      await screen.findByText("Second Oven");
    }
    await u.click(screen.getByRole("button", { name: /Order \(2\)/ }));
    const place = () => screen.getByRole("button", { name: /Place Order/ });
    expect(place().disabled).toBe(true);
    expect(screen.getByText("Choose a date and time for Nell's Kitchen and Second Oven")).toBeTruthy();
    const [nellDates, ovenDates] = screen.getAllByRole("radiogroup", { name: "Date" });
    const [nellTimes] = screen.getAllByRole("radiogroup", { name: "Time" });
    await u.click(within(nellDates).getAllByRole("radio")[0]);
    await u.click(within(nellTimes).getAllByRole("radio")[0]);
    expect(place().disabled).toBe(true);
    expect(screen.getByText("Choose a date and time for Second Oven")).toBeTruthy();
    await u.type(screen.getByLabelText("Notes for Second Oven (optional)"), "Happy birthday Sam");
    expect(screen.getByText("18/300")).toBeTruthy();
    const ovenDate = within(ovenDates).getAllByRole("radio")[0];
    await u.click(ovenDate);
    const ovenTime = within(screen.getAllByRole("radiogroup", { name: "Time" })[1]).getAllByRole("radio").at(-1);
    await u.click(ovenTime);
    expect(place().disabled).toBe(false);
    expect(screen.queryByText(/Choose a date and time/)).toBeNull();
    await u.click(place());
    expect(await screen.findByText("Order Placed")).toBeTruthy();
    const [call] = fake.writes("rpc:place_order");
    expect(Object.keys(call.payload.fulfil).sort()).toEqual(["seller-2", "seller-near"]);
    expect(call.payload.fulfil["seller-2"]).toEqual({ date: expect.any(String), window: "evening", notes: "Happy birthday Sam" });
    const oven = fake.db.orders.find(o => o.seller_id === "seller-2");
    expect(oven).toEqual(expect.objectContaining({ fulfil_window: "evening", notes: "Happy birthday Sam" }));
    expect(screen.getByText(new RegExp(`^Pickup ${ovenDate.textContent}, Evening \\(5–8\\)$`))).toBeTruthy();
    expect(screen.getByText("Notes: Happy birthday Sam")).toBeTruthy();
  }, 30000);

  test("only valid days can be picked, and the shop shows the kitchen's notice and baking days", async () => {
    const strict = { ...nearSeller, notice_days: 2, bake_days: [2, 3, 4, 5, 6] };
    seed({ profiles: [buyer, strict, farSeller] });
    const u = await renderSignedIn();
    await u.click(screen.getByText("Nell's Kitchen"));
    expect(await screen.findByText("Needs 2 days' notice · Bakes Tue–Sat")).toBeTruthy();
    await u.click(await screen.findByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.queryByText(/Added Lamington/)).toBeNull(), { timeout: 3000 });
    await u.click(screen.getByRole("button", { name: /Order \(1\)/ }));
    await u.click(screen.getByRole("button", { name: "More dates" }));
    const labels = within(screen.getByRole("radiogroup", { name: "Date" })).getAllByRole("radio").map(r => r.textContent);
    expect(labels.length).toBeGreaterThan(5);
    expect(labels.every(l => /^(Tue|Wed|Thu|Fri|Sat) \d+ \w+$/.test(l))).toBe(true);
    // Every chip is a 44px target.
    expect(within(screen.getByRole("radiogroup", { name: "Date" })).getAllByRole("radio").every(r => r.style.minHeight === "44px")).toBe(true);
  }, 20000);

  test("a sold-out item shows a Sold out badge, has no + Add, and stays visible", async () => {
    seed({ menu_items: [{ ...lamington, sold_out: true }, { ...lamington, id: "item-9", name: "Jam Drops", price: 3 }, scones] });
    const u = await renderSignedIn();
    await u.click(screen.getByText("Nell's Kitchen"));
    expect(await screen.findByText("Lamington")).toBeTruthy();
    expect(screen.getAllByText("Sold out")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Add" })).toHaveLength(1); // only Jam Drops
    await u.click(screen.getByText("Lamington"));
    const sheet = await screen.findByRole("dialog", { name: "Lamington" });
    expect(within(sheet).queryByRole("button", { name: /Add to Order/ })).toBeNull();
    expect(within(sheet).getByText("Sold out")).toBeTruthy();
  }, 20000);

  test("a seller sets notice, baking days (one must stay on) and marks an item sold out", async () => {
    const seller = { ...nearSeller, council_declared_at: "2026-12-01T00:00:00Z", bake_days: [3] };
    seed({ profiles: [buyer, seller, farSeller] });
    const u = await renderSignedIn(seller);
    await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
    expect(await screen.findByText("Ordering times")).toBeTruthy();
    expect(screen.getByText("Changes apply to new orders only.")).toBeTruthy();
    await u.click(screen.getByRole("radio", { name: "2 days" }));
    await waitFor(() => expect(fake.db.profiles.find(p => p.id === seller.id).notice_days).toBe(2));
    expect(screen.getByRole("radio", { name: "2 days" }).getAttribute("aria-checked")).toBe("true");
    // Wednesday is the only day on: turning it off is refused.
    await u.click(screen.getByRole("button", { name: "Wednesday" }));
    expect(await screen.findByText(/At least one baking day must stay on/)).toBeTruthy();
    expect(fake.db.profiles.find(p => p.id === seller.id).bake_days).toEqual([3]);
    await u.click(screen.getByRole("button", { name: "Friday" }));
    await waitFor(() => expect(fake.db.profiles.find(p => p.id === seller.id).bake_days).toEqual([3, 5]));
    const sw = await screen.findByRole("switch", { name: "Lamington sold out" });
    await u.click(sw);
    await waitFor(() => expect(fake.db.menu_items.find(m => m.id === "item-1").sold_out).toBe(true));
  }, 20000);

  test("seller order cards show the date and window, soonest first, with a Due badge and the notes", async () => {
    const seller = { ...nearSeller, council_declared_at: "2026-12-01T00:00:00Z" };
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" }).format(new Date());
    const order = (id, date, window, notes = "") => ({ id, buyer_id: buyer.id, seller_id: seller.id, method: "pickup", delivery_address: "", status: "confirmed",
      total: 6, notes, created_at: "2026-12-01T00:00:00Z", fulfil_date: date, fulfil_window: window });
    seed({ profiles: [buyer, seller, farSeller], orders: [order("ord-late", "2030-01-10", "morning"), order("ord-today", today, "evening", "Gate code 1234")] });
    const u = await renderSignedIn(seller);
    await u.click(screen.getAllByRole("button", { name: /Account/ })[0]);
    await u.click(await screen.findByRole("button", { name: /Selling/ }));
    const lines = await screen.findAllByText(/^Pickup \w{3} \d+ \w{3}, /);
    expect(lines[0].textContent).toMatch(/Evening \(5–8\)$/); // today's order first
    expect(screen.getByText("Due today")).toBeTruthy();
    expect(screen.getByText("Gate code 1234")).toBeTruthy();
  }, 20000);
});

describe("look quick wins (Product, 18 Dec)", () => {
  test("allergens read as one Contains line on the card and in the item sheet", async () => {
    seed({ menu_items: [{ ...lamington, allergens: ["Gluten", "Eggs", "Dairy"] }, scones] });
    const u = await renderSignedIn();
    await u.click(screen.getByText("Nell's Kitchen"));
    const line = await screen.findByText((_, el) => el.tagName === "P" && el.textContent === "Contains: gluten, eggs, dairy");
    expect(line.querySelector("strong").textContent).toBe("Contains:");
    expect(screen.queryByText(/⚠/)).toBeNull();
    await u.click(screen.getByText("Lamington"));
    expect(screen.getAllByText((_, el) => el.tagName === "P" && el.textContent === "Contains: gluten, eggs, dairy")).toHaveLength(2);
  }, 20000);

  test("the shop page shows the cuisine flag after the badges, like Browse (Product P2)", async () => {
    const { CUISINES } = await import("./theme.js");
    const c = CUISINES[0];
    seed({ profiles: [buyer, { ...nearSeller, cuisine: c.name, completed_orders: 12 }, farSeller] });
    const u = await renderSignedIn();
    expect(screen.getByRole("img", { name: c.name })).toBeTruthy();
    await u.click(screen.getByText("Nell's Kitchen"));
    expect(await screen.findByText("Silver baker")).toBeTruthy();
    expect(screen.getByRole("img", { name: c.name }).textContent).toBe(c.flag);
  }, 20000);

  test("photo clean-up ignores photos that aren't in our storage (e.g. stock images)", async () => {
    const { storagePath } = await import("./lib/images.js");
    expect(storagePath("https://images.unsplash.com/photo-123?w=800", "menu-images")).toBeNull();
  });

  test("the shop name shows once, and Add is an outlined button", async () => {
    const u = await renderSignedIn();
    await u.click(screen.getByText("Nell's Kitchen"));
    const add = await screen.findByRole("button", { name: "Add" });
    expect(add.style.background).toBe("transparent");
    expect(add.style.border).toMatch(/1.5px solid/);
    expect(screen.getAllByText("Nell's Kitchen")).toHaveLength(1);
    // Product P2: the Back button has a 44 px tap area.
    const backBtn = screen.getByRole("button", { name: "Back" });
    expect([backBtn.style.width, backBtn.style.height]).toEqual(["44px", "44px"]);
    // Product P2: the item sheet's Close and "+ Add to Order" are 44 px too.
    await u.click(screen.getByText("Lamington"));
    const close = await screen.findByRole("button", { name: "Close" });
    expect([close.style.width, close.style.height]).toEqual(["44px", "44px"]);
    expect(screen.getByRole("button", { name: /\+ Add to Order/ }).style.minHeight).toBe("44px");
  }, 20000);
});

describe("baker badges (preview from the database)", () => {
  test("a kitchen's tier and Verified badge show on its Browse card and shop page", async () => {
    seed({ profiles: [buyer, { ...nearSeller, completed_orders: 120, verified: true }, farSeller] });
    const u = await renderSignedIn();
    // Browse: icons only, named for screen readers.
    expect(await screen.findByRole("button", { name: "Gold baker: what does this mean?" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Verified: what does this mean?" })).toBeTruthy();
    expect(screen.queryByText("Gold baker")).toBeNull();
    await u.click(screen.getByText("Nell's Kitchen"));
    // Shop page: full text pills.
    expect(await screen.findAllByText("Gold baker")).toHaveLength(1);
    expect(screen.getByText("Verified")).toBeTruthy();
  }, 20000);

  test("tapping a badge says what it means, without opening the shop", async () => {
    seed({ profiles: [buyer, { ...nearSeller, completed_orders: 120, verified: true }, farSeller] });
    const u = await renderSignedIn();
    const gold = await screen.findByRole("button", { name: "Gold baker: what does this mean?" });
    expect(gold.getAttribute("aria-expanded")).toBe("false");
    await u.click(gold);
    expect(gold.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("This kitchen has completed 100+ orders on HomeBaked.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull(); // still on Browse
    await u.click(screen.getByRole("button", { name: "Verified: what does this mean?" }));
    expect(screen.getByText("HomeBaked has seen this baker's council registration or notification. We don't inspect kitchens.")).toBeTruthy();
    expect(screen.queryByText(/completed 100\+ orders/)).toBeNull();
    await u.keyboard("{Escape}");
    expect(screen.queryByText(/council registration/)).toBeNull();
  }, 20000);

  test("a kitchen with no completed orders shows no tier badge", async () => {
    seed();
    await renderSignedIn();
    expect(screen.queryByRole("button", { name: /^(Bronze|Silver|Gold|Diamond) baker$/ })).toBeNull();
  }, 20000);
});

describe("accessibility batch (A-series)", () => {
  test("the shop item sheet closes on Esc (Product P2)", async () => {
    const u = await renderSignedIn();
    await u.click(screen.getByText("Nell's Kitchen"));
    await u.click(await screen.findByText("Lamington"));
    expect(await screen.findByRole("dialog", { name: "Lamington" })).toBeTruthy();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Lamington" })).toBeNull());
  }, 20000);


  test("email notification toggles are real, named switches that save", async () => {
    const u = await renderSignedIn();
    await u.click(screen.getAllByRole("button", { name: /Account/ })[0]);
    await u.click(await screen.findByRole("button", { name: /Settings/ }));
    const sw = await screen.findByRole("switch", { name: /New messages/ });
    const before = sw.checked;
    await u.click(sw);
    await waitFor(() => expect(fake.writes("notification_prefs", "update").length).toBeGreaterThan(0));
    expect(sw.checked).toBe(!before);
  }, 20000);

  test("Suburb is a labelled picker and the back button has a name", async () => {
    const u = await renderSignedIn();
    await u.click(screen.getAllByRole("button", { name: /Account/ })[0]);
    await u.click(await screen.findByRole("button", { name: /Settings/ }));
    await u.click(screen.getByRole("button", { name: "Back" })); // the named back button works
    await u.click(await screen.findByRole("button", { name: /^\s*Profile$/ }));
    expect((await screen.findByLabelText("Suburb *")).getAttribute("role")).toBe("combobox");
  }, 20000);
});

describe("completion date (Security T-1)", () => {
  test("Completed is offered only from the due date, and the server's reason is shown", async () => {
    const seller = { ...nearSeller, council_declared_at: "2026-12-01T00:00:00Z" };
    const today = todayIn(stateTimezone("WA"));
    const later = addDays(today, 3);
    const orders = [
      { id: "o-later", buyer_id: buyer.id, seller_id: seller.id, status: "confirmed", method: "pickup", total: 6, fulfil_date: later, fulfil_window: "morning", created_at: "2026-12-01T00:00:00Z", order_items: [] },
      { id: "o-today", buyer_id: buyer.id, seller_id: seller.id, status: "confirmed", method: "pickup", total: 6, fulfil_date: today, fulfil_window: "morning", created_at: "2026-12-01T00:00:00Z", order_items: [] },
    ];
    seed({ profiles: [buyer, seller, farSeller], orders });
    const u = await renderSignedIn(seller);
    await u.click(screen.getAllByRole("button", { name: /Account/ })[0]);
    await u.click(await screen.findByRole("button", { name: /Selling/ }));
    expect(await screen.findByText(`You can mark it completed from ${fmtDate(later)}.`)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Complete$/ })).toHaveLength(1);
    // The server refuses an early completion too (fake mirrors 20261214000500).
    const { error } = await fake.client.rpc("set_order_status", { order_id: "o-later", status: "completed" });
    expect(error.message).toBe(`This order is due ${fmtDate(later)}. You can mark it completed from that day.`);
  }, 15000);
});

describe("delivery fee, radius and daily limit (delivery spec)", () => {
  test("a kitchen's own fee is charged once, and the buyer's suburb goes to place_order", async () => {
    seed({ profiles: [buyer, { ...nearSeller, delivery_fee: 6, delivery_radius_km: 10 }, farSeller] });
    const u = await renderSignedIn();
    await u.click(screen.getByText("Nell's Kitchen"));
    expect(await screen.findByText("Delivery $6.00 · within 10 km")).toBeTruthy();
    await u.click(await screen.findByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.queryByText(/Added Lamington/)).toBeNull(), { timeout: 3000 });
    await u.click(screen.getByRole("button", { name: /Order \(1\)/ }));
    await u.click(await screen.findByRole("button", { name: /Delivery \+\$6\.00/ }));
    expect(screen.getByText("Delivering to the Perth area.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change" })).toBeTruthy();
    await fillAddress(u);
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order · \$12\.00/ }));
    expect(await screen.findByText("Order Placed")).toBeTruthy();
    expect(fake.writes("rpc:place_order")[0].payload.delivery).toEqual({ suburb_id: 51230, // the server looks up Perth, WA
      address: { unit: "", number: "9", street: "Oven Rd", postcode: "6000", instructions: "" } });
    expect(screen.queryByText("Delivering to the Perth area.")).toBeNull(); // confirmation screen now
    expect(fake.db.orders[0]).toMatchObject({ total: 12, delivery_fee: 6, delivery_suburb: "Perth" });
  }, 15000);

  test("Change in the cart opens the suburb search and keeps the cart and area", async () => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await u.click(await screen.findByRole("button", { name: /Delivery \+\$8\.50/ }));
    await u.click(screen.getAllByRole("button", { name: "Change" }).at(-1));
    const search = await screen.findByRole("combobox", { name: "Search suburb" });
    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(screen.getByRole("button", { name: "Use current location" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Order \(1\)/ }).length).toBeGreaterThan(0);
    expect(fake.writes("rpc:place_order")).toHaveLength(0);
  }, 15000);

  test("free delivery shows as Free on the shop and in the cart", async () => {
    seed({ profiles: [buyer, { ...nearSeller, delivery_fee: 0 }, farSeller] });
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await u.click(await screen.findByRole("button", { name: /Delivery · Free/ }));
    expect(screen.getByText("Free")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Place Order · \$6\.00/ })).toBeTruthy();
  }, 15000);

  test("a kitchen out of range is named, and Place Order stays off until it's fixed", async () => {
    // About 9 km from Perth, with a 5 km radius.
    seed({ profiles: [buyer, { ...nearSeller, lat: PERTH.lat + 0.08, delivery_radius_km: 5 }, farSeller] });
    const u = await renderSignedIn();
    await u.click(screen.getByText("Nell's Kitchen"));
    expect(await screen.findByText("Doesn't deliver to Perth")).toBeTruthy();
    await u.click(await screen.findByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.queryByText(/Added Lamington/)).toBeNull(), { timeout: 3000 });
    await u.click(screen.getByRole("button", { name: /Order \(1\)/ }));
    await u.click(await screen.findByRole("button", { name: /Delivery/ }));
    expect(screen.getByRole("alert").textContent).toContain("Nell's Kitchen doesn't deliver to Perth (delivers within 5 km). Choose Pickup or remove their items.");
    await pickTimes(u);
    expect(screen.getByRole("button", { name: /Place Order/ }).disabled).toBe(true);
    await u.click(screen.getByRole("button", { name: /Pickup/ }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: /Place Order/ }).disabled).toBe(false);
  }, 15000);

  test("a date that has reached the kitchen's daily limit is not offered", async () => {
    const k = { ...nearSeller, daily_limit: 3 };
    const first = validDates(k)[0];
    const booked = [1, 2, 3].map(i => ({ id: `o-${i}`, buyer_id: "someone", seller_id: k.id, status: "pending", method: "pickup", fulfil_date: first, created_at: "2026-01-01T00:00:00Z", total: 6 }));
    seed({ profiles: [buyer, k, farSeller], orders: booked });
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    const dates = await screen.findByRole("radiogroup", { name: "Date" });
    await waitFor(() => expect(within(dates).queryByRole("radio", { name: fmtDate(first) })).toBeNull());
    expect(within(dates).getByRole("radio", { name: fmtDate(validDates(k)[1]) })).toBeTruthy();
  }, 15000);

  test("a seller sets a price per distance: tap a distance, edit, Save", async () => {
    const seller = { ...nearSeller, council_declared_at: "2026-12-01T00:00:00Z", delivery_fees: { 15: 8.5 } };
    seed({ profiles: [buyer, seller, farSeller] });
    const u = await renderSignedIn(seller);
    const row = () => fake.db.profiles.find(p => p.id === seller.id);
    await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
    const fee = await screen.findByLabelText("Price within 15 km");
    expect(fee.value).toBe("8.50");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    // Tapping a distance only shows its price; nothing saves.
    await u.click(screen.getByRole("radio", { name: "5 km, same as 15 km" }));
    const five = screen.getByLabelText("Price within 5 km");
    expect(five.value).toBe("");
    expect(row().delivery_fees).toEqual({ 15: 8.5 });
    await u.type(five, "4.25");
    await u.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter a price from $0 to $30, in 50c steps.")).toBeTruthy();
    expect(row().delivery_fees).toEqual({ 15: 8.5 });
    await u.clear(five); await u.type(five, "4");
    await u.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(row().delivery_fees).toEqual({ 5: 4, 15: 8.5 }));
    expect(await screen.findByRole("radio", { name: "5 km, $4.00" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
    // Remove a distance.
    await u.click(screen.getByRole("radio", { name: "15 km, $8.50" }));
    await u.click(screen.getByRole("button", { name: "Stop delivering 15 km" }));
    await waitFor(() => expect(row().delivery_fees).toEqual({ 5: 4 }));
    await u.click(screen.getByRole("radio", { name: "5" }));
    await waitFor(() => expect(row().daily_limit).toBe(5));
  }, 20000);

  test("the buyer pays the price for their distance band", () => {
    const k = { ...nearSeller, delivery_fees: { 5: 4, 20: 9.5 } };
    expect(feeOf(k, null)).toBe(9.5);
    expect(radiusOf(k)).toBe(20);
  });
});

describe("change location (owner, 15 Dec)", () => {
  test("signed in, Change opens the search with Use current location and keeps the current place", async () => {
    seed();
    const u = await renderSignedIn();
    await u.click(screen.getAllByRole("button", { name: /Change/ })[0]);
    const search = screen.getByRole("combobox", { name: "Search suburb" });
    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(screen.getByRole("slider")).toBeTruthy(); // still on Browse, place kept
    const pos = { coords: { latitude: -31.95, longitude: 115.82 } };
    const geo = { getCurrentPosition: vi.fn(ok => ok(pos)) };
    Object.defineProperty(navigator, "geolocation", { value: geo, configurable: true });
    await u.click(screen.getByRole("button", { name: "Use current location" }));
    expect(await screen.findByText(/Showing bakers near Subiaco/)).toBeTruthy(); // nearest listed suburb
    expect(screen.getAllByText(/Near Subiaco/).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Use current location" })).toBeNull());
  }, 15000);

  test("a location refusal keeps the chosen suburb and says why, not red", async () => {
    seed();
    const u = await renderSignedIn();
    await u.click(screen.getAllByRole("button", { name: /Change/ })[0]);
    Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition: (ok, no) => no(new Error("denied")) }, configurable: true });
    await u.click(screen.getByRole("button", { name: "Use current location" }));
    expect(await screen.findByText("Couldn't get your location. Search for your suburb instead.")).toBeTruthy();
    expect(screen.getByText("Couldn't get your location. Search for your suburb instead.").getAttribute("role")).toBe("status");
    expect(screen.queryByRole("alert")).toBeNull();
  }, 15000);
});

describe("suburb follow-ups (Product, 16 Dec)", () => {
  const unmatched = { ...buyer, id: "buyer-x", email: "x@test.dev", suburb: "Nowhereville", state: "WA" };
  const denyGeo = () => Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition: (ok, no) => no(new Error("denied")) }, configurable: true });

  test("with no suburb chosen, Browse shows the Perth line; a refused location says so and the line goes", async () => {
    seed({ profiles: [unmatched, nearSeller, farSeller] });
    const u = await renderSignedIn(unmatched);
    expect(await screen.findByText("Showing bakers near Perth.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose suburb" })).toBeTruthy();
    denyGeo();
    await u.click(screen.getByRole("button", { name: "Use my location" }));
    expect(await screen.findByText("Couldn't get your location. Showing Perth. Search for your suburb instead.")).toBeTruthy();
    expect(screen.queryByText("Showing bakers near Perth.")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  }, 15000);

  test("the Perth line can be dismissed", async () => {
    seed({ profiles: [unmatched, nearSeller, farSeller] });
    const u = await renderSignedIn(unmatched);
    await u.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Showing bakers near Perth.")).toBeNull();
  }, 15000);

  test("a signed-in device with no chosen suburb uses the profile suburb, not Perth", async () => {
    const sub = { ...buyer, id: "buyer-s", email: "s@test.dev", suburb: "Subiaco", state: "WA" };
    seed({ profiles: [sub, nearSeller, farSeller] });
    await renderSignedIn(sub);
    expect(await screen.findByText(/Subiaco · 25km/)).toBeTruthy();
    expect(screen.queryByText("Showing bakers near Perth.")).toBeNull();
  }, 15000);

  test("Complete profile: suburb must be picked from the list, editing clears the pick, postcode is 4 digits", async () => {
    const fresh = { id: "new-1", email: "new@test.dev", first_name: "", last_name: "", name: "", phone: "", address: "", suburb: null, state: null, postcode: null };
    seed({ profiles: [fresh, nearSeller, farSeller] });
    fake.signIn({ id: fresh.id, email: fresh.email, user_metadata: {} });
    const u = userEvent.setup();
    render(<App />);
    await screen.findByText("Just a few more details");
    const boxes = screen.getAllByRole("textbox");
    await u.type(boxes[0], "Nia"); await u.type(boxes[1], "New");
    await u.type(screen.getByPlaceholderText("0412 345 678"), "0400111222");
    await u.type(screen.getByLabelText("Street address (optional)"), "2 Oven Rd");
    const suburb = screen.getByRole("combobox", { name: "Suburb *" });
    const pc = screen.getByPlaceholderText("6008");
    await u.type(pc, "60a");
    expect(pc.value).toBe("60");
    expect(screen.getByText("Postcode must be 4 digits")).toBeTruthy();
    await u.type(pc, "08");
    expect(screen.queryByText("Postcode must be 4 digits")).toBeNull();
    const cont = screen.getByRole("button", { name: "Continue" });
    await u.type(suburb, "Subi");
    expect(screen.getByText("Pick your suburb from the list")).toBeTruthy();
    expect(cont.disabled).toBe(true);
    await u.click(await screen.findByRole("option", { name: /Subiaco/ }));
    expect(screen.queryByText("Pick your suburb from the list")).toBeNull();
    expect(cont.disabled).toBe(false);
    await u.type(suburb, "x"); // editing after a pick clears it
    expect(screen.getByText("Pick your suburb from the list")).toBeTruthy();
    expect(cont.disabled).toBe(true);
  }, 20000);

  test("Complete profile: the street address and postcode are optional; the suburb is not", async () => {
    const fresh = { id: "new-2", email: "new2@test.dev", first_name: "", last_name: "", name: "", phone: "", address: "", suburb: null, state: null, postcode: null };
    seed({ profiles: [fresh, nearSeller, farSeller] });
    fake.signIn({ id: fresh.id, email: fresh.email, user_metadata: {} });
    const u = userEvent.setup();
    render(<App />);
    await screen.findByText("Just a few more details");
    const boxes = screen.getAllByRole("textbox");
    await u.type(boxes[0], "Nia"); await u.type(boxes[1], "New");
    await u.type(screen.getByPlaceholderText("0412 345 678"), "0400111222");
    const cont = screen.getByRole("button", { name: "Continue" });
    expect(cont.disabled).toBe(true); // no suburb yet
    await u.type(screen.getByRole("combobox", { name: "Suburb *" }), "Subi");
    await u.click(await screen.findByRole("option", { name: /Subiaco/ }));
    expect(cont.disabled).toBe(false);
    await u.click(cont);
    await waitFor(() => expect(fake.db.profiles.find(p => p.id === "new-2")).toMatchObject({ suburb: "Subiaco", state: "WA", address: "", postcode: "" }));
  }, 20000);

  test("place_order refuses the old {suburb, lat, lng} shape", async () => {
    seed();
    fake.signIn({ id: buyer.id, email: buyer.email, user_metadata: {} });
    const r = await fake.client.rpc("place_order", { items: [{ menu_item_id: lamington.id, qty: 1 }], method: "delivery", delivery_address: "1 Test St",
      delivery: { suburb: "Perth", lat: -31.95, lng: 115.86 } });
    expect(r.error?.message).toBe("Choose your suburb for delivery");
  });
});

describe("delivery address (16 Dec)", () => {
  const seller = { ...nearSeller, council_declared_at: "2026-12-01T00:00:00Z" };
  const order = (id, status) => ({ id, buyer_id: buyer.id, seller_id: seller.id, method: "delivery", status, total: 14.5, notes: "",
    delivery_address: "Subiaco WA", delivery_suburb: "Subiaco", delivery_km: 3, buyer: { name: "Bea Buyer" },
    created_at: "2026-12-01T00:00:00Z", fulfil_date: "2030-01-10", fulfil_window: "morning", order_items: [{ quantity: 1, item_name: "Lamington" }] });
  const contact = id => ({ order_id: id, buyer_phone: "0400111222", address_line: "4/12 Baker St, Subiaco WA 6008", unit: "4", street_no: "12", street: "Baker St", postcode: "6008", instructions: "Side gate" });
  const openSelling = async u => {
    await u.click(screen.getAllByRole("button", { name: /Account/ })[0]);
    await u.click(await screen.findByRole("button", { name: /Selling/ }));
  };

  test("the seller's open order shows the address, instructions, Open in Maps and Call", async () => {
    seed({ profiles: [buyer, seller, farSeller], orders: [order("ord-open", "confirmed")], order_contacts: [contact("ord-open")] });
    const u = await renderSignedIn(seller);
    await openSelling(u);
    expect(await screen.findByText("4/12 Baker St, Subiaco WA 6008")).toBeTruthy();
    expect(screen.getByText("Side gate")).toBeTruthy();
    const maps = screen.getByRole("link", { name: "Open in Maps" });
    expect(maps.getAttribute("href")).toBe("https://www.google.com/maps/search/?api=1&query=4%2F12%20Baker%20St%2C%20Subiaco%20WA%206008");
    expect(maps.getAttribute("rel")).toContain("noopener");
    expect(screen.getByRole("link", { name: "Call Bea Buyer" }).getAttribute("href")).toBe("tel:0400111222");
  }, 20000);

  test("a disputed order no longer shows the buyer's address or phone to the seller", async () => {
    seed({ profiles: [buyer, seller, farSeller], orders: [order("ord-d", "disputed")], order_contacts: [contact("ord-d")] });
    const u = await renderSignedIn(seller);
    await openSelling(u);
    await screen.findByText(/Order from/);
    expect(screen.queryByRole("link", { name: "Open in Maps" })).toBeNull();
    expect(screen.queryByRole("link", { name: /^Call / })).toBeNull();
  }, 20000);

  test("checkout sends the unit and instructions, and the order keeps the buyer's phone", async () => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await u.click(screen.getByRole("button", { name: /Delivery \+\$8\.50/ }));
    await fillAddress(u, { unit: "4", number: "12", street: "Baker St", postcode: "6000", instructions: "Side gate" });
    expect(screen.getByText("4/12 Baker St, Perth WA 6000")).toBeTruthy();
    expect(screen.getByText("9/200")).toBeTruthy();
    await pickTimes(u); await u.click(screen.getByRole("button", { name: /Place Order/ }));
    expect(await screen.findByText("Order Placed")).toBeTruthy();
    expect(fake.db.orders[0].delivery_address).toBe("Perth WA");
    expect(fake.db.order_contacts[0]).toMatchObject({ address_line: "4/12 Baker St, Perth WA 6000", buyer_phone: "0400000000", unit: "4", street_no: "12", instructions: "Side gate" });
  }, 15000);

  test("a 3-digit postcode keeps Place Order disabled with the reason", async () => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await u.click(screen.getByRole("button", { name: /Delivery \+\$8\.50/ }));
    await fillAddress(u, { postcode: "600" });
    await pickTimes(u);
    expect(screen.getByText("Postcode must be 4 digits.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Place Order/ }).disabled).toBe(true);
  }, 15000);
});

describe("Google address search (owner, 16 Dec)", () => {
  // A stand-in for Places API (New): one suggestion, then Subiaco's address components.
  const google = () => vi.stubGlobal("fetch", vi.fn(async (url, opts) => {
    const u = String(url);
    if (u.endsWith("/data/suburbs-au.json")) return { ok: true, status: 200, json: async () => SUBURBS_FIXTURE };
    if (u.endsWith("/places:autocomplete")) {
      expect(JSON.parse(opts.body)).toMatchObject({ includedRegionCodes: ["au"] });
      return { ok: true, status: 200, json: async () => ({ suggestions: [{ placePrediction: { placeId: "p1",
        structuredFormat: { mainText: { text: "12 Baker St" }, secondaryText: { text: "Subiaco WA, Australia" } } } }] }) };
    }
    if (u.includes("/places/p1")) return { ok: true, status: 200, json: async () => ({ formattedAddress: "12 Baker St, Subiaco WA 6008, Australia", addressComponents: [
      { types: ["street_number"], longText: "12", shortText: "12" }, { types: ["route"], longText: "Baker Street", shortText: "Baker St" },
      { types: ["locality"], longText: "Subiaco", shortText: "Subiaco" }, { types: ["administrative_area_level_1"], longText: "Western Australia", shortText: "WA" },
      { types: ["postal_code"], longText: "6008", shortText: "6008" }] }) };
    return { ok: false, status: 404, json: async () => ({}) };
  }));
  afterEach(() => _setPlacesKey(""));

  test("checkout: pick the address from Google; it sets the delivery area and is sent in parts", async () => {
    _setPlacesKey("test-key"); google();
    const noAddress = { ...buyer, address: "" };
    seed({ profiles: [noAddress, nearSeller, farSeller] });
    const u = await renderSignedIn(noAddress);
    await addLamingtonAndOpenCart(u);
    await u.click(screen.getByRole("button", { name: /Delivery \+\$8\.50/ }));
    await pickTimes(u);
    expect(screen.getByText("Pick your address from the list.")).toBeTruthy();
    await u.type(screen.getByRole("combobox", { name: "Search your address *" }), "12 Baker");
    await u.click(await screen.findByRole("option", { name: /12 Baker St/ }));
    expect(await screen.findByText("12 Baker St, Subiaco WA 6008")).toBeTruthy(); // Delivering to:
    expect(screen.getByText("Delivering to the Subiaco area.")).toBeTruthy();
    await u.type(screen.getByLabelText("Unit"), "4");
    await u.click(screen.getByRole("button", { name: /Place Order/ }));
    expect(await screen.findByText("Order Placed")).toBeTruthy();
    expect(fake.writes("rpc:place_order")[0].payload.delivery).toEqual({ suburb_id: 51416,
      address: { unit: "4", number: "12", street: "Baker St", postcode: "6008", instructions: "" } });
    expect(fake.db.order_contacts[0].address_line).toBe("4/12 Baker St, Subiaco WA 6008");
  }, 20000);

  test("if Google fails, checkout falls back to typed fields", async () => {
    _setPlacesKey("test-key");
    const u = await renderSignedIn({ ...buyer });
    await addLamingtonAndOpenCart(u);
    await u.click(screen.getByRole("button", { name: /Delivery \+\$8\.50/ }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await u.type(screen.getByRole("combobox", { name: "Search your address *" }), "12 Baker");
    expect(await screen.findByLabelText("Street *")).toBeTruthy(); // the default fetch stub answers 404
    expect(screen.getByText("Address search isn't working right now. Enter your address below.")).toBeTruthy();
  }, 20000);
});

describe("per-distance prices, Product fixes (15 Dec)", () => {
  const banded = { ...nearSeller, council_declared_at: "2026-12-01T00:00:00Z", delivery_fees: { 5: 4, 20: 10 } };

  test("the cart's Delivery button shows the buyer's band price, same as the summary", async () => {
    seed({ profiles: [buyer, banded, farSeller] });
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await u.click(await screen.findByRole("button", { name: /Delivery \+\$4\.00/ }));
    expect(screen.getByRole("button", { name: /Place Order · \$10\.00/ })).toBeTruthy();
  }, 15000);

  test("a gap between priced distances reads 'Same as', and Off only beyond the furthest", async () => {
    seed({ profiles: [buyer, banded, farSeller] });
    const u = await renderSignedIn(banded);
    await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
    await u.click(await screen.findByRole("radio", { name: "10 km, same as 20 km" }));
    expect(screen.getByText("Buyers up to 10 km pay your 20 km price ($10.00). Set a price to charge less.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "30 km, not delivered" })).toBeTruthy();
  }, 15000);

  test("a further distance can't be saved cheaper than a nearer one", async () => {
    seed({ profiles: [buyer, banded, farSeller] });
    const u = await renderSignedIn(banded);
    await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
    await u.click(await screen.findByRole("radio", { name: "30 km, not delivered" }));
    await u.type(screen.getByLabelText("Price within 30 km"), "3");
    await u.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Further distances can't cost less than nearer ones/)).toBeTruthy();
    expect(fake.db.profiles.find(p => p.id === banded.id).delivery_fees).toEqual({ 5: 4, 20: 10 });
  }, 15000);

  test("Done after Change in the cart returns to the cart", async () => {
    const u = await renderSignedIn();
    await addLamingtonAndOpenCart(u);
    await u.click(await screen.findByRole("button", { name: /Delivery \+/ }));
    await u.click(screen.getAllByRole("button", { name: "Change" }).at(-1));
    await u.click(await screen.findByRole("button", { name: "Done" }));
    expect(await screen.findByRole("button", { name: /Place Order/ })).toBeTruthy();
  }, 15000);
});

describe("suburb search (built-in list)", () => {
  test("typing shows 'Name, STATE' options; arrow keys and Enter pick one; no match says so", async () => {
    seed();
    const u = await renderSignedIn();
    const box = screen.getByRole("combobox", { name: "Search suburb" });
    await u.type(box, "richmond");
    const options = await screen.findAllByRole("option");
    expect(options.map(o => o.textContent)).toContain("Richmond, VIC");
    expect(screen.getByText("4 suburbs found")).toBeTruthy();
    await u.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(box.value).toMatch(/^Richmond, /);
    expect(document.activeElement).not.toBe(box); // keyboard closes on phones
    await u.clear(box); await u.type(box, "zzqx");
    expect(await screen.findByText("No suburb called 'zzqx'. Check the spelling, or pick a nearby suburb.")).toBeTruthy();
    expect(fetch.mock.calls.filter(c => String(c[0]).includes("googleapis")).length).toBe(0);
  }, 15000);

  test("picking a suburb is remembered on this device", async () => {
    seed();
    const u = await renderSignedIn();
    await u.type(screen.getByRole("combobox", { name: "Search suburb" }), "fremantle");
    const opts = await screen.findAllByRole("option");
    await u.click(opts.find(o => o.textContent === "Fremantle, WA"));
    expect(document.activeElement).not.toBe(screen.getByRole("combobox", { name: "Search suburb" }));
    await waitFor(() => expect(JSON.parse(localStorage.getItem("hb.suburb"))).toMatchObject({ id: 50580, name: "Fremantle", state: "WA" }));
  }, 15000);
});

describe("tier reached (tiers spec C12-C14)", () => {
  const TIER_MSG = "🎉 You've reached Silver baker: 10 completed orders. Your Silver badge now shows on your shop and on Browse. Thanks for baking with HomeBaked!";
  test("the HomeBaked message shows on Account with the medal, and opening it marks it read", async () => {
    seed({ messages: [{ id: "m-tier", order_id: null, sender_id: null, receiver_id: buyer.id, body: TIER_MSG, from_admin: true, read: false, created_at: "2026-12-14T05:00:00Z" }] });
    const u = await renderSignedIn();
    await u.click(screen.getAllByRole("button", { name: /Account/ })[0]);
    const card = await screen.findByRole("button", { name: /Messages from HomeBaked/ });
    expect(card.textContent).toMatch(/1 new/);
    await u.click(card);
    expect(await screen.findByText(TIER_MSG)).toBeTruthy();
    expect(screen.getByAltText("Silver baker medal").getAttribute("width")).toBe("96");
    expect(screen.getByText("You can't reply here.")).toBeTruthy();
    await waitFor(() => expect(fake.db.messages[0].read).toBe(true));
  }, 20000);

  test("the tier toast shows once, then never again", async () => {
    seed();
    fake.db.profiles.find(p => p.id === buyer.id).tier_toast = 2;
    const u = await renderSignedIn();
    expect(screen.queryByText(/You're now a Silver baker/)).toBeNull(); // only on Your Kitchen
    await u.click(screen.getAllByRole("button", { name: /Sell/ })[0]);
    await waitFor(() => expect(fake.calls.some(c => c.table === "rpc:take_tier_toast")).toBe(true));
    expect(await screen.findByText(/You're now a Silver baker/)).toBeTruthy();
    expect(fake.calls.filter(c => c.table === "rpc:take_tier_toast").length).toBeGreaterThanOrEqual(1);
    expect(fake.db.profiles.find(p => p.id === buyer.id).tier_toast).toBeNull();
  }, 20000);
});

describe("admin dashboard (owner request)", () => {
  const OVERVIEW = { deletions_pending: 1, disputes_open: 0, orders_stuck: 2, kitchens_paused: 0, kitchens_active: 3, accounts_suspended: 0, sellers: 3, buyers: 5,
    orders_today: { pending: 1 }, orders_7d: { pending: 1, completed: 4 }, orders_all: { completed: 9 }, gmv_7d: 40, gmv_30d: 90, gmv_all: 18234.75 };
  const ACCOUNT = { profile: { id: "seller-near", name: "Nell's Kitchen", handle: "@nell", email: "near@test.dev", phone: "1", address: "1 Oven St", suburb: "Perth", state: "WA",
    postcode: "6000", created_at: "2026-11-01T00:00:00Z", council_declared_at: "2026-11-02T00:00:00Z", orders_paused: false, shop_hidden: false, suspended_at: null,
    admin_hidden_at: null, is_seller: true, is_admin: false }, deletion_requested_at: null, items: [], orders: [], reviews: [], last_action_by_you: null };
  function makeAdmin({ factor = true, aal = "aal1" } = {}) {
    fake.adminIds.add(buyer.id);
    fake.mfa.aal = aal;
    if (factor) fake.mfa.factors.push({ id: "f1", factor_type: "totp", status: "verified" });
    Object.assign(fake.adminRpc, {
      admin_overview: () => OVERVIEW,
      admin_system: () => ({ latest_migration: { version: "20261211000100", name: "admin_dashboard" }, emails_sent_7d: 4, emails_failed_7d: 0, last_email_failure: null }),
      admin_list_accounts: () => [{ id: "seller-near", name: "Nell's Kitchen", handle: "@nell", suburb: "Perth", created_at: "2026-11-01T00:00:00Z", is_seller: true, suspended: false, shop_hidden_by_admin: false, orders_paused: false, deletion_requested_at: null, is_admin: false }],
      admin_get_account: () => ACCOUNT,
    });
  }
  // Admin has its own row near the top of Account (PM), not under Settings.
  const openAccountTab = async u => {
    await u.click(screen.getAllByRole("button", { name: /Account/ })[0]);
    await screen.findByRole("button", { name: /Settings/ });
  };

  test("a user who isn't an admin sees no Admin entry, on Account or in Settings", async () => {
    const u = await renderSignedIn();
    await openAccountTab(u);
    await waitFor(() => expect(fake.calls.some(c => c.table === "rpc:am_i_admin")).toBe(true));
    expect(screen.queryByRole("button", { name: /^Admin/ })).toBeNull();
    await u.click(screen.getByRole("button", { name: /Settings/ }));
    await screen.findByText("Sign Out");
    expect(screen.queryByRole("button", { name: /^Admin/ })).toBeNull();
  }, 20000);

  test("an admin enters with their authenticator code and sees what needs them first", async () => {
    makeAdmin();
    const u = await renderSignedIn();
    await openAccountTab(u);
    await u.click(await screen.findByRole("button", { name: /^Admin\b/ }));
    const code = await screen.findByLabelText("6-digit code");
    expect(fake.calls.some(c => c.table.startsWith("rpc:admin_"))).toBe(false); // nothing loads before MFA
    await u.type(code, "000000");
    await u.click(screen.getByRole("button", { name: "Verify" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/didn't work/);
    await u.clear(code);
    await u.type(code, "123456");
    await u.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText("Needs you now")).toBeTruthy();
    expect(screen.getByText("Deletion requests")).toBeTruthy();
    expect(screen.getByText("Stuck orders")).toBeTruthy();
    expect(screen.getByText("$18,234.75")).toBeTruthy(); // en-AU money
    // Tabs, with a waiting count on Deletions, all at least 44px tall.
    const del = screen.getByRole("button", { name: /^Deletions/ });
    expect(del.textContent).toMatch(/1$/);
    expect(del.style.minHeight).toBe("44px");
  }, 20000);

  test("first visit through #admin sets up the authenticator", async () => {
    makeAdmin({ factor: false });
    window.location.hash = "#admin";
    try {
      fake.signIn({ id: buyer.id, email: buyer.email, user_metadata: {} });
      const u = userEvent.setup();
      render(<App />);
      await u.click(await screen.findByRole("button", { name: "Set up authenticator" }));
      expect(await screen.findByAltText("QR code for your authenticator app")).toBeTruthy();
      expect(screen.getByText("SECRETKEY")).toBeTruthy();
      await u.type(screen.getByLabelText("6-digit code"), "123456");
      await u.click(screen.getByRole("button", { name: "Verify" }));
      expect(await screen.findByText("Needs you now")).toBeTruthy();
      await u.click(screen.getByRole("button", { name: "Exit" }));
      expect(window.location.hash).toBe("");
      expect(await screen.findByText("Nell's Kitchen")).toBeTruthy();
    } finally {
      window.location.hash = "";
    }
  }, 20000);

  test("a code checked from a changed connection is retried once, then explained", async () => {
    makeAdmin();
    fake.mfa.ipMismatch = 3;
    const u = await renderSignedIn();
    await openAccountTab(u);
    await u.click(await screen.findByRole("button", { name: /^Admin\b/ }));
    await u.type(await screen.findByLabelText("6-digit code"), "123456");
    await u.click(screen.getByRole("button", { name: "Verify" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/connection changed/);
    expect(fake.client.auth.mfa.challengeAndVerify).toHaveBeenCalledTimes(2);
    await u.click(screen.getByRole("button", { name: "Verify" })); // one mismatch left, then the retry works
    expect(await screen.findByText("Needs you now")).toBeTruthy();
  }, 20000);

  test("someone who isn't an admin is never offered authenticator set-up (Security L1)", async () => {
    window.location.hash = "#admin";
    try {
      await renderSignedInAt();
      await screen.findByText("Not an admin on this account");
      expect(screen.queryByRole("button", { name: "Set up authenticator" })).toBeNull();
      expect(fake.client.auth.mfa.enroll).not.toHaveBeenCalled();
    } finally {
      window.location.hash = "";
    }
  }, 20000);

  test("someone who isn't an admin is told so, with the account they're on, and can go back to Browse", async () => {
    fake.mfa.aal = "aal2";
    fake.mfa.factors.push({ id: "f1", factor_type: "totp", status: "verified" });
    window.location.hash = "#admin";
    try {
      const u = await renderSignedInAt();
      expect(await screen.findByText("Not an admin on this account")).toBeTruthy();
      expect(screen.getByText(buyer.email)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
      expect(screen.queryByText("Needs you now")).toBeNull();
      await u.click(screen.getByRole("button", { name: "Back to Browse" }));
      expect(await screen.findByText("Nell's Kitchen")).toBeTruthy();
    } finally {
      window.location.hash = "";
    }
  }, 20000);

  test("suspending needs a reason, names the account, and can be undone", async () => {
    makeAdmin({ aal: "aal2" });
    fake.client.functions.invoke = vi.fn(async () => ({ data: { ok: true, changed: true }, error: null }));
    const u = await renderSignedIn();
    await openAccountTab(u);
    await u.click(await screen.findByRole("button", { name: /^Admin\b/ }));
    await u.click(await screen.findByRole("button", { name: "Accounts" }));
    await u.click(await screen.findByRole("button", { name: "Nell's Kitchen, Seller, open details" }));
    expect(await screen.findByText("near@test.dev")).toBeTruthy();
    await u.click(screen.getByRole("button", { name: "Suspend account" }));
    const dialog = await screen.findByRole("dialog", { name: "Suspend Nell's Kitchen?" });
    const go = within(dialog).getByRole("button", { name: "Suspend account" });
    expect(go.disabled).toBe(true);
    await u.click(within(dialog).getByRole("button", { name: "Repeated complaints" }));
    expect(go.disabled).toBe(false);
    await u.click(go);
    expect(fake.client.functions.invoke).toHaveBeenCalledWith("admin-account", { body: { action: "suspend", user_id: "seller-near", reason: "Repeated complaints" } });
    await u.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(fake.client.functions.invoke).toHaveBeenLastCalledWith("admin-account", { body: { action: "unsuspend", user_id: "seller-near", reason: "Undo: Repeated complaints" } }));
  }, 20000);

  test("Verify needs council, proof and a past date; Unverify needs a listed reason; Reset needs a reason", async () => {
    makeAdmin({ aal: "aal2" });
    let acct = { ...ACCOUNT, profile: { ...ACCOUNT.profile, verified: false, completed_orders: 12 }, verification: null };
    fake.adminRpc.admin_get_account = () => acct;
    fake.adminRpc.admin_verify = vi.fn(a => {
      acct = { ...acct, profile: { ...acct.profile, verified: true }, verification: { council: a.council, proof: a.proof, seen_on: a.seen_on, notes: a.notes } };
      return { changed: true, reason: `Council registration seen: ${a.council} · ${a.proof} · 12 Dec 2026` };
    });
    fake.adminRpc.admin_unverify = vi.fn(() => { acct = { ...acct, profile: { ...acct.profile, verified: false }, verification: null }; return { changed: true }; });
    fake.adminRpc.admin_reset_order_count = vi.fn(() => ({ changed: true, was: 12 }));
    const u = await renderSignedIn();
    await openAccountTab(u);
    await u.click(await screen.findByRole("button", { name: /^Admin\b/ }));
    await u.click(await screen.findByRole("button", { name: "Accounts" }));
    expect(screen.getByRole("button", { name: "Verified 12+ months ago" })).toBeTruthy();
    await u.click(await screen.findByRole("button", { name: "Nell's Kitchen, Seller, open details" }));
    expect(await screen.findByText("Not verified")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();

    await u.click(screen.getByRole("button", { name: "Verify" }));
    const dialog = await screen.findByRole("dialog", { name: "Verify Nell's Kitchen?" });
    const go = within(dialog).getByRole("button", { name: "Verify" });
    expect(go.disabled).toBe(true);
    await u.type(within(dialog).getByLabelText("Council (required)"), "City of Subiaco");
    expect(go.disabled).toBe(true); // proof still missing
    await u.click(within(dialog).getByRole("button", { name: "Notification receipt" }));
    const date = within(dialog).getByLabelText("Date seen (required)");
    expect(date.getAttribute("max")).toBe(date.value); // defaults to today, nothing later
    fireEvent.change(date, { target: { value: "2099-01-01" } });
    expect(go.disabled).toBe(true);
    expect(within(dialog).getByText("Choose today or an earlier date")).toBeTruthy();
    fireEvent.change(date, { target: { value: "2026-12-12" } });
    await u.click(go);
    expect(fake.adminRpc.admin_verify).toHaveBeenCalledWith({ target: "seller-near", council: "City of Subiaco", proof: "Notification receipt", seen_on: "2026-12-12", notes: null });
    expect(await screen.findByText(/Verified 12 Dec 2026 · City of Subiaco/)).toBeTruthy();

    await u.click(screen.getByRole("button", { name: "Unverify" }));
    const un = await screen.findByRole("dialog", { name: "Remove Nell's Kitchen's Verified badge?" });
    expect(within(un).queryByLabelText("Details (optional)")).toBeNull();
    await u.click(within(un).getByRole("button", { name: "Proof expired" }));
    await u.click(within(un).getByRole("button", { name: "Unverify" }));
    expect(fake.adminRpc.admin_unverify).toHaveBeenCalledWith({ target: "seller-near", reason: "Proof expired" });

    await u.click(await screen.findByRole("button", { name: "Reset order count" }));
    const rs = await screen.findByRole("dialog", { name: "Reset Nell's Kitchen's order count?" });
    const rgo = within(rs).getByRole("button", { name: "Reset order count" });
    expect(rgo.disabled).toBe(true);
    await u.click(within(rs).getByRole("button", { name: "Fake or self-placed orders" }));
    await u.click(rgo);
    expect(fake.adminRpc.admin_reset_order_count).toHaveBeenCalledWith({ target: "seller-near", reason: "Fake or self-placed orders" });
  }, 30000);

  test("deleting an account needs the name typed", async () => {
    makeAdmin({ aal: "aal2" });
    fake.adminRpc.admin_get_account = () => ({ ...ACCOUNT, deletion_requested_at: "2026-11-05T00:00:00Z" });
    fake.client.functions.invoke = vi.fn(async () => ({ data: { deleted: true }, error: null }));
    const u = await renderSignedIn();
    await openAccountTab(u);
    await u.click(await screen.findByRole("button", { name: /^Admin\b/ }));
    await u.click(await screen.findByRole("button", { name: "Accounts" }));
    await u.click(await screen.findByRole("button", { name: "Nell's Kitchen, Seller, open details" }));
    await u.click(await screen.findByRole("button", { name: "Delete account" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Nell's Kitchen's account?" });
    const go = within(dialog).getByRole("button", { name: "Delete account" });
    await u.click(within(dialog).getByRole("button", { name: "User asked to delete their account" }));
    expect(go.disabled).toBe(true);
    const typed = within(dialog).getByLabelText(/to confirm/);
    await u.type(typed, "Nell");
    expect(within(dialog).getByText("Name doesn't match")).toBeTruthy();
    expect(go.disabled).toBe(true);
    await u.clear(typed);
    await u.type(typed, "nell's kitchen"); // case doesn't matter
    expect(within(dialog).queryByText("Name doesn't match")).toBeNull();
    expect(go.disabled).toBe(false);
    await u.click(go);
    expect(fake.client.functions.invoke).toHaveBeenCalledWith("delete-account", { body: { user_id: "seller-near", confirm: true, reason: "User asked to delete their account" } });
  }, 20000);

  test("cancelling an order needs a message to both people and an internal reason, then emails them (owner decision A)", async () => {
    makeAdmin({ aal: "aal2" });
    const ORDER = { order: { id: "abcdef12-0000-4000-8000-000000000000", status: "confirmed", stuck: false, created_at: "2026-12-10T00:00:00Z", method: "pickup", total: 12, delivery_address: null, notes: null },
      seller: { id: "seller-near", name: "Nell's Kitchen" }, buyer: { id: "buyer-x", name: "Bo" }, items: [], dispute: null, emails: [], last_action_by_you: null };
    const calls = [];
    Object.assign(fake.adminRpc, {
      admin_list_orders: () => [{ id: ORDER.order.id, status: "confirmed", stuck: false, seller_name: "Nell's Kitchen", buyer_name: "Bo", created_at: ORDER.order.created_at, total: 12 }],
      admin_get_order: () => ORDER,
      admin_cancel_order: args => { calls.push(args); return { changed: true, status: "cancelled" }; },
    });
    const u = await renderSignedIn();
    await openAccountTab(u);
    await u.click(await screen.findByRole("button", { name: /^Admin\b/ }));
    await u.click(await screen.findByRole("button", { name: "Orders" }));
    await u.click(await screen.findByRole("button", { name: "Order abcdef12, confirmed, open details" }));
    await u.click(await screen.findByRole("button", { name: "Cancel order" }));
    const dialog = await screen.findByRole("dialog", { name: "Cancel order #abcdef12?" });
    const go = within(dialog).getByRole("button", { name: "Cancel order" });
    await u.click(within(dialog).getByRole("button", { name: "Seller can't fulfil it" }));
    expect(within(dialog).getByText("Internal reason (required, never sent)")).toBeTruthy();
    expect(within(dialog).getByLabelText("Internal notes (optional, never sent)")).toBeTruthy();
    expect(go.disabled).toBe(true); // no message yet
    await u.type(within(dialog).getByLabelText("Message to buyer & seller (required)"), "Sorry, the kitchen can't make this one.");
    expect(go.disabled).toBe(false);
    await u.click(go);
    await waitFor(() => expect(calls).toEqual([{ order_id: ORDER.order.id, reason: "Seller can't fulfil it", message: "Sorry, the kitchen can't make this one." }]));
    await waitFor(() => expect(fake.client.functions.invoke).toHaveBeenCalledWith("send-notification", { body: { type: "admin_order_cancelled", order_id: ORDER.order.id } }));
    await waitFor(() => expect(document.body.textContent).toContain("Order cancelled. Buyer and seller notified."));
  }, 20000);
});
