// F9 "Tip your baker".
import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeSupabase } from "./test/fakeSupabase";
import { goToStripe, leave, tipCents } from "./lib/tips.js";

let fake;
vi.mock("./supabaseClient", () => ({ get supabase() { return fake.client; } }));
const { default: App } = await import("./App.jsx");

const buyer = { id: "buyer-1", email: "buyer@test.dev", first_name: "Bea", last_name: "Buyer", name: "Bea Buyer", phone: "0400000000",
  suburb: "Perth", state: "WA", postcode: "6000", lat: -31.95, lng: 115.86, council_declared_at: "2026-12-01T00:00:00Z", pickup: true };
const nell = { id: "seller-1", first_name: "Nell", name: "Nell's Kitchen", phone: "0400000001", suburb: "Subiaco", state: "WA", lat: -31.93, lng: 115.83,
  pickup: true, tips_enabled: true, council_declared_at: "2026-12-01T00:00:00Z", created_at: "2026-01-02" };
const item = { id: "item-1", seller_id: "seller-1", name: "Lamington", category: "Cakes", price: 6, emoji: "🍰", active: true, allergens: [] };
const order = { id: "order-1", buyer_id: "buyer-1", seller_id: "seller-1", status: "completed", method: "pickup", total: 6, created_at: "2026-12-01T00:00:00Z",
  buyer: { name: "Bea Buyer" }, seller: { name: "Nell's Kitchen", tips_enabled: true }, order_items: [] };
const URL_OK = "https://checkout.stripe.com/c/1";

let reply;
function open({ user = buyer, path = "/account", ...data } = {}) {
  fake = createFakeSupabase({ profiles: [buyer, nell], menu_items: [item], orders: [order], ...data });
  fake.client.functions.invoke = vi.fn(async (fn, { body }) => fn === "stripe-tips" ? reply(body) : { data: {}, error: null });
  fake.signIn({ id: user.id, email: "x@test.dev", user_metadata: {} });
  window.history.replaceState(null, "", path);
  render(<App />);
  return userEvent.setup();
}
const showCompleted = async u => { const b = await screen.findByRole("button", { name: /Completed/ }); if (b.getAttribute("aria-expanded") !== "true") await u.click(b); };
const tipCalls = () => fake.client.functions.invoke.mock.calls.filter(([f]) => f === "stripe-tips").map(([, o]) => o.body);

beforeEach(() => { window.innerWidth = 400; localStorage.clear(); sessionStorage.clear(); leave.to = vi.fn(); reply = () => ({ data: { url: URL_OK }, error: null }); });

test("amounts from $5 to $100 only, and only Stripe's own https pages open", () => {
  expect([tipCents("5"), tipCents("7.5"), tipCents("$12.05"), tipCents("100")]).toEqual([500, 750, 1205, 10000]);
  expect(["4.99", "100.01", "", "abc", "-5", "5.555"].map(tipCents)).toEqual(Array(6).fill(null));
  for (const bad of ["https://evil.test/", "https://stripe.com.evil.test/", "http://checkout.stripe.com/", "javascript:alert(1)", undefined]) expect(() => goToStripe(bad)).toThrow();
  goToStripe(URL_OK);
  expect(leave.to).toHaveBeenCalledExactlyOnceWith(URL_OK);
});

describe("buyer", () => {
  test("tips a completed order: picks an amount and goes to Stripe", async () => {
    const u = open(); await showCompleted(u);
    await u.click(await screen.findByRole("button", { name: "Tip Nell's Kitchen" }));
    const d = await screen.findByRole("dialog", { name: "Tip Nell's Kitchen" });
    expect(d.textContent).toContain("Stripe's card fee comes out of the tip");
    await u.click(within(d).getByRole("radio", { name: "Other" }));
    await u.type(within(d).getByLabelText(/Amount/), "3");
    await u.click(within(d).getByRole("button", { name: "Pay with Stripe" }));
    expect(within(d).getByRole("alert").textContent).toContain("$5 to $100");
    expect(tipCalls()).toEqual([]);
    await u.click(within(d).getByRole("radio", { name: "$10" }));
    await u.click(within(d).getByRole("button", { name: /Pay \$10/ }));
    await waitFor(() => expect(leave.to).toHaveBeenCalledWith(URL_OK));
    expect(tipCalls()).toEqual([{ action: "checkout", order_id: "order-1", amount_cents: 1000 }]);
  });

  test("shows the server's reason when a tip is refused", async () => {
    reply = () => ({ data: null, error: { context: { json: async () => ({ error: "This baker isn't taking tips right now" }) } } });
    const u = open(); await showCompleted(u);
    await u.click(await screen.findByRole("button", { name: "Tip Nell's Kitchen" }));
    await u.click(screen.getByRole("button", { name: /Pay \$5/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("isn't taking tips");
    expect(leave.to).not.toHaveBeenCalled();
  });

  test("no tip button when the baker hasn't set tips up", async () => {
    const u = open({ orders: [{ ...order, seller: { ...order.seller, tips_enabled: false } }] }); await showCompleted(u);
    await screen.findByRole("button", { name: /Review/ });
    expect(screen.queryByRole("button", { name: /^Tip / })).toBeNull();
  });

  test("back from Stripe: thanks, the address is tidied, and the paid tip shows instead of the button", async () => {
    open({ path: "/account?tip=thanks", tips: [{ id: "t1", order_id: "order-1", buyer_id: "buyer-1", seller_id: "seller-1", amount_cents: 1000, net_cents: 954, status: "paid" }] });
    expect(await screen.findByText(/Your tip is on its way/)).toBeTruthy();
    expect(await screen.findByText(/You tipped \$10/)).toBeTruthy();
    expect(window.location.search).toBe("");
    expect(screen.queryByRole("button", { name: /^Tip / })).toBeNull();
  });

  test("a good review offers a tip", async () => {
    const u = open(); await showCompleted(u);
    await u.click(await screen.findByRole("button", { name: /Review/ }));
    const submit = await screen.findByRole("button", { name: /Submit/i });
    const stars = screen.queryAllByRole("button", { name: /5 star/i }).concat(screen.queryAllByRole("radio", { name: /5 star/i }));
    if (stars[0]) await u.click(stars[0]);
    await u.click(submit);
    expect(await screen.findByRole("dialog", { name: "Tip Nell's Kitchen" })).toBeTruthy();
  });
});

describe("baker", () => {
  const seller = { user: nell, path: "/sell" };
  test("Tips stays hidden until Stripe is switched on", async () => {
    reply = () => ({ data: { configured: false }, error: null });
    open(seller);
    await screen.findByText(/Menu \(/);
    await waitFor(() => expect(tipCalls()).toEqual([{ action: "status" }]));
    expect(screen.queryByRole("heading", { name: "Tips" })).toBeNull();
  });

  test("sets up tips on Stripe's page", async () => {
    reply = b => ({ data: b.action === "status" ? { configured: true, started: false, ready: false } : { url: "https://connect.stripe.com/s/1" }, error: null });
    const u = open(seller);
    await u.click(await screen.findByRole("button", { name: "Set up tips" }));
    await waitFor(() => expect(leave.to).toHaveBeenCalledWith("https://connect.stripe.com/s/1"));
  });

  test("shows On once Stripe approves", async () => {
    reply = () => ({ data: { configured: true, started: true, submitted: true, ready: true }, error: null });
    open(seller);
    expect(await screen.findByRole("link", { name: "Open my Stripe account" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Set up tips|Continue with Stripe/ })).toBeNull();
  });
});
