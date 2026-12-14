// Email templates for the send-notification and delete-account edge functions.
// Pure functions with no Deno globals, so they are unit tested under Node (see tests/).
// Every value that came from a user (names, item names, messages, dispute text) is
// escaped with escapeHtml before it goes into the HTML.

export type Line = { name: string; qty: number };
export type Email = { subject: string; html: string };

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const money = (v: unknown) => "$" + Number(v || 0).toFixed(2);

const methodLabel = (method: string) => (method === "pickup" ? "📦 Pickup" : "🚗 Delivery");
const shortId = (id: string) => escapeHtml(String(id).slice(0, 8));

export function emailHtml(appUrl: string, title: string, body: string): string {
  const host = escapeHtml(appUrl.replace(/^https?:\/\//, "").replace(/\/$/, ""));
  return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px">
      <div style="margin-bottom:20px"><span style="font-size:22px;font-weight:800"><span style="color:#c2410c">Home</span>Baked</span></div>
      <h2 style="font-size:18px;margin:0 0 12px">${title}</h2>
      <div style="font-size:14px;line-height:1.7;color:#44403c">${body}</div>
      <div style="margin-top:28px;padding-top:16px;border-top:1px solid #e7e5e4;font-size:11px;color:#a8a29e">
        HomeBaked · <a href="${escapeHtml(appUrl)}" style="color:#c2410c">${host}</a>
      </div>
    </div>`;
}

export function ctaButton(appUrl: string, label: string, marginTop = 12): string {
  return `<a href="${escapeHtml(appUrl)}" style="display:inline-block;margin-top:${marginTop}px;padding:10px 20px;background:#c2410c;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">${label}</a>`;
}

// Order timing: "Pickup Fri 18 Dec, Morning (8–12)", built only from the stored date and
// window id (never from client text). Anything unexpected gives "" and the line is left out.
const WINDOW_LABELS: Record<string, string> = { morning: "Morning (8–12)", afternoon: "Afternoon (12–5)", evening: "Evening (5–8)" };
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function fulfilText(method: string, date?: string | null, window?: string | null): string {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !window || !WINDOW_LABELS[window]) return "";
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return "";
  return `${method === "delivery" ? "Delivery" : "Pickup"} ${DAY_SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]}, ${WINDOW_LABELS[window]}`;
}
type Timing = { fulfilDate?: string | null; fulfilWindow?: string | null; hasNotes?: boolean };
const whenLine = (method: string, t: Timing) => {
  const w = fulfilText(method, t.fulfilDate, t.fulfilWindow);
  return w ? `<strong>When:</strong> ${escapeHtml(w)}<br/>` : "";
};

// Delivery orders show the fee stored on the order (20261214000400), "Free" when $0.
const feeLine = (method: string, fee?: number) =>
  method === "delivery" && typeof fee === "number" && Number.isFinite(fee) ? `<strong>Delivery fee:</strong> ${fee > 0 ? money(fee) : "Free"}<br/>` : "";

export function newOrderSellerEmail(appUrl: string, { lines, method, total, deliveryFee, ...timing }: { lines: Line[]; method: string; total: number; deliveryFee?: number } & Timing): Email {
  const itemList = lines.map(l => `${l.qty}× ${escapeHtml(l.name)}`).join(", ");
  return {
    subject: "🛒 New order on HomeBaked!",
    html: emailHtml(appUrl, "You have a new order!",
      `<p>Someone just ordered from your kitchen:</p>
               <p style="background:#fef3c7;padding:12px;border-radius:8px"><strong>${itemList}</strong></p>
               <p>${whenLine(method, timing)}<strong>Method:</strong> ${methodLabel(method)}<br/>
               ${feeLine(method, deliveryFee)}<strong>Total:</strong> ${money(total)}</p>
               ${timing.hasNotes ? "<p>The buyer left a note. Open the app to read it.</p>" : ""}
               <p>Log in to confirm and manage the order.</p>
               ${ctaButton(appUrl, "View Order", 8)}`),
  };
}

// Email to the buyer when they place an order (item 14). The order is not confirmed yet:
// only the seller's Confirm sends "Order confirmed" (statusEmail below).
export function orderReceivedBuyerEmail(appUrl: string, { sellerName, lines, method, total, deliveryFee, ...timing }: { sellerName: string; lines: Line[]; method: string; total: number; deliveryFee?: number } & Timing): Email {
  return {
    subject: "🧾 Order received — HomeBaked",
    html: emailHtml(appUrl, escapeHtml(`We've sent your order to ${sellerName}`),
      `<p style="background:#fef3c7;padding:12px;border-radius:8px">${lines.map(l => `${l.qty}× ${escapeHtml(l.name)}`).join("<br/>")}</p>
             <p>${whenLine(method, timing)}<strong>Method:</strong> ${methodLabel(method)}<br/>
             ${feeLine(method, deliveryFee)}<strong>Total:</strong> ${money(total)}</p>
             ${timing.hasNotes ? "<p>Your note to the kitchen is saved with the order. You can see it in the app.</p>" : ""}
             <p>${escapeHtml(`${sellerName} will confirm your order soon. We'll email you when they do.`)}</p>
             <p>You can message them in the app.</p>
             ${ctaButton(appUrl, "View Order", 8)}`),
  };
}

// Email to the buyer when the seller changes the order's status, or null if that status sends none.
export function statusEmail(appUrl: string, status: string, method: string, sellerName: string): Email | null {
  const s = `<strong>${escapeHtml(sellerName)}</strong>`;
  const statusMessages: Record<string, { subject: string; title: string; body: string }> = {
    confirmed: { subject: "✅ Order confirmed — HomeBaked", title: "Your order has been confirmed!", body: `<p>Great news! ${s} has confirmed your order.</p><p>They'll let you know when it's ready.</p>` },
    ready: method === "pickup"
      ? { subject: "📦 Ready for pickup — HomeBaked", title: "Your order is ready for pickup!", body: `<p>Your order from ${s} is ready to collect.</p><p>Contact the seller to arrange pickup.</p>` }
      : { subject: "🚗 Out for delivery — HomeBaked", title: "Your order is on its way!", body: `<p>Your order from ${s} is out for delivery.</p>` },
    completed: { subject: "🍰 Order complete — HomeBaked", title: "Order complete!", body: `<p>Your order from ${s} has been marked complete.</p><p>Thanks for supporting a local baker!</p>` },
    cancelled: { subject: "Order cancelled — HomeBaked", title: "Your order has been cancelled", body: `<p>Unfortunately your order from ${s} has been cancelled.</p><p>Please message the seller for more details.</p>` },
  };
  const em = statusMessages[status];
  if (!em) return null;
  return { subject: em.subject, html: emailHtml(appUrl, em.title, em.body + ctaButton(appUrl, "View Order")) };
}

export function newMessageEmail(appUrl: string, { recipientFirstName, senderFirstName, orderId, body }: { recipientFirstName?: string | null; senderFirstName?: string | null; orderId: string; body: string }): Email {
  return {
    subject: "💬 New message on HomeBaked",
    html: emailHtml(appUrl, "You have a new message",
      `<p>Hi ${escapeHtml(recipientFirstName || "there")},</p>
             <p><strong>${escapeHtml(senderFirstName || "Someone")}</strong> sent you a message about order #${shortId(orderId)}:</p>
             <p style="background:#f5f5f4;padding:12px;border-radius:8px;font-style:italic">"${escapeHtml(String(body).slice(0, 200))}"</p>
             ${ctaButton(appUrl, "Reply in App")}`),
  };
}

export const DISPUTE_REASONS: Record<string, string> = {
  wrong_item: "wrong item received",
  quality_issue: "quality not as described",
  damaged: "item arrived damaged",
  not_received: "order not received",
  other: "an issue",
};

export function disputeEmail(appUrl: string, { sellerFirstName, buyerFirstName, orderId, reason, description }: { sellerFirstName?: string | null; buyerFirstName?: string | null; orderId: string; reason: string; description: string }): Email {
  return {
    subject: "⚠️ A buyer has reported an issue — HomeBaked",
    html: emailHtml(appUrl, "A buyer reported an issue with their order",
      `<p>Hi ${escapeHtml(sellerFirstName || "there")},</p>
                   <p><strong>${escapeHtml(buyerFirstName || "A buyer")}</strong> has reported an issue with order #${shortId(orderId)}:</p>
                   <p><strong>Reason:</strong> ${escapeHtml(DISPUTE_REASONS[reason] || reason)}</p>
                   <p style="background:#fef2f2;padding:12px;border-radius:8px">"${escapeHtml(String(description).slice(0, 300))}"</p>
                   <p>Please log in and message the buyer to resolve this.</p>
                   ${ctaButton(appUrl, "Respond Now")}`),
  };
}

// Batch 28-37, item 3(c): tells the owner (OWNER_ALERT_EMAIL) about a new deletion request.
export function deletionRequestOwnerEmail(appUrl: string, { userId, email, name, requestedAt }: { userId: string; email: string | null; name: string | null; requestedAt: string }): Email {
  const at = new Date(requestedAt);
  const by = new Date(at.getTime() + 30 * 24 * 60 * 60 * 1000);
  const day = (d: Date) => d.toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "Australia/Perth" });
  return {
    subject: "Account deletion request — HomeBaked",
    html: emailHtml(appUrl, "A user asked us to delete their account",
      `<p><strong>${escapeHtml(name || "A user")}</strong> (${escapeHtml(email || "no email")}) requested account deletion on ${escapeHtml(day(at))}.</p>
                   <p>Delete the account by <strong>${escapeHtml(day(by))}</strong>.</p>
                   <p style="color:#78716c;font-size:13px">User id: ${escapeHtml(userId)}. Pending requests are in the account_deletion_requests table (Supabase SQL editor).</p>`),
  };
}

// Follow-up (a): tells the owner a user withdrew their deletion request.
export function deletionCancelledOwnerEmail(appUrl: string, { userId, email, name, requestedAt, cancelledAt }: { userId: string; email: string | null; name: string | null; requestedAt: string; cancelledAt: string }): Email {
  const day = (d: string) => new Date(d).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "Australia/Perth" });
  return {
    subject: "Deletion request cancelled — HomeBaked",
    html: emailHtml(appUrl, "A user cancelled their deletion request",
      `<p><strong>${escapeHtml(name || "A user")}</strong> (${escapeHtml(email || "no email")}) cancelled the deletion request they made on ${escapeHtml(day(requestedAt))}.</p>
                   <p><strong>Do not delete this account.</strong> Cancelled on ${escapeHtml(day(cancelledAt))}.</p>
                   <p style="color:#78716c;font-size:13px">User id: ${escapeHtml(userId)}. The request is no longer in the account_deletion_requests table.</p>`),
  };
}

// Batch 2, item 3(d): an open order was cancelled because the other person deleted their
// account. Sent by the delete-account function to the person who is left.
export function accountDeletedOrderCancelledEmail(appUrl: string, { recipientRole, orderId, otherName }: { recipientRole: "buyer" | "seller"; orderId: string; otherName?: string | null }): Email {
  const who = recipientRole === "buyer"
    ? `${escapeHtml(otherName || "The baker")} has closed their HomeBaked account`
    : "The buyer has closed their HomeBaked account";
  return {
    subject: "Order cancelled — HomeBaked",
    html: emailHtml(appUrl, recipientRole === "buyer" ? "Your order has been cancelled" : "An order has been cancelled",
      `<p>${who}, so order #${shortId(orderId)} has been cancelled.</p>
                   <p>${recipientRole === "buyer"
                     ? "If you'd already arranged payment, please sort it out directly with the baker."
                     : "If you'd already arranged payment, please sort it out directly with the buyer."}</p>
                   ${ctaButton(appUrl, "View Orders")}`),
  };
}

// Owner's decision A (11 Dec): an admin cancelled the order. Sent to both the buyer and the
// seller. The admin's message to them is in the order's chat, not in this email (Security
// R12: no email HTML built from admin text).
export function adminCancelledOrderEmail(appUrl: string, { recipientRole, orderId, otherName }: { recipientRole: "buyer" | "seller"; orderId: string; otherName?: string | null }): Email {
  const other = escapeHtml(otherName || (recipientRole === "buyer" ? "the baker" : "the buyer"));
  return {
    subject: "Order cancelled — HomeBaked",
    html: emailHtml(appUrl, recipientRole === "buyer" ? "Your order has been cancelled" : "An order has been cancelled",
      `<p>The HomeBaked team has cancelled order #${shortId(orderId)} ${recipientRole === "buyer" ? "from" : "for"} <strong>${other}</strong>.</p>
                   <p>We've sent you a message about it in the app.</p>
                   ${ctaButton(appUrl, "View Order")}`),
  };
}
