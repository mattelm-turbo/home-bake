// Item 45, stage C parts without card payments: reporting a completed order, the deadline, private photos.
import { beforeEach, expect, test, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeSupabase } from "./test/fakeSupabase";
import { fmtDeadline, reportWindow } from "./lib/issues.js";

let fake;
vi.mock("./supabaseClient", () => ({ get supabase() { return fake.client; } }));
vi.mock("./lib/images.js", async orig => ({ ...await orig(), cleanPhoto: vi.fn(async () => ({ blob: new Blob(["clean"], { type: "image/jpeg" }), ext: "jpg", type: "image/jpeg" })) }));
const { default: App } = await import("./App.jsx");

const base = { phone: "0400000000", suburb: "Perth", state: "WA", postcode: "6000", lat: -31.95, lng: 115.86, council_declared_at: "2026-12-01T00:00:00Z", pickup: true };
const buyer = { ...base, id: "buyer-1", first_name: "Bea", name: "Bea Buyer" };
const nell = { ...base, id: "seller-1", first_name: "Nell", name: "Nell's Kitchen" };
const inDays = n => new Date(Date.now() + n * 86400000).toISOString();
const order = { id: "order-1", buyer_id: "buyer-1", seller_id: "seller-1", status: "completed", method: "pickup", total: 6, created_at: inDays(-2), report_deadline: inDays(1),
  buyer: { name: "Bea Buyer" }, seller: { name: "Nell's Kitchen" }, order_items: [] };
let files;
function open(user, data = {}) {
  fake = createFakeSupabase({ profiles: [buyer, nell], orders: [structuredClone(order)], ...data });
  files = { upload: vi.fn(async () => ({ error: null })), remove: vi.fn(async () => ({})), createSignedUrls: vi.fn(async ps => ({ data: ps.map(p => ({ signedUrl: `https://signed.test/${p}` })), error: null })) };
  fake.client.storage.from = vi.fn(() => files);
  fake.signIn({ id: user.id, email: "x@test.dev", user_metadata: {} });
  window.history.replaceState(null, "", "/account");
  render(<App />);
  return userEvent.setup();
}
const completed = async u => u.click(await screen.findByRole("button", { name: /Completed orders/ }));
async function fillReport(u) {
  await completed(u);
  await u.click(await screen.findByRole("button", { name: "Report a problem" }));
  await u.click(await screen.findByRole("button", { name: /Item arrived damaged/ }));
  await u.type(screen.getByLabelText(/Tell us more/), "Box was crushed");
}
const jpg = n => new File(["x"], `${n}.jpg`, { type: "image/jpeg" });

beforeEach(() => { window.innerWidth = 400; localStorage.clear(); sessionStorage.clear(); let n = 0; URL.createObjectURL = vi.fn(() => `blob:${n++}`); URL.revokeObjectURL = vi.fn(); });

test("the window: open until the deadline, 'ended' for a week, then nothing", () => {
  const at = Date.parse("2026-12-24T09:00:00Z"), o = { status: "completed", report_deadline: "2026-12-24T09:00:00Z" };
  expect([reportWindow(o, at - 1), reportWindow(o, at), reportWindow(o, at + 8 * 86400000), reportWindow({ ...o, status: "ready" }, 0)]).toEqual(["open", "ended", null, null]);
  expect(fmtDeadline("2026-12-24T09:00:00")).toMatch(/^Thu 24 Dec, 9:00\s?am$/i);
});

test("a buyer reports a completed order with photos: at most 3, cleaned, and the order stays completed", async () => {
  const u = open(buyer); await fillReport(u);
  await u.upload(screen.getByLabelText("Choose photos"), [jpg(1), jpg(2), jpg(3), jpg(4)]);
  expect(await screen.findAllByAltText(/Your photo/)).toHaveLength(3);
  await u.click(screen.getByRole("button", { name: "Remove photo 3" }));
  await u.click(screen.getByRole("button", { name: "Submit Report" }));
  await screen.findByText(/You reported a problem\./);
  expect(files.upload).toHaveBeenCalledTimes(2);
  for (const [path, blob] of files.upload.mock.calls) { expect(path).toMatch(/^order-1\/buyer-1\/[0-9a-f-]{36}\.jpg$/); expect(blob.type).toBe("image/jpeg"); }
  expect(fake.db.disputes[0]).toMatchObject({ order_id: "order-1", reason: "damaged", description: "Box was crushed", photos: files.upload.mock.calls.map(c => c[0]) });
  expect(fake.db.orders[0].status).toBe("completed");
  expect(screen.queryByRole("button", { name: "Report a problem" })).toBeNull();
});

test("after the deadline the buyer is told, and the server's refusal is shown and leaves no photos behind", async () => {
  const u = open(buyer); await fillReport(u);
  await u.upload(screen.getByLabelText("Choose photos"), jpg(1));
  await screen.findByAltText("Your photo 1");
  fake.db.orders[0].report_deadline = inDays(-1);
  await u.click(screen.getByRole("button", { name: "Submit Report" }));
  expect(await screen.findByText(/time to report a problem has ended/)).toBeTruthy();
  expect(files.remove).toHaveBeenCalledWith([files.upload.mock.calls[0][0]]);
  expect(fake.db.disputes).toEqual([]);
});

test("a photo that fails to upload stops the report", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const u = open(buyer); await fillReport(u);
  files.upload.mockResolvedValue({ error: { message: "offline" } });
  await u.upload(screen.getByLabelText("Choose photos"), jpg(1));
  await screen.findByAltText("Your photo 1");
  await u.click(screen.getByRole("button", { name: "Submit Report" }));
  expect(await screen.findByText(/Couldn't upload your photos/)).toBeTruthy();
  expect(fake.db.disputes).toEqual([]);
  quiet.mockRestore();
});

test("the baker sees the report and photos under Selling, and closing it leaves the order completed", async () => {
  const u = open(nell, { disputes: [{ id: "d1", order_id: "order-1", buyer_id: "buyer-1", seller_id: "seller-1", status: "open", reason: "damaged", description: "Box was crushed", photos: ["order-1/buyer-1/a.jpg"], created_at: inDays(0) }] });
  await u.click(await screen.findByRole("button", { name: "Selling" }));
  expect(await screen.findByText("Box was crushed")).toBeTruthy();
  expect((await screen.findByAltText("Photo 1 from the buyer's report")).getAttribute("src")).toBe("https://signed.test/order-1/buyer-1/a.jpg");
  expect(files.createSignedUrls).toHaveBeenCalledWith(["order-1/buyer-1/a.jpg"], 600);
  await u.click(screen.getByRole("button", { name: /Mark Resolved/ }));
  await waitFor(() => expect(screen.queryByText("Box was crushed")).toBeNull());
  expect(fake.db.orders[0].status).toBe("completed");
});
