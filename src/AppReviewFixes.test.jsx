// Regression tests for the code review fixes, items 2 to 10 (22 Dec).
import { beforeEach, describe, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeSupabase } from "./test/fakeSupabase";

let fake;
vi.mock("./supabaseClient", () => ({ get supabase() { return fake.client; } }));
const { default: App } = await import("./App.jsx");

const P = { lat: -31.95, lng: 115.86 };
const buyer = { id: "buyer-1", email: "buyer@test.dev", first_name: "Bea", last_name: "Buyer", name: "Bea Buyer", phone: "0400000000",
  address: "", suburb: "Perth", state: "WA", postcode: "6000", council_declared_at: "2026-12-01T00:00:00Z", ...P, pickup: true, delivery: false };
const nell = { id: "seller-near", first_name: "Nell", name: "Nell's Kitchen", phone: "1", suburb: "Subiaco", state: "WA",
  lat: P.lat + 0.02, lng: P.lng - 0.03, pickup: true, delivery: true, created_at: "2026-01-02" };
const lamington = { id: "item-1", seller_id: "seller-near", name: "Lamington", category: "Cakes", price: 6, emoji: "🍰", active: true, allergens: [] };
const order = (id, extra = {}) => ({ id, buyer_id: "buyer-1", seller_id: "seller-near", status: "pending", method: "pickup", total: 6, created_at: "2026-12-01T00:00:00Z", ...extra });

const seed = (extra = {}) => { fake = createFakeSupabase({ profiles: [buyer, nell], menu_items: [lamington], ...extra }); };
const signIn = (u = buyer) => fake.signIn({ id: u.id, email: u.email, user_metadata: {} });
const nav = (u, re) => u.click(screen.getAllByRole("button", { name: re }).at(-1));
async function open(user = buyer) {
  window.history.replaceState(null, "", "/");
  signIn(user);
  const u = userEvent.setup();
  const r = render(<App />);
  await waitFor(() => expect(fake.writes("reviews", "select").length).toBeGreaterThanOrEqual(2));
  await screen.findByText("Nell's Kitchen");
  return { u, ...r };
}
async function addLamington(u) {
  await u.click(await screen.findByText("Nell's Kitchen"));
  await u.click(await screen.findByRole("button", { name: "Add" }));
}
async function pickTimes(u) {
  for (const name of ["Date", "Time"]) {
    const g = await screen.findByRole("radiogroup", { name });
    await u.click(within(g).getAllByRole("radio").find(x => !x.disabled));
  }
}

// A new row, like a fresh read from the database (the loaded shops keep their own copy).
const setPrice = price => { fake.db.menu_items[0] = { ...fake.db.menu_items[0], price }; };

beforeEach(() => { window.innerWidth = 400; localStorage.clear(); sessionStorage.clear(); seed(); window.confirm = vi.fn(() => true); });

describe("item 2: password reset", () => {
  const openForgot = async () => {
    const u = userEvent.setup(); render(<App />);
    await u.click(await screen.findByRole("button", { name: "Sign in" }));
    await u.click(screen.getByRole("button", { name: "Forgot password?" }));
    return u;
  };
  test("the link request says to check email, and a refusal is shown", async () => {
    const u = await openForgot();
    await u.click(screen.getByRole("button", { name: "Send Reset Link" }));
    expect(screen.getByRole("alert").textContent).toMatch(/Enter your email/);
    await u.type(screen.getByLabelText("Email"), "bea@test.dev");
    fake.client.auth.resetPasswordForEmail.mockResolvedValueOnce({ error: { message: "email rate limit exceeded" } });
    await u.click(screen.getByRole("button", { name: "Send Reset Link" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/rate limit/);
    await u.click(screen.getByRole("button", { name: "Send Reset Link" }));
    expect(await screen.findByText("Check your email")).toBeTruthy();
    expect(fake.client.auth.resetPasswordForEmail).toHaveBeenLastCalledWith("bea@test.dev", { redirectTo: window.location.origin });
  });
  test("the emailed link opens a screen that saves the new password", async () => {
    const { u } = await open();
    act(() => fake.emitAuth("PASSWORD_RECOVERY"));
    await u.type(await screen.findByLabelText(/New password/), "newpass1");
    await u.type(screen.getByLabelText("Type it again"), "different");
    await u.click(screen.getByRole("button", { name: "Save password" }));
    expect(screen.getByRole("alert").textContent).toMatch(/don't match/);
    expect(fake.client.auth.updateUser).not.toHaveBeenCalled();
    await u.clear(screen.getByLabelText("Type it again"));
    await u.type(screen.getByLabelText("Type it again"), "newpass1");
    await u.click(screen.getByRole("button", { name: "Save password" }));
    expect(await screen.findByText(/Password updated/)).toBeTruthy();
    expect(fake.client.auth.updateUser).toHaveBeenCalledWith({ password: "newpass1" });
    expect(screen.queryByText("Set a new password")).toBeNull();
  });
  test("an account with an authenticator is asked for its code first", async () => {
    const { u } = await open();
    fake.mfa.factors.push({ id: "f1", factor_type: "totp", status: "verified" });
    fake.client.auth.updateUser.mockResolvedValueOnce({ error: { code: "insufficient_aal", message: "AAL2 required" } });
    act(() => fake.emitAuth("PASSWORD_RECOVERY"));
    await u.type(await screen.findByLabelText(/New password/), "newpass1");
    await u.type(screen.getByLabelText("Type it again"), "newpass1");
    await u.click(screen.getByRole("button", { name: "Save password" }));
    await u.type(await screen.findByLabelText("6-digit authenticator code"), "123456");
    await u.click(screen.getByRole("button", { name: "Save password" }));
    expect(await screen.findByText(/Password updated/)).toBeTruthy();
  });
});

test("item 3: signing in before confirming explains it and can resend the email", async () => {
  const u = userEvent.setup(); render(<App />);
  await u.click(await screen.findByRole("button", { name: "Sign in" }));
  await u.type(screen.getByPlaceholderText("you@example.com"), "new@test.dev");
  await u.type(screen.getByPlaceholderText("••••••••"), "secret1");
  fake.client.auth.signInWithPassword.mockResolvedValueOnce({ error: { code: "email_not_confirmed", message: "Email not confirmed" } });
  await u.click(screen.getByRole("button", { name: "Sign In" }));
  expect(await screen.findByText("Check your email")).toBeTruthy();
  await u.click(screen.getByRole("button", { name: "Send it again" }));
  expect(fake.client.auth.resend).toHaveBeenCalledWith({ type: "signup", email: "new@test.dev" });
});

test("item 3: a new account is told to check its email", async () => {
  const u = userEvent.setup(); render(<App />);
  await u.click(await screen.findByRole("button", { name: "Create account" }));
  for (const [ph, v] of [["Sarah", "Sam"], ["Smith", "New"], ["sarah@example.com", "sam@test.dev"], ["0412 345 678", "0400111222"], ["••••••••", "secret12"]]) await u.type(screen.getByPlaceholderText(ph), v);
  await u.type(screen.getByLabelText("Suburb *"), "Subi");
  fireEvent.mouseDown((await screen.findAllByRole("option"))[0]);
  await u.click(screen.getByRole("button", { name: "Create Account" }));
  expect(await screen.findByText("Check your email")).toBeTruthy();
  expect(screen.getByText("sam@test.dev")).toBeTruthy();
});

describe("item 4: a failed save never says it worked", () => {
  test("Add Item keeps the form and its text", async () => {
    const { u } = await open();
    await nav(u, /^Sell$/);
    await u.click(await screen.findByRole("button", { name: /Add Item/ }));
    await u.type(screen.getByPlaceholderText(/Lemon Drizzle/), "Pie");
    await u.type(screen.getByPlaceholderText("$"), "5");
    fake.fail("menu_items", "insert");
    await u.click(screen.getByRole("button", { name: "Add to Menu" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Error adding/);
    expect(screen.getByDisplayValue("Pie")).toBeTruthy();
    expect(screen.queryByText(/Item added/)).toBeNull();
    fake.fix("menu_items", "insert");
    await u.click(screen.getByRole("button", { name: "Add to Menu" }));
    expect(await screen.findByText(/Item added/)).toBeTruthy();
  });
  test("Edit Kitchen, item delete", async () => {
    seed({ menu_items: [lamington, { ...lamington, id: "mine", seller_id: "buyer-1", name: "My Pie" }] });
    const { u } = await open();
    await nav(u, /^Sell$/);
    fake.fail("menu_items", "update"); fake.fail("profiles", "update");
    await u.click(await screen.findByRole("button", { name: "Delete My Pie" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't remove the item/);
    expect(screen.getByRole("button", { name: "Delete My Pie" })).toBeTruthy();
    await u.click(screen.getByRole("button", { name: "Edit" }));
    await u.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Couldn't save/));
    expect(screen.getByText("Customize Kitchen")).toBeTruthy();
  });
  test("an email setting goes back to what is saved", async () => {
    seed({ notification_prefs: [{ id: "buyer-1", email_new_message: true }] });
    const { u } = await open();
    await nav(u, /^Account$/);
    await u.click(await screen.findByRole("button", { name: "Settings" }));
    const sw = await screen.findByRole("switch", { name: /New messages/ });
    fake.fail("notification_prefs", "update");
    await u.click(sw);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("switch", { name: /New messages/ }).checked).toBe(true);
  });
});

test("item 5: a second order isn't hidden behind the last confirmation", async () => {
  const { u } = await open();
  await addLamington(u); await nav(u, /^Order/); await pickTimes(u);
  const scroll = vi.spyOn(window, "scrollTo");
  await u.click(await screen.findByRole("button", { name: /Place Order/ }));
  await screen.findByText("Order Placed");
  expect(scroll).toHaveBeenCalledWith(0, 0); // the confirmation opens at the top
  await nav(u, /^Browse$/); await addLamington(u); await nav(u, /^Order/);
  expect(await screen.findByRole("button", { name: /Place Order/ })).toBeTruthy();
  expect(screen.queryByText("Order Placed")).toBeNull();
}, 20000);

test("item 6: a chat never shows another chat's messages, and a failed load says so", async () => {
  seed({ orders: [order("order-01"), order("order-02")],
    messages: [{ id: "m1", order_id: "order-01", sender_id: "seller-near", receiver_id: "buyer-1", body: "for order one", read: true, created_at: "2026-12-01" }] });
  const { u } = await open();
  await nav(u, /^Account$/);
  await u.click(await screen.findByRole("button", { name: /^Messages/ }));
  const row = async id => (await screen.findAllByText(/Order #order-0/)).find(r => r.textContent.includes(id));
  await u.click(await row("order-01"));
  await screen.findByText("for order one");
  await u.click(screen.getByRole("button", { name: "Back" }));
  const two = await row("order-02");
  fake.fail("messages", "select");
  fireEvent.click(two);
  expect(screen.queryByText("for order one")).toBeNull();
  expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't load the messages/);
  expect(screen.queryByText("for order one")).toBeNull();
  fake.fix("messages", "select");
  await u.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/No messages yet/)).toBeTruthy();
});

describe("item 7: the order isn't lost", () => {
  test("an item added while signed out is there after sign-in", async () => {
    localStorage.setItem("hb.suburb", JSON.stringify({ id: 1, name: "Perth", state: "WA", ...P }));
    const u = userEvent.setup(); render(<App />);
    await addLamington(u);
    expect(screen.getByText("Forgot password?")).toBeTruthy();
    signIn();
    act(() => fake.emitAuth("SIGNED_IN"));
    expect(await screen.findByRole("button", { name: /Place Order/ })).toBeTruthy();
    expect(screen.getAllByText("Lamington").length).toBeGreaterThan(0);
  });
  test("closing the sign-in box forgets the item", async () => {
    localStorage.setItem("hb.suburb", JSON.stringify({ id: 1, name: "Perth", state: "WA", ...P }));
    const u = userEvent.setup(); render(<App />);
    await addLamington(u);
    await u.click(screen.getByRole("button", { name: "Close" }));
    expect(sessionStorage.getItem("hb.cartPending")).toBeNull();
  });
  test("a refresh keeps the cart at today's price, for the same person only", async () => {
    const a = await open();
    await addLamington(a.u);
    a.unmount();
    setPrice(7);
    const b = await open();
    await b.u.click(await screen.findByRole("button", { name: /^Order \(1\)/ }));
    expect(await screen.findByRole("button", { name: /Place Order · \$7\.00/ })).toBeTruthy();
    b.unmount();
    const other = { ...buyer, id: "buyer-2", email: "other@test.dev" };
    seed({ profiles: [other, nell] });
    await open(other);
    expect(screen.queryByRole("button", { name: /^Order \(/ })).toBeNull();
  });
});

describe("item 8: Edit Profile suburb", () => {
  const openEdit = async () => { const r = await open(); await nav(r.u, /^Account$/); await r.u.click(await screen.findByRole("button", { name: "Profile" })); return r; };
  test("text that isn't picked from the list is refused", async () => {
    const { u } = await openEdit();
    const box = screen.getByLabelText("Suburb *");
    await u.clear(box); await u.type(box, "Subiacoo");
    await u.click(screen.getByRole("button", { name: "Save Changes" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Pick your suburb/);
    expect(fake.writes("profiles", "update").length).toBe(0);
  });
  test("a new suburb moves the map location with it", async () => {
    const { u } = await openEdit();
    const box = screen.getByLabelText("Suburb *");
    await u.clear(box); await u.type(box, "Subiaco");
    fireEvent.mouseDown((await screen.findAllByRole("option"))[0]);
    await u.click(screen.getByRole("button", { name: "Save Changes" }));
    await screen.findByText(/Profile updated/);
    const w = fake.writes("profiles", "update").at(-1).payload;
    expect(w.suburb).toBe("Subiaco");
    expect(Number.isFinite(w.lat) && w.lat !== P.lat).toBe(true);
  });
});

test("item 9: a price change is shown before the order is placed", async () => {
  const { u } = await open();
  await addLamington(u); await nav(u, /^Order/); await pickTimes(u);
  setPrice(9);
  await u.click(screen.getByRole("button", { name: /Place Order · \$6\.00/ }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/total is now \$9\.00/);
  expect(fake.db.orders.length).toBe(0);
  expect(screen.getAllByRole("status").some(x => /The price of Lamington has changed from \$6\.00 to \$9\.00/.test(x.textContent))).toBe(true);
  await u.click(screen.getByRole("button", { name: /Place Order · \$9\.00/ }));
  await screen.findByText("Order Placed");
  expect(fake.db.orders.length).toBe(1);
}, 20000);

test("item 10: Cancel asks first", async () => {
  seed({ orders: [order("sale-1", { buyer_id: "seller-near", seller_id: "buyer-1" })] });
  const { u } = await open();
  await nav(u, /^Account$/);
  await u.click(await screen.findByRole("button", { name: /^Selling/ }));
  window.confirm.mockReturnValueOnce(false);
  await u.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(window.confirm).toHaveBeenCalledTimes(1);
  expect(fake.db.orders[0].status).toBe("pending");
  await u.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(fake.db.orders[0].status).toBe("cancelled"));
});

test("an item with no allergens says so on the menu and in its sheet (Product P1)", async () => {
  const { u } = await open();
  await u.click(await screen.findByText("Nell's Kitchen"));
  const lines = () => screen.getAllByText((_, el) => el.tagName === "P" && el.textContent === "Allergens: none listed. Ask the baker.");
  await waitFor(() => expect(lines()).toHaveLength(1));
  expect(lines()[0].querySelector("strong").textContent).toBe("Allergens:");
  await u.click(screen.getByText("Lamington"));
  expect(lines()).toHaveLength(2);
});

describe("item 13: addresses and the Back button", () => {
  const back = () => act(async () => { window.history.back(); await new Promise(r => setTimeout(r, 30)); });
  test("each screen has an address, and Back returns to the one before", async () => {
    const { u } = await open();
    await u.click(screen.getByText("Nell's Kitchen"));
    expect(window.location.pathname).toBe("/shop/seller-near");
    await nav(u, /^Account$/);
    expect(window.location.pathname).toBe("/account");
    await back();
    expect(await screen.findByRole("heading", { level: 1, name: "Nell's Kitchen" })).toBeTruthy();
    await back();
    expect(await screen.findByText(/baker near you/)).toBeTruthy();
  });
  test("a shared shop link opens the shop for a signed-out visitor", async () => {
    window.history.replaceState(null, "", "/shop/seller-near");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Nell's Kitchen" })).toBeTruthy();
    expect(window.location.pathname).toBe("/shop/seller-near");
  });
  test("a link to a shop that's gone says so, and offers Browse", async () => {
    window.history.replaceState(null, "", "/shop/nobody");
    const u = userEvent.setup(); render(<App />);
    expect(await screen.findByText("This shop isn't available right now.")).toBeTruthy();
    await u.click(screen.getByRole("button", { name: "Browse bakers" }));
    expect(await screen.findByText("Nell's Kitchen")).toBeTruthy();
  });
  test("a private address needs sign-in; signed in, a refresh stays there", async () => {
    window.history.replaceState(null, "", "/account");
    const r = render(<App />);
    await screen.findByPlaceholderText("Enter your suburb...");
    expect(window.location.pathname).toBe("/");
    r.unmount();
    signIn(); window.history.replaceState(null, "", "/account");
    render(<App />);
    expect(await screen.findByRole("button", { name: "Settings" })).toBeTruthy();
    expect(window.location.pathname).toBe("/account");
  });
});

describe("item 14: loading problems aren't shown as empty", () => {
  test("Browse", async () => {
    localStorage.setItem("hb.suburb", JSON.stringify({ id: 1, name: "Perth", state: "WA", ...P }));
    fake.fail("profiles", "select");
    const u = userEvent.setup(); render(<App />);
    expect(await screen.findByText(/Couldn't load bakers/)).toBeTruthy();
    expect(screen.queryByText("No bakers found nearby")).toBeNull();
    fake.fix("profiles", "select");
    await u.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Nell's Kitchen")).toBeTruthy();
  });
  test("orders and the seller's menu", async () => {
    fake.fail("orders", "select"); fake.fail("menu_items", "select");
    const { u } = await open();
    await nav(u, /^Account$/);
    await u.click(await screen.findByRole("button", { name: /^Buying/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't load your orders/);
    await nav(u, /^Sell$/);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't load your menu/);
    expect(screen.queryByText("No items yet")).toBeNull();
  });
  test("a crash shows a message with Reload, not a blank page", async () => {
    const { ErrorScreen } = await import("./screens/ErrorScreen.jsx");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const Broken = () => { throw new Error("boom"); };
    render(<ErrorScreen><Broken /></ErrorScreen>);
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    quiet.mockRestore();
  });
});

test("item 15: pop-ups take focus, keep Tab inside, close with Escape and give focus back", async () => {
  const u = userEvent.setup(); render(<App />);
  const opener = await screen.findByRole("button", { name: "Sign in" });
  await u.click(opener);
  const dlg = screen.getByRole("dialog", { name: "Sign in" });
  expect(document.activeElement).toBe(dlg);
  for (let i = 0; i < 12; i++) { await u.tab(); expect(dlg.contains(document.activeElement)).toBe(true); }
  await u.tab({ shift: true }); expect(dlg.contains(document.activeElement)).toBe(true);
  expect(within(dlg).getByLabelText("Password").type).toBe("password");
  await u.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("item 15: a shop and its items open from the keyboard", async () => {
  const { u } = await open();
  screen.getByRole("link", { name: "Nell's Kitchen" }).focus();
  await u.keyboard("{Enter}");
  const item = await screen.findByRole("button", { name: "Lamington" });
  item.focus(); await u.keyboard("{Enter}");
  expect(screen.getByRole("dialog", { name: "Lamington" })).toBeTruthy();
});

test("item 16: an open chat shows a new message by itself", async () => {
  seed({ orders: [order("order-01")], messages: [{ id: "m1", order_id: "order-01", sender_id: "seller-near", receiver_id: "buyer-1", body: "first", read: true, created_at: "2026-12-01" }] });
  const { u } = await open();
  await nav(u, /^Account$/);
  await u.click(await screen.findByRole("button", { name: /^Messages/ }));
  await u.click(await screen.findByText(/Order #order-0/));
  await screen.findByText("first");
  fake.db.messages.push({ id: "m2", order_id: "order-01", sender_id: "seller-near", receiver_id: "buyer-1", body: "are you there?", read: false, created_at: "2026-12-02" });
  act(() => { document.dispatchEvent(new Event("visibilitychange")); }); // same check as the 8-second timer
  expect(await screen.findByText("are you there?")).toBeTruthy();
});

test("item 17: a new password needs 8 characters", async () => {
  const { u } = await open();
  act(() => fake.emitAuth("PASSWORD_RECOVERY"));
  await u.type(await screen.findByLabelText(/New password/), "short12");
  await u.type(screen.getByLabelText("Type it again"), "short12");
  await u.click(screen.getByRole("button", { name: "Save password" }));
  expect(screen.getByRole("alert").textContent).toMatch(/at least 8/);
});

test("Edit Profile opens from Settings, and Back and Save return there (Product, 22 Dec)", async () => {
  const { u } = await open();
  await nav(u, /^Account$/);
  await u.click(await screen.findByRole("button", { name: "Settings" }));
  await u.click(screen.getByRole("button", { name: "Edit Profile" }));
  await u.click(screen.getByRole("button", { name: "Back" }));
  await u.click(screen.getByRole("button", { name: "Edit Profile" }));
  await u.clear(screen.getByLabelText("First name *"));
  await u.type(screen.getByLabelText("First name *"), "Bee");
  await u.click(screen.getByRole("button", { name: "Save Changes" }));
  expect(await screen.findByText("Email Notifications")).toBeTruthy();
  expect(fake.db.profiles.find(p => p.id === "buyer-1").first_name).toBe("Bee");
});

test("switching to Create account keeps focus in the pop-up (Product, 22 Dec)", async () => {
  const u = userEvent.setup(); render(<App />);
  await u.click(await screen.findByRole("button", { name: "Sign in" }));
  await u.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Create account" }));
  expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Create account" }));
});
