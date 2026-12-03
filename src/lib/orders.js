// Order flow logic. Extracted from App.jsx so it can be unit tested.
// Functions take the Supabase client as their first argument; UI concerns
// (toasts, reloading lists) stay in App.jsx.
import { sendEmailIfEnabled, emailHtml, ctaButton } from "./email.js";

export const DELIVERY_FEE = 8.5;
export const STATUS_FLOW = ["pending", "confirmed", "ready", "completed"];

const methodLabel = method => (method === "pickup" ? "📦 Pickup" : "🚗 Delivery");

// Cart lines -> { [sellerId]: { seller, items: [{ item, qty }] } }, in first-seen order.
export function groupCartBySeller(items) {
  const grouped = {};
  items.forEach(({ seller, item, qty }) => {
    if (!grouped[seller.id]) grouped[seller.id] = { seller, items: [] };
    grouped[seller.id].items.push({ item, qty });
  });
  return grouped;
}

// Total stored on one seller's order row.
export function sellerOrderTotal(lines, method) {
  return lines.reduce((s, i) => s + i.item.price * i.qty, 0) + (method === "delivery" ? DELIVERY_FEE : 0);
}

// Creates one order (+ order_items) per seller.
// Returns { ok: true, placed: [{ g, total }] } or { ok: false, placed } where
// `placed` lists the orders that were already written before the failure.
export async function createOrders(supabase, { buyerId, items, method, addr }) {
  const placed = [];
  for (const g of Object.values(groupCartBySeller(items))) {
    const total = sellerOrderTotal(g.items, method);
    const { data: ord, error } = await supabase.from("orders")
      .insert({ buyer_id: buyerId, seller_id: g.seller.id, method, delivery_address: addr, total, notes: "" })
      .select().single();
    if (error || !ord) return { ok: false, placed };
    const { error: itemErr } = await supabase.from("order_items").insert(g.items.map(i => ({
      order_id: ord.id, menu_item_id: i.item.id, item_name: i.item.name, quantity: i.qty, unit_price: i.item.price,
    })));
    if (itemErr) return { ok: false, placed };
    placed.push({ g, total, orderId: ord.id });
  }
  return { ok: true, placed };
}

export function newOrderSellerEmail({ lines, method, total }) {
  const itemList = lines.map(i => `${i.qty}× ${i.item.name}`).join(", ");
  return {
    subject: "🛒 New order on HomeBaked!",
    html: emailHtml("You have a new order!",
      `<p>Someone just ordered from your kitchen:</p>
               <p style="background:#fef3c7;padding:12px;border-radius:8px"><strong>${itemList}</strong></p>
               <p><strong>Method:</strong> ${methodLabel(method)}<br/>
               <strong>Total:</strong> ${total.toFixed(2)}</p>
               <p>Log in to confirm and manage the order.</p>
               ${ctaButton("View Order", 8)}`),
  };
}

export function orderConfirmedBuyerEmail({ sellerName, lines, method, total }) {
  return {
    subject: "✅ Order confirmed — HomeBaked",
    html: emailHtml("Your order is confirmed!",
      `<p>Thanks for ordering from <strong>${sellerName}</strong>!</p>
             <p style="background:#fef3c7;padding:12px;border-radius:8px">${lines.map(i => `${i.qty}× ${i.item.name}`).join("<br/>")}</p>
             <p><strong>Method:</strong> ${methodLabel(method)}<br/>
             <strong>Total:</strong> ${total.toFixed(2)}</p>
             <p>The seller will confirm your order shortly. You can message them in the app.</p>
             ${ctaButton("View Order", 8)}`),
  };
}

// Background: email each seller about their new order, and the buyer a confirmation.
// Never throws — a failure for one seller must not stop the others.
export async function sendOrderEmails(supabase, placed, method, buyerId, buyerEmail) {
  for (const { g, total } of placed) {
    try {
      const { data: sellerProfile } = await supabase.from("profiles").select("email").eq("id", g.seller.id).single();
      if (sellerProfile?.email) {
        const em = newOrderSellerEmail({ lines: g.items, method, total });
        await sendEmailIfEnabled(supabase, g.seller.id, "email_new_order", sellerProfile.email, em.subject, em.html);
      }
      const em = orderConfirmedBuyerEmail({ sellerName: g.seller.name, lines: g.items, method, total });
      await sendEmailIfEnabled(supabase, buyerId, "email_order_update", buyerEmail, em.subject, em.html);
    } catch (e) {
      console.error("[sendOrderEmails] Failed for seller", g.seller.id, e);
    }
  }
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

// Email sent to the buyer on a status change, or null if that status sends none.
export function statusEmail(status, method, sellerName) {
  const statusMessages = {
    confirmed: { subject: "✅ Order confirmed — HomeBaked", title: "Your order has been confirmed!", body: `<p>Great news! <strong>${sellerName}</strong> has confirmed your order.</p><p>They'll let you know when it's ready.</p>` },
    ready: method === "pickup"
      ? { subject: "📦 Ready for pickup — HomeBaked", title: "Your order is ready for pickup!", body: `<p>Your order from <strong>${sellerName}</strong> is ready to collect.</p><p>Contact the seller to arrange pickup.</p>` }
      : { subject: "🚗 Out for delivery — HomeBaked", title: "Your order is on its way!", body: `<p>Your order from <strong>${sellerName}</strong> is out for delivery.</p>` },
    completed: { subject: "🍰 Order complete — HomeBaked", title: "Order complete!", body: `<p>Your order from <strong>${sellerName}</strong> has been marked complete.</p><p>Thanks for supporting a local baker!</p>` },
    cancelled: { subject: "Order cancelled — HomeBaked", title: "Your order has been cancelled", body: `<p>Unfortunately your order from <strong>${sellerName}</strong> has been cancelled.</p><p>Please message the seller for more details.</p>` },
  };
  const em = statusMessages[status];
  if (!em) return null;
  return { subject: em.subject, html: emailHtml(em.title, em.body + ctaButton("View Order")) };
}

// Seller moves an order to `status`: update row, post chat message, email buyer.
export async function updateOrderStatus(supabase, { order, status, sellerId, sellerName }) {
  await supabase.from("orders").update({ status }).eq("id", order.id);
  await supabase.from("messages").insert({ order_id: order.id, sender_id: sellerId, receiver_id: order.buyer_id, body: statusChatMessage(status, order.method) });
  const { data: buyerProfile } = await supabase.from("profiles").select("email").eq("id", order.buyer_id).single();
  if (buyerProfile?.email) {
    const em = statusEmail(status, order.method, sellerName);
    if (em) await sendEmailIfEnabled(supabase, order.buyer_id, "email_order_update", buyerProfile.email, em.subject, em.html);
  }
}
