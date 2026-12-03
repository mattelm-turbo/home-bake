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
    return { ok: false, placed: [], error };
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

// Seller moves an order to `status`: update row, post chat message, email buyer.
export async function updateOrderStatus(supabase, { order, status, sellerId }) {
  await supabase.from("orders").update({ status }).eq("id", order.id);
  await supabase.from("messages").insert({ order_id: order.id, sender_id: sellerId, receiver_id: order.buyer_id, body: statusChatMessage(status, order.method) });
  await notify(supabase, "order_status", { order_id: order.id });
}
