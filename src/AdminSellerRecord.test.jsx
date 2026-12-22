// Item 45, stage C parts without card payments: seller record, "Needs a look", who an issue waits on.
import { beforeEach, expect, test, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeSupabase } from "./test/fakeSupabase";

let fake;
vi.mock("./supabaseClient", () => ({ get supabase() { return fake.client; } }));
const { default: App } = await import("./App.jsx");

const me = { id: "admin-1", first_name: "Ada", name: "Ada", phone: "0400000000", suburb: "Perth", state: "WA", lat: -31.95, lng: 115.86 };
const rec = (x = {}) => ({ orders: 12, completed: 8, problems: 3, problem_pct: 25.0, cancelled_by_baker: 1, never_completed: 2, unanswered: 1, avg_reply_hours: 4.5, ...x });
const counts = { orders_today: {}, orders_7d: {}, orders_all: {}, gmv_7d: 0, gmv_30d: 0, gmv_all: 0 };
const old = h => new Date(Date.now() - h * 3600000 - 60000).toISOString();

beforeEach(() => {
  window.innerWidth = 400; localStorage.clear(); sessionStorage.clear();
  fake = createFakeSupabase({ profiles: [me] });
  fake.signIn({ id: me.id, email: "a@test.dev", user_metadata: {} });
  fake.adminIds.add(me.id); fake.mfa.aal = "aal2";
  Object.assign(fake.adminRpc, {
    admin_overview: () => ({ ...counts, deletions_pending: 0, disputes_open: 2, orders_stuck: 0, kitchens_paused: 0, sellers_needing_look: 1 }),
    admin_system: () => ({ latest_migration: null, emails_sent_7d: 0, emails_failed_7d: 0, last_email_failure: null }),
    admin_list_accounts: () => [{ id: "s1", name: "Nell's Kitchen", created_at: old(99), is_seller: true, needs_look: true }],
    admin_get_account: () => ({ profile: { id: "s1", name: "Nell's Kitchen", is_seller: true, completed_orders: 8 }, needs_look: true,
      record: { d90: rec(), all: rec({ orders: 40, problem_pct: 7.5, avg_reply_hours: null }) }, items: [], orders: [], reviews: [] }),
    admin_list_moderation: () => ({ reviews: [], disputes: [
      { id: "d1", order_id: "aaaaaaaa-1", reason: "not_received", description: "Never came", created_at: old(30), seller_name: "Nell's Kitchen", buyer_name: "Bea", total: 30, waiting_on: "you", no_reply: true },
      { id: "d2", order_id: "bbbbbbbb-1", reason: "damaged", description: "Squashed", created_at: old(72), seller_name: "Nell's Kitchen", buyer_name: "Bea", total: 12, waiting_on: "buyer", no_reply: false }] }),
    admin_get_order: () => ({ order: { id: "bbbbbbbb-1", status: "disputed", method: "pickup", total: 12, created_at: old(80) }, items: [], emails: [],
      dispute: { id: "d2", reason: "damaged", description: "Squashed", status: "open", created_at: old(72), waiting_on: "buyer", no_reply: false,
        messages: [{ from: "Baker", body: "So sorry!", at: old(70) }] } }),
  });
  window.history.replaceState(null, "", "/#admin");
});

test("the overview tile leads to the sellers needing a look, and their record", async () => {
  const u = userEvent.setup(); render(<App />);
  await u.click(await screen.findByRole("button", { name: /1\s*Sellers needing a look/ }));
  await u.click(await screen.findByRole("button", { name: /Nell's Kitchen, Seller, needs a look/ }));
  expect(fake.calls.filter(c => c.table === "rpc:admin_list_accounts").length).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: "Needs a look" }).getAttribute("aria-pressed") ?? "true").toBe("true");
  const row = async n => (await screen.findByRole("row", { name: n })).textContent;
  expect(await row(/^Reported problems/)).toBe("Reported problems3 (25%)3 (7.5%)");
  expect(await row(/^Average reply/)).toBe("Average reply to a problem4.5 h—");
  expect(await row(/^Problems not answered/)).toBe("Problems not answered in 24 h11");
  expect(await row(/^Never marked/)).toBe("Never marked completed22");
});

test("open issues say who they wait on, and the order shows the messages", async () => {
  const u = userEvent.setup(); render(<App />);
  await u.click(await screen.findByRole("button", { name: /Moderation/ }));
  const first = await screen.findByRole("button", { name: /Issue on order aaaaaaaa, waiting on you/ });
  for (const x of ["Not received", "No reply", "Waiting on you", "$30.00", "open 30 h"]) expect(first.textContent).toContain(x);
  const second = screen.getByRole("button", { name: /Issue on order bbbbbbbb, waiting on buyer/ });
  expect(second.textContent).toContain("open 3 days");
  expect(second.textContent).not.toContain("No reply");
  await u.click(second);
  const sheet = await screen.findByRole("dialog");
  expect(await within(sheet).findByText("So sorry!")).toBeTruthy();
  expect(within(sheet).getByText("Waiting on buyer")).toBeTruthy();
});
