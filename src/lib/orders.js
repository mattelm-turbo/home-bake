// Order flow logic. Extracted from App.jsx so it can be unit tested.
// Functions take the Supabase client as their first argument; UI concerns
// (toasts, reloading lists) stay in App.jsx.
import { notify } from "./email.js";
import { PLATFORM_FEE, feeOf } from "./delivery.js";
import { removeIssuePhotos, uploadIssuePhotos } from "./issues.js";

// The fee every kitchen starts with; each kitchen can set its own (delivery.js).
export const DELIVERY_FEE = PLATFORM_FEE;
export const STATUS_FLOW = ["pending", "confirmed", "ready", "completed"];

// Cart lines -> { [sellerId]: { seller, items: [{ item, qty }] } }, in first-seen order.
export function groupCartBySeller(items) {
  const grouped = {};
  items.forEach(({ seller, item, qty }) => {
    if (!grouped[seller.id]) grouped[seller.id] = { seller, items: [] };
    grouped[seller.id].items.push({ item, qty });
  });
  return grouped;
}

// What the cart shows. Delivery is charged once per baker, at that baker's price for the buyer's distance: each
// baker gets their own order and delivers it separately. The database applies the same rule when it stores the totals
// (order_items_recalc_total), so keep the two in step.
// Returns { bakers: [{ seller, lines, subtotal, fee, total }], subtotal, fee, total, splits }.
export function cartSummary(items, method, place = null) {
  const bakers = Object.values(groupCartBySeller(items)).map(({ seller, items: lines }) => {
    const subtotal = lines.reduce((s, l) => s + l.item.price * l.qty, 0);
    const fee = method === "delivery" ? feeOf(seller, place) : 0;
    return { seller, lines, subtotal, fee, total: subtotal + fee };
  });
  const sum = k => bakers.reduce((s, b) => s + b[k], 0);
  return { bakers, subtotal: sum("subtotal"), fee: sum("fee"), total: sum("total"), splits: bakers.length > 1 };
}

// The cart's figures in the shape QA's tests use: { subtotal, sellerCount, fee, total }.
export function cartTotals(items, method) {
  const s = cartSummary(items, method);
  return { subtotal: s.subtotal, sellerCount: s.bakers.length, fee: s.fee, total: s.total };
}

// Total stored on one seller's order row.
export function sellerOrderTotal(lines, method, seller = null, place = null) {
  return lines.reduce((s, i) => s + i.item.price * i.qty, 0) + (method === "delivery" ? feeOf(seller, place) : 0);
}

// What to tell the buyer when place_order refuses a checkout. Its own checks (bad cart,
// own shop, too many orders: codes 22023 and 54000) have messages written for people;
// anything else (network, server) gets a generic retry message.
export function checkoutErrorMessage(error) {
  if ((error?.code === "22023" || error?.code === "54000") && error.message) {
    const m = error.message.trim();
    return m.charAt(0).toUpperCase() + m.slice(1) + (/[.!?]$/.test(m) ? "" : ".");
  }
  return "Couldn't place your order — please try again";
}

// Places the whole cart in one database call (item 9). The place_order function reads
// names, prices and sellers from menu_items and writes every baker's order in one
// transaction, so the cart is placed in full or not at all.
// idempotencyKey: a uuid made once per checkout. Sending the same key again (a double
// tap, or a retry after a lost response) returns the orders already placed.
// Returns { ok: true, placed: [{ orderId, total, g }] } or { ok: false, placed: [], error }.
// fulfil: { [sellerId]: { date: "YYYY-MM-DD", window, notes } } (order timing).
export async function createOrders(supabase, { items, method, addr, fulfil = null, delivery = null, idempotencyKey = null }) {
  const lines = items.map(i => ({ menu_item_id: i.item.id, qty: i.qty }));
  const args = {
    items: lines,
    method,
    delivery_address: method === "delivery" ? addr : "",
    idempotency_key: idempotencyKey,
  };
  if (fulfil) args.fulfil = fulfil;
  // The buyer's suburb, so the database can check each kitchen's delivery radius.
  if (method === "delivery" && delivery) args.delivery = delivery;
  const { data, error } = await supabase.rpc("place_order", args);
  if (error || !Array.isArray(data)) {
    console.error("place_order failed:", error);
    return { ok: false, placed: [], error, message: checkoutErrorMessage(error) };
  }
  const groups = groupCartBySeller(items);
  return { ok: true, placed: data.map(o => ({ orderId: o.order_id, total: Number(o.total), g: groups[o.seller_id] })) };
}

// Background: tell the email function about each new order. It emails the seller
// and sends the buyer a confirmation. Never throws.
export async function sendOrderEmails(supabase, placed) {
  for (const { orderId } of placed) await notify(supabase, "new_order", { order_id: orderId });
}

// Statuses a seller may move an order to from `current` (forward only, or cancel).
export function nextStatuses(current) {
  const cur = STATUS_FLOW.indexOf(current);
  return ["confirmed", "ready", "completed", "cancelled"]
    .filter(st => STATUS_FLOW.indexOf(st) > cur || st === "cancelled");
}

// In-app message posted to the buyer on a status change.
export function statusChatMessage(status, method) {
  const msgs = {
    confirmed: "Your order has been confirmed!",
    ready: method === "pickup" ? "Your order is ready for pickup." : "Your order is out for delivery.",
    completed: "Order complete! Thanks for supporting local bakers.",
    cancelled: "Unfortunately this order has been cancelled. Please message for details.",
  };
  return msgs[status] || `Order status updated to ${status}`;
}

// Seller moves an order to `status` (items 4 and 10). The set_order_status database
// function checks the caller is the seller and the move is allowed. Only after it has
// saved does this post the chat message and email the buyer; on failure nothing is sent.
// Returns { ok: true } or { ok: false, error }.
export async function updateOrderStatus(supabase, { order, status, sellerId }) {
  const { error } = await supabase.rpc("set_order_status", { order_id: order.id, status });
  if (error) {
    console.error("Status update failed:", error);
    return { ok: false, error };
  }
  const { error: msgErr } = await supabase.from("messages").insert({ order_id: order.id, sender_id: sellerId, receiver_id: order.buyer_id, body: statusChatMessage(status, order.method) });
  if (msgErr) console.error("Status chat message failed:", msgErr);
  await notify(supabase, "order_status", { order_id: order.id });
  return { ok: true };
}

const DISPUTE_MESSAGES = {
  resolved: "This issue has been resolved. Thank you for your patience!",
  refund: "A refund has been offered for this order. Please arrange directly.",
};

// Seller closes a dispute: "resolved" completes the order, "refund" cancels it. The
// resolve_dispute database function closes the dispute and updates the order in one
// transaction. Once that has saved, the buyer gets a chat message and is emailed the new
// status (item 21).
export async function resolveDispute(supabase, { order, sellerId, outcome }) {
  const { error } = await supabase.rpc("resolve_dispute", { order_id: order.id, outcome });
  if (error) {
    console.error("Resolving the dispute failed:", error);
    return { ok: false, error };
  }
  const { error: msgErr } = await supabase.from("messages").insert({ order_id: order.id, sender_id: sellerId, receiver_id: order.buyer_id, body: DISPUTE_MESSAGES[outcome] });
  if (msgErr) console.error("Dispute chat message failed:", msgErr);
  await notify(supabase, "order_status", { order_id: order.id });
  return { ok: true };
}

const REASON_LABELS = { wrong_item: "wrong item received", quality_issue: "quality not as described", damaged: "item arrived damaged", not_received: "order not received", other: "an issue" };

// Buyer reports an issue. The report_issue database function records the dispute and
// marks the order disputed in one transaction; then the seller gets a chat message and
// the dispute email. If it fails, nothing is sent and the buyer can try again.
export async function reportIssue(supabase, { order, buyerId, reason, description, photos = [] }) {
  const text = description.trim();
  let paths = [];
  try { paths = await uploadIssuePhotos(supabase, { orderId: order.id, userId: buyerId, blobs: photos }); }
  catch (error) { console.error("Uploading the photos failed:", error); return { ok: false, error, message: "Couldn't upload your photos — please try again" }; }
  const { error } = await supabase.rpc("report_issue", { order_id: order.id, reason, description: text, ...(paths.length ? { photos: paths } : {}) });
  if (error) {
    await removeIssuePhotos(supabase, paths);
    console.error("Reporting the issue failed:", error);
    // 22023 and 54000 carry messages written for people.
    return { ok: false, error, message: ["22023", "54000"].includes(error.code) ? error.message : null };
  }
  const { error: msgErr } = await supabase.from("messages").insert({ order_id: order.id, sender_id: buyerId, receiver_id: order.seller_id,
    body: `Issue reported: ${REASON_LABELS[reason] || "an issue"}. "${text.slice(0, 200)}". Please respond to resolve this.` });
  if (msgErr) console.error("Issue chat message failed:", msgErr);
  await notify(supabase, "dispute", { order_id: order.id });
  return { ok: true };
}
