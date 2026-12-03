// Order flow logic. Extracted from App.jsx so it can be unit tested.
// Functions take the Supabase client as their first argument; UI concerns
// (toasts, reloading lists) stay in App.jsx.
import { notify } from "./email.js";

export const DELIVERY_FEE = 8.5;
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

// What the cart shows. Delivery is $8.50 per baker: each baker gets their own order and
// delivers it separately. The database applies the same rule when it stores the totals
// (order_items_recalc_total), so keep the two in step.
// Returns { bakers: [{ seller, lines, subtotal, fee, total }], subtotal, fee, total, splits }.
export function cartSummary(items, method) {
  const bakers = Object.values(groupCartBySeller(items)).map(({ seller, items: lines }) => {
    const subtotal = lines.reduce((s, l) => s + l.item.price * l.qty, 0);
    const fee = method === "delivery" ? DELIVERY_FEE : 0;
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
export function sellerOrderTotal(lines, method) {
  return lines.reduce((s, i) => s + i.item.price * i.qty, 0) + (method === "delivery" ? DELIVERY_FEE : 0);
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
export async function createOrders(supabase, { items, method, addr, idempotencyKey = null }) {
  const lines = items.map(i => ({ menu_item_id: i.item.id, qty: i.qty }));
  const { data, error } = await supabase.rpc("place_order", {
    items: lines,
    method,
    delivery_address: method === "delivery" ? addr : "",
    idempotency_key: idempotencyKey,
  });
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
    confirmed: "Your order has been confirmed! 🎉",
    ready: method === "pickup" ? "Your order is ready for pickup! 📦" : "Your order is out for delivery! 🚗",
    completed: "Order complete! Thanks for supporting local bakers 🍰",
    cancelled: "Unfortunately this order has been cancelled. Please message for details.",
  };
  return msgs[status] || `Order status updated to ${status}`;
}

// Updates one order row and confirms it changed. An update that RLS or the status rules
// filter out returns no error and no rows, so "no rows" counts as a failure too.
async function updateOrder(supabase, orderId, changes) {
  const { data, error } = await supabase.from("orders").update(changes).eq("id", orderId).select("id");
  if (error) return error;
  if (!data?.length) return { message: "order was not updated" };
  return null;
}

// Seller moves an order to `status` (item 10). Only after the update has saved does it
// post the chat message and email the buyer; on failure nothing is sent.
// Returns { ok: true } or { ok: false, error }.
export async function updateOrderStatus(supabase, { order, status, sellerId }) {
  const error = await updateOrder(supabase, order.id, { status });
  if (error) {
    console.error("Status update failed:", error);
    return { ok: false, error };
  }
  const { error: msgErr } = await supabase.from("messages").insert({ order_id: order.id, sender_id: sellerId, receiver_id: order.buyer_id, body: statusChatMessage(status, order.method) });
  if (msgErr) console.error("Status chat message failed:", msgErr);
  await notify(supabase, "order_status", { order_id: order.id });
  return { ok: true };
}

const DISPUTE_OUTCOMES = {
  resolved: { status: "completed", resolution: "resolved_by_seller", body: "✅ This issue has been resolved. Thank you for your patience!" },
  refund: { status: "cancelled", resolution: "refund_offered", body: "💰 A refund has been offered for this order. Please arrange directly." },
};

// Seller closes a dispute: "resolved" completes the order, "refund" cancels it, and the
// buyer is emailed the new status once it has saved.
// The dispute is closed first, then the order: if the order update fails the buttons
// stay on screen, and pressing again is safe (no open dispute is left to close).
export async function resolveDispute(supabase, { order, sellerId, outcome }) {
  const o = DISPUTE_OUTCOMES[outcome];
  const { error: dErr } = await supabase.from("disputes")
    .update({ status: "resolved", resolution: o.resolution, resolved_at: new Date().toISOString() })
    .eq("order_id", order.id).eq("status", "open");
  if (dErr) {
    console.error("Dispute update failed:", dErr);
    return { ok: false, error: dErr };
  }
  const error = await updateOrder(supabase, order.id, { status: o.status });
  if (error) {
    console.error("Order update failed:", error);
    return { ok: false, error };
  }
  const { error: msgErr } = await supabase.from("messages").insert({ order_id: order.id, sender_id: sellerId, receiver_id: order.buyer_id, body: o.body });
  if (msgErr) console.error("Dispute chat message failed:", msgErr);
  // Item 21: email the buyer the outcome ("Order complete" or "Order cancelled").
  await notify(supabase, "order_status", { order_id: order.id });
  return { ok: true };
}

const REASON_LABELS = { wrong_item: "wrong item received", quality_issue: "quality not as described", damaged: "item arrived damaged", not_received: "order not received", other: "an issue" };

// Buyer reports an issue: record the dispute, mark the order disputed, tell the seller.
// The dispute is saved first so the order is never "disputed" without one; if that
// fails, nothing else happens and the buyer can try again.
export async function reportIssue(supabase, { order, buyerId, reason, description }) {
  const text = description.trim();
  const { error: dErr } = await supabase.from("disputes").insert({ order_id: order.id, buyer_id: buyerId, seller_id: order.seller_id, reason, description: text });
  if (dErr) {
    console.error("Dispute insert failed:", dErr);
    return { ok: false, error: dErr };
  }
  const error = await updateOrder(supabase, order.id, { status: "disputed" });
  if (error) {
    console.error("Order update failed:", error);
    return { ok: false, error };
  }
  const { error: msgErr } = await supabase.from("messages").insert({ order_id: order.id, sender_id: buyerId, receiver_id: order.seller_id,
    body: `⚠️ Issue reported: ${REASON_LABELS[reason] || "an issue"}. "${text.slice(0, 200)}". Please respond to resolve this.` });
  if (msgErr) console.error("Issue chat message failed:", msgErr);
  await notify(supabase, "dispute", { order_id: order.id });
  return { ok: true };
}
