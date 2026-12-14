// Request handler for the send-notification edge function.
// Kept free of Deno globals so it can be unit tested under Node (see tests/).
//
// The browser sends only an event, e.g. { type: "new_order", order_id }. This function
// checks who is calling, loads the order/message/dispute itself, decides who gets the
// email, checks that person's notification_prefs, builds the email from templates and
// sends it with Resend. The browser never supplies an address, subject or HTML.
import {
  newOrderSellerEmail, orderReceivedBuyerEmail, statusEmail, newMessageEmail, disputeEmail, deletionRequestOwnerEmail, deletionCancelledOwnerEmail, type Email,
  adminCancelledOrderEmail,
} from "../_shared/templates.ts";

// The sender comes only from EMAIL_FROM: there is no default. HomeBaked hasn't bought a
// domain yet, so a built-in address would point at a domain someone else could register.
// Without a sender the function logs an error and sends nothing (see deliver()).
// TODO(domain): set EMAIL_FROM to an address at the domain once it is bought and verified.
// Links in emails use APP_URL, a host we control.
export const DEFAULT_APP_URL = "https://home-bake.pages.dev";
// Production and dev sites only. Local development adds http://localhost:5173 through the
// ALLOWED_ORIGINS setting on the dev project (D-3).
export const DEFAULT_ALLOWED_ORIGINS = [
  "https://home-bake.pages.dev",
  "https://dev.home-bake.pages.dev",
];
// Max message emails one person can trigger to the same recipient per hour (item 18).
// Only new_message is limited: order and dispute emails are already capped by dedupe
// (one email per order, per status, per dispute), so a busy seller is never blocked.
export const MESSAGE_RATE_LIMIT_PER_HOUR = 20;
// A claim still 'pending' after this long belongs to a request that crashed mid-send,
// so the email can be claimed and sent again.
export const PENDING_CLAIM_TIMEOUT_MS = 10 * 60 * 1000;
// Owner alerts for deletion requests, per user per day (cancel and ask again repeatedly
// must not flood the owner's inbox).
export const DELETION_ALERTS_PER_DAY = 3;

export type PrefKey = "email_new_order" | "email_order_update" | "email_new_message" | "email_dispute";
export type Order = {
  id: string; buyer_id: string; seller_id: string; method: string; status: string; total: number; delivery_fee?: number;
  items: { item_name: string; quantity: number }[];
  // Order timing. The notes text never reaches this function (Security: notes stay in-app);
  // only whether there is one.
  fulfil_date?: string | null; fulfil_window?: string | null; has_notes?: boolean;
};
export type Profile = { email: string | null; first_name: string | null; name: string | null };
export type Message = { id: string; order_id: string | null; sender_id: string; receiver_id: string; body: string };
export type Dispute = { id: string; order_id: string; buyer_id: string; seller_id: string; reason: string; description: string };

// Everything the handler needs from the database. index.ts implements it with a
// service-role Supabase client; tests pass an in-memory fake.
export interface Db {
  getOrder(id: string): Promise<Order | null>;
  getProfile(id: string): Promise<Profile | null>;
  // true/false from the user's notification_prefs row, or null when they have no row.
  getPref(userId: string, key: PrefKey): Promise<boolean | null>;
  getMessage(id: string): Promise<Message | null>;
  getLatestDispute(orderId: string, buyerId: string): Promise<Dispute | null>;
  // The user's pending account deletion request time, or null.
  getDeletionRequest(userId: string): Promise<string | null>;
  // The user's most recent cancelled deletion request, or null.
  getLatestDeletionCancellation(userId: string): Promise<{ requested_at: string; cancelled_at: string } | null>;
  // true when admin_audit has a cancel_order row for this order (admin_cancelled_order).
  adminCancelledOrder(orderId: string): Promise<boolean>;
  // Emails of this type logged for this user (as the caller) since sinceIso.
  countRecentEmailsOfType(type: string, userId: string, sinceIso: string): Promise<number>;
  // Message emails sender -> recipient logged since sinceIso (for the rate limit).
  countRecentMessageEmails(senderId: string, recipientId: string, sinceIso: string): Promise<number>;
  // Claims one email (one recipient of one event) before it is sent, as a 'pending' row.
  // Returns false if it was already sent, or another request is sending it right now.
  // A 'pending' row created before staleBeforeIso is from a crashed request and is replaced.
  claimEmail(entry: ClaimEntry, staleBeforeIso: string): Promise<boolean>;
  // Resend accepted the email (or it was skipped): the claim becomes 'sent' for good.
  markEmailSent(dedupeKey: string): Promise<void>;
  // Sending failed: drop the claim so the same event can be retried (item 17).
  releaseEmail(dedupeKey: string): Promise<void>;
}

export type ClaimEntry = { user_id: string; recipient_id: string; type: string; dedupe_key: string };

type Deps = {
  apiKey: string;
  db: Db;
  // Returns the user id for a valid access token, or null.
  getUserId: (token: string) => Promise<string | null>;
  // is_admin() run with the caller's own token (Security R4). Missing: never an admin.
  isAdmin?: (token: string) => Promise<boolean>;
  // Sender address from EMAIL_FROM. Missing or empty: nothing is sent.
  from?: string;
  // Where owner alerts go (OWNER_ALERT_EMAIL). Missing or empty: no owner alerts.
  ownerAlertEmail?: string;
  appUrl?: string;
  allowedOrigins?: string[];
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

// key identifies this one email, e.g. "new_order:<order id>:seller", so a retry
// resends only the emails that failed.
// to: a fixed address (owner alerts). Those skip the user's prefs and profile email.
type Job = { key: string; userId: string; pref?: PrefKey; to?: string; email: Email };

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function requireId(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (typeof v !== "string" || !UUID.test(v)) throw new HttpError(400, `${key} must be a uuid`);
  return v;
}

export function createHandler({
  apiKey, db, getUserId, isAdmin = async () => false,
  from = "", ownerAlertEmail = "", appUrl = DEFAULT_APP_URL, allowedOrigins = DEFAULT_ALLOWED_ORIGINS,
  fetchImpl = fetch, now = () => new Date(),
}: Deps) {
  const corsFor = (req: Request): Record<string, string> => {
    const origin = req.headers.get("Origin");
    return {
      "Access-Control-Allow-Origin": origin && allowedOrigins.includes(origin) ? origin : allowedOrigins[0],
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
    };
  };

  const json = (req: Request, status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsFor(req), "Content-Type": "application/json" } });

  async function loadOrder(orderId: string) {
    const order = await db.getOrder(orderId);
    if (!order) throw new HttpError(404, "order not found");
    return order;
  }

  // Each event returns the emails to send. Every email has its own key, so a replay of the
  // same event (e.g. calling new_order twice) does not email anyone twice.
  const events: Record<string, (body: Record<string, unknown>, callerId: string, token: string) => Promise<Job[]>> = {
    async new_order(body, callerId) {
      const order = await loadOrder(requireId(body, "order_id"));
      if (order.buyer_id !== callerId) throw new HttpError(403, "only the buyer can notify a new order");
      const seller = await db.getProfile(order.seller_id);
      const lines = order.items.map(i => ({ name: i.item_name, qty: i.quantity }));
      return [
        { key: `new_order:${order.id}:seller`, userId: order.seller_id, pref: "email_new_order", email: newOrderSellerEmail(appUrl, { lines, method: order.method, deliveryFee: order.delivery_fee, total: order.total, fulfilDate: order.fulfil_date, fulfilWindow: order.fulfil_window, hasNotes: !!order.has_notes }) },
        { key: `new_order:${order.id}:buyer`, userId: order.buyer_id, pref: "email_order_update", email: orderReceivedBuyerEmail(appUrl, { deliveryFee: order.delivery_fee, sellerName: seller?.name || "your baker", lines, method: order.method, total: order.total, fulfilDate: order.fulfil_date, fulfilWindow: order.fulfil_window, hasNotes: !!order.has_notes }) },
      ];
    },

    async order_status(body, callerId) {
      const order = await loadOrder(requireId(body, "order_id"));
      if (order.seller_id !== callerId) throw new HttpError(403, "only the seller can notify a status change");
      const seller = await db.getProfile(order.seller_id);
      const email = statusEmail(appUrl, order.status, order.method, seller?.name || "your baker");
      return email ? [{ key: `order_status:${order.id}:${order.status}`, userId: order.buyer_id, pref: "email_order_update", email }] : [];
    },

    // Admin Dashboard (owner's decision A): an admin cancelled the order; email both parties.
    // Only an admin (is_admin() with their own token) can send it, only for an order that
    // admin_audit shows an admin cancelled, and each person gets it once.
    async admin_order_cancelled(body, _callerId, token) {
      let admin = false;
      try { admin = await isAdmin(token); } catch { admin = false; }
      if (!admin) throw new HttpError(403, "admin only");
      const order = await loadOrder(requireId(body, "order_id"));
      if (order.status !== "cancelled" || !(await db.adminCancelledOrder(order.id))) throw new HttpError(409, "this order wasn't cancelled by an admin");
      const [buyer, seller] = await Promise.all([order.buyer_id ? db.getProfile(order.buyer_id) : null, order.seller_id ? db.getProfile(order.seller_id) : null]);
      const jobs: Job[] = [];
      if (order.buyer_id) jobs.push({ key: `admin_order_cancelled:${order.id}:buyer`, userId: order.buyer_id, pref: "email_order_update", email: adminCancelledOrderEmail(appUrl, { recipientRole: "buyer", orderId: order.id, otherName: seller?.name }) });
      if (order.seller_id) jobs.push({ key: `admin_order_cancelled:${order.id}:seller`, userId: order.seller_id, pref: "email_order_update", email: adminCancelledOrderEmail(appUrl, { recipientRole: "seller", orderId: order.id, otherName: buyer?.name || [buyer?.first_name].filter(Boolean).join(" ") || null }) });
      return jobs;
    },

    async new_message(body, callerId) {
      const msg = await db.getMessage(requireId(body, "message_id"));
      if (!msg) throw new HttpError(404, "message not found");
      if (msg.sender_id !== callerId) throw new HttpError(403, "only the sender can notify a message");
      if (!msg.order_id) throw new HttpError(400, "message is not about an order");
      const order = await loadOrder(msg.order_id);
      const parties = [order.buyer_id, order.seller_id];
      if (!parties.includes(msg.sender_id) || !parties.includes(msg.receiver_id) || msg.sender_id === msg.receiver_id) {
        throw new HttpError(403, "message is not between this order's buyer and seller");
      }
      const [sender, recipient] = await Promise.all([db.getProfile(msg.sender_id), db.getProfile(msg.receiver_id)]);
      const since = new Date(now().getTime() - 60 * 60 * 1000).toISOString();
      if (await db.countRecentMessageEmails(msg.sender_id, msg.receiver_id, since) >= MESSAGE_RATE_LIMIT_PER_HOUR) {
        throw new HttpError(429, "too many message emails to this person, try again later");
      }
      return [{ key: `new_message:${msg.id}`, userId: msg.receiver_id, pref: "email_new_message", email: newMessageEmail(appUrl, { recipientFirstName: recipient?.first_name, senderFirstName: sender?.first_name, orderId: order.id, body: msg.body }) }];
    },

    async dispute(body, callerId) {
      const order = await loadOrder(requireId(body, "order_id"));
      if (order.buyer_id !== callerId) throw new HttpError(403, "only the buyer can report an issue");
      const dispute = await db.getLatestDispute(order.id, callerId);
      if (!dispute) throw new HttpError(404, "dispute not found");
      const [buyer, seller] = await Promise.all([db.getProfile(order.buyer_id), db.getProfile(order.seller_id)]);
      return [{ key: `dispute:${dispute.id}`, userId: order.seller_id, pref: "email_dispute", email: disputeEmail(appUrl, { sellerFirstName: seller?.first_name, buyerFirstName: buyer?.first_name, orderId: order.id, reason: dispute.reason, description: dispute.description }) }];
    },

    // Batch 28-37, item 3(c): the caller just requested account deletion; alert the owner.
    // Only the caller's own pending request counts, and each request alerts once.
    async account_deletion(_body, callerId) {
      const owner = ownerAlertEmail.trim();
      if (!owner) throw new HttpError(503, "owner alerts are not set up");
      const requestedAt = await db.getDeletionRequest(callerId);
      if (!requestedAt) throw new HttpError(404, "no deletion request");
      const since = new Date(now().getTime() - 24 * 60 * 60 * 1000).toISOString();
      if (await db.countRecentEmailsOfType("account_deletion", callerId, since) >= DELETION_ALERTS_PER_DAY) {
        throw new HttpError(429, "too many deletion alerts, try again later");
      }
      const profile = await db.getProfile(callerId);
      return [{ key: `account_deletion:${callerId}:${new Date(requestedAt).getTime()}`, userId: callerId, to: owner, email: deletionRequestOwnerEmail(appUrl, { userId: callerId, email: profile?.email ?? null, name: profile?.name ?? null, requestedAt }) }];
    },

    // Follow-up (a): the caller just cancelled their request; tell the owner not to delete.
    // Only fires when the caller has a recorded cancellation and no pending request.
    async account_deletion_cancelled(_body, callerId) {
      const owner = ownerAlertEmail.trim();
      if (!owner) throw new HttpError(503, "owner alerts are not set up");
      if (await db.getDeletionRequest(callerId)) throw new HttpError(409, "deletion request is still pending");
      const c = await db.getLatestDeletionCancellation(callerId);
      if (!c) throw new HttpError(404, "no cancelled deletion request");
      const since = new Date(now().getTime() - 24 * 60 * 60 * 1000).toISOString();
      if (await db.countRecentEmailsOfType("account_deletion_cancelled", callerId, since) >= DELETION_ALERTS_PER_DAY) {
        throw new HttpError(429, "too many deletion alerts, try again later");
      }
      const profile = await db.getProfile(callerId);
      return [{ key: `account_deletion_cancelled:${callerId}:${new Date(c.requested_at).getTime()}`, userId: callerId, to: owner, email: deletionCancelledOwnerEmail(appUrl, { userId: callerId, email: profile?.email ?? null, name: profile?.name ?? null, requestedAt: c.requested_at, cancelledAt: c.cancelled_at }) }];
    },
  };

  async function send(job: Job) {
    let to = job.to;
    if (!to) {
      const pref = job.pref ? await db.getPref(job.userId, job.pref) : null;
      if (pref === false) return { status: 200, skipped: "opted_out" };
      const profile = await db.getProfile(job.userId);
      if (!profile?.email) return { status: 200, skipped: "no_email" };
      to = profile.email;
    }
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to, subject: job.email.subject, html: job.email.html }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) console.error("Resend error:", job.key, res.status, JSON.stringify(data));
    return { status: res.status, id: (data as { id?: string } | null)?.id };
  }

  // Claim, send, then record success. A failed send releases the claim, so calling the
  // same event again retries only the emails that did not go out.
  async function deliver(job: Job, callerId: string, type: string) {
    // No sender configured: send nothing and claim nothing, so the email can still go out
    // once EMAIL_FROM is set and the event is sent again.
    if (!from.trim()) {
      console.error("EMAIL_FROM is not set: not sending", job.key);
      return { status: 503, skipped: "no_sender" };
    }
    const staleBefore = new Date(now().getTime() - PENDING_CLAIM_TIMEOUT_MS).toISOString();
    if (!(await db.claimEmail({ user_id: callerId, recipient_id: job.userId, type, dedupe_key: job.key }, staleBefore))) {
      return { status: 200, skipped: "duplicate" };
    }
    let result;
    try {
      result = await send(job);
    } catch (e) {
      console.error("Email failed, will allow retry:", job.key, e);
      await db.releaseEmail(job.key);
      throw e;
    }
    if (result.status >= 400) {
      console.error("Email failed, will allow retry:", job.key, result.status);
      await db.releaseEmail(job.key);
    } else {
      await db.markEmailSent(job.key);
    }
    return result;
  }

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsFor(req) });
    if (req.method !== "POST") return json(req, 405, { error: "method not allowed" });

    try {
      const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const callerId = token ? await getUserId(token) : null;
      if (!callerId) throw new HttpError(401, "sign in required");

      let body: Record<string, unknown>;
      try {
        body = await req.json();
      } catch {
        throw new HttpError(400, "body must be JSON");
      }
      if (!body || typeof body !== "object") throw new HttpError(400, "body must be a JSON object");
      const event = typeof body.type === "string" && Object.hasOwn(events, body.type) ? events[body.type] : null;
      if (!event) throw new HttpError(400, "unknown type");

      const jobs = await event(body, callerId, token);
      const results: { status: number; skipped?: string; id?: string }[] = [];
      for (const job of jobs) results.push(await deliver(job, callerId, body.type as string));
      if (results.length && results.every(r => r.skipped === "duplicate")) {
        return json(req, 200, { duplicate: true, results: [] });
      }
      const failed = results.find(r => r.status >= 400);
      return json(req, failed ? failed.status : 200, { results });
    } catch (e) {
      if (e instanceof HttpError) return json(req, e.status, { error: e.message });
      console.error("send-notification error:", e);
      return json(req, 500, { error: "internal error" });
    }
  };
}
