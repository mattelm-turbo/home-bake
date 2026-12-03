// Request handler for the send-notification edge function.
// Kept free of Deno globals so it can be unit tested under Node (see tests/).
//
// The browser sends only an event, e.g. { type: "new_order", order_id }. This function
// checks who is calling, loads the order/message/dispute itself, decides who gets the
// email, checks that person's notification_prefs, builds the email from templates and
// sends it with Resend. The browser never supplies an address, subject or HTML.
import {
  newOrderSellerEmail, orderConfirmedBuyerEmail, statusEmail, newMessageEmail, disputeEmail, type Email,
} from "./templates.ts";

export const DEFAULT_FROM = "HomeBaked <notifications@homebaked.com.au>";
export const DEFAULT_APP_URL = "https://home-bake.pages.dev";
export const DEFAULT_ALLOWED_ORIGINS = [
  "https://home-bake.pages.dev",
  "https://dev.home-bake.pages.dev",
  "http://localhost:5173",
];
// Max notification requests per user per hour.
export const RATE_LIMIT_PER_HOUR = 30;

export type PrefKey = "email_new_order" | "email_order_update" | "email_new_message" | "email_dispute";
export type Order = {
  id: string; buyer_id: string; seller_id: string; method: string; status: string; total: number;
  items: { item_name: string; quantity: number }[];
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
  countRecentRequests(userId: string, sinceIso: string): Promise<number>;
  // Records the request. Returns false if this dedupe_key was already logged
  // (the same event was notified before), so it is not emailed twice.
  logRequest(entry: { user_id: string; type: string; dedupe_key: string }): Promise<boolean>;
}

type Deps = {
  apiKey: string;
  db: Db;
  // Returns the user id for a valid access token, or null.
  getUserId: (token: string) => Promise<string | null>;
  from?: string;
  appUrl?: string;
  allowedOrigins?: string[];
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

type Job = { userId: string; pref: PrefKey; email: Email };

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
  apiKey, db, getUserId,
  from = DEFAULT_FROM, appUrl = DEFAULT_APP_URL, allowedOrigins = DEFAULT_ALLOWED_ORIGINS,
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

  // Each event returns the emails to send and a key that identifies the event, so a
  // replay of the same event (e.g. calling new_order twice) does not email twice.
  const events: Record<string, (body: Record<string, unknown>, callerId: string) => Promise<{ key: string; jobs: Job[] }>> = {
    async new_order(body, callerId) {
      const order = await loadOrder(requireId(body, "order_id"));
      if (order.buyer_id !== callerId) throw new HttpError(403, "only the buyer can notify a new order");
      const seller = await db.getProfile(order.seller_id);
      const lines = order.items.map(i => ({ name: i.item_name, qty: i.quantity }));
      return {
        key: `new_order:${order.id}`,
        jobs: [
          { userId: order.seller_id, pref: "email_new_order", email: newOrderSellerEmail(appUrl, { lines, method: order.method, total: order.total }) },
          { userId: order.buyer_id, pref: "email_order_update", email: orderConfirmedBuyerEmail(appUrl, { sellerName: seller?.name || "your baker", lines, method: order.method, total: order.total }) },
        ],
      };
    },

    async order_status(body, callerId) {
      const order = await loadOrder(requireId(body, "order_id"));
      if (order.seller_id !== callerId) throw new HttpError(403, "only the seller can notify a status change");
      const seller = await db.getProfile(order.seller_id);
      const email = statusEmail(appUrl, order.status, order.method, seller?.name || "your baker");
      return { key: `order_status:${order.id}:${order.status}`, jobs: email ? [{ userId: order.buyer_id, pref: "email_order_update", email }] : [] };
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
      return {
        key: `new_message:${msg.id}`,
        jobs: [{ userId: msg.receiver_id, pref: "email_new_message", email: newMessageEmail(appUrl, { recipientFirstName: recipient?.first_name, senderFirstName: sender?.first_name, orderId: order.id, body: msg.body }) }],
      };
    },

    async dispute(body, callerId) {
      const order = await loadOrder(requireId(body, "order_id"));
      if (order.buyer_id !== callerId) throw new HttpError(403, "only the buyer can report an issue");
      const dispute = await db.getLatestDispute(order.id, callerId);
      if (!dispute) throw new HttpError(404, "dispute not found");
      const [buyer, seller] = await Promise.all([db.getProfile(order.buyer_id), db.getProfile(order.seller_id)]);
      return {
        key: `dispute:${dispute.id}`,
        jobs: [{ userId: order.seller_id, pref: "email_dispute", email: disputeEmail(appUrl, { sellerFirstName: seller?.first_name, buyerFirstName: buyer?.first_name, orderId: order.id, reason: dispute.reason, description: dispute.description }) }],
      };
    },
  };

  async function send(job: Job) {
    const pref = await db.getPref(job.userId, job.pref);
    if (pref === false) return { status: 200, skipped: "opted_out" };
    const profile = await db.getProfile(job.userId);
    if (!profile?.email) return { status: 200, skipped: "no_email" };
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: profile.email, subject: job.email.subject, html: job.email.html }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) console.error("Resend error:", res.status, JSON.stringify(data));
    return { status: res.status, id: (data as { id?: string } | null)?.id };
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

      const since = new Date(now().getTime() - 60 * 60 * 1000).toISOString();
      if (await db.countRecentRequests(callerId, since) >= RATE_LIMIT_PER_HOUR) throw new HttpError(429, "too many notifications, try again later");

      const { key, jobs } = await event(body, callerId);
      if (!(await db.logRequest({ user_id: callerId, type: body.type as string, dedupe_key: key }))) {
        return json(req, 200, { duplicate: true, results: [] });
      }

      const results = [];
      for (const job of jobs) results.push(await send(job));
      const failed = results.find(r => r.status >= 400);
      return json(req, failed ? failed.status : 200, { results });
    } catch (e) {
      if (e instanceof HttpError) return json(req, e.status, { error: e.message });
      console.error("send-notification error:", e);
      return json(req, 500, { error: "internal error" });
    }
  };
}
