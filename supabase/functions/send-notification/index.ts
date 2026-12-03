// send-notification — server-side notification emails (SEC1).
//
// The client never supplies a recipient, subject or HTML. It sends an event
// type plus an id, e.g. { type: "new_order", order_id }. This function:
//   1. verifies the caller's Supabase JWT (the anon key alone is rejected),
//   2. loads the order / message / dispute with the service role,
//   3. checks the caller is the party allowed to trigger that event,
//   4. checks the recipient's notification_prefs,
//   5. builds the email from fixed templates with every value HTML-escaped.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const FROM = "HomeBaked <notifications@homebaked.com.au>";
const APP_URL = "https://home-bake.pages.dev";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type PrefKey = "email_new_order" | "email_order_update" | "email_new_message" | "email_dispute";
type Profile = { id: string; email: string | null; name: string | null; first_name: string | null };
type Email = { userId: string; prefKey: PrefKey; subject: string; html: string };

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function requireId(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_RE.test(value)) throw new HttpError(400, `Invalid ${field}`);
  return value;
}

function button(label: string): string {
  return `<a href="${APP_URL}" style="display:inline-block;margin-top:12px;padding:10px 20px;background:#c2410c;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">${escapeHtml(label)}</a>`;
}

// `title` is escaped here; `body` must already be built from escaped values.
function emailHtml(title: string, body: string): string {
  return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px">
      <div style="margin-bottom:20px"><span style="font-size:22px;font-weight:800"><span style="color:#c2410c">Home</span>Baked</span></div>
      <h2 style="font-size:18px;margin:0 0 12px">${escapeHtml(title)}</h2>
      <div style="font-size:14px;line-height:1.7;color:#44403c">${body}</div>
      <div style="margin-top:28px;padding-top:16px;border-top:1px solid #e7e5e4;font-size:11px;color:#a8a29e">
        HomeBaked · <a href="${APP_URL}" style="color:#c2410c">home-bake.pages.dev</a>
      </div>
    </div>`;
}

function shortId(id: string): string {
  return escapeHtml(id.slice(0, 8));
}

function methodLabel(method: string): string {
  return method === "pickup" ? "📦 Pickup" : "🚗 Delivery";
}

async function loadProfile(admin: SupabaseClient, id: string): Promise<Profile | null> {
  const { data } = await admin.from("profiles").select("id,email,name,first_name").eq("id", id).maybeSingle();
  return data as Profile | null;
}

async function loadOrder(admin: SupabaseClient, orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select("id,buyer_id,seller_id,method,total,status,order_items(item_name,quantity)")
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw new Error(`order lookup failed: ${error.message}`);
  if (!data) throw new HttpError(404, "Order not found");
  return data as {
    id: string;
    buyer_id: string;
    seller_id: string;
    method: string;
    total: number;
    status: string;
    order_items: { item_name: string; quantity: number }[] | null;
  };
}

// Same default as before: no prefs row => send.
async function prefEnabled(admin: SupabaseClient, userId: string, prefKey: PrefKey): Promise<boolean> {
  const { data, error } = await admin.from("notification_prefs").select(prefKey).eq("id", userId).maybeSingle();
  if (error || !data) return true;
  return Boolean((data as Record<string, unknown>)[prefKey]);
}

// Recipient address comes from the server, never from the client.
async function recipientEmail(admin: SupabaseClient, userId: string): Promise<string | null> {
  const profile = await loadProfile(admin, userId);
  if (profile?.email) return profile.email;
  const { data } = await admin.auth.admin.getUserById(userId);
  return data?.user?.email ?? null;
}

async function deliver(admin: SupabaseClient, email: Email): Promise<string> {
  if (!(await prefEnabled(admin, email.userId, email.prefKey))) return "skipped_pref";
  const to = await recipientEmail(admin, email.userId);
  if (!to) return "skipped_no_email";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to, subject: email.subject, html: email.html }),
  });
  if (!res.ok) {
    console.error("[send-notification] Resend error", res.status, await res.text());
    return "failed";
  }
  return "sent";
}

// ─── Event handlers ───────────────────────────────────────────────────────
// Each returns the emails to send, after checking the caller may trigger it.

async function newOrder(admin: SupabaseClient, callerId: string, body: Record<string, unknown>): Promise<Email[]> {
  const order = await loadOrder(admin, requireId(body.order_id, "order_id"));
  if (order.buyer_id !== callerId) throw new HttpError(403, "Not allowed");
  const seller = await loadProfile(admin, order.seller_id);
  const items = order.order_items ?? [];
  const lines = items.map((i) => `${escapeHtml(i.quantity)}× ${escapeHtml(i.item_name)}`);
  const total = escapeHtml(Number(order.total).toFixed(2));
  const method = methodLabel(order.method);

  return [
    {
      userId: order.seller_id,
      prefKey: "email_new_order",
      subject: "🛒 New order on HomeBaked!",
      html: emailHtml(
        "You have a new order!",
        `<p>Someone just ordered from your kitchen:</p>
         <p style="background:#fef3c7;padding:12px;border-radius:8px"><strong>${lines.join(", ")}</strong></p>
         <p><strong>Method:</strong> ${method}<br/>
         <strong>Total:</strong> ${total}</p>
         <p>Log in to confirm and manage the order.</p>
         ${button("View Order")}`,
      ),
    },
    {
      userId: order.buyer_id,
      prefKey: "email_order_update",
      subject: "✅ Order confirmed — HomeBaked",
      html: emailHtml(
        "Your order is confirmed!",
        `<p>Thanks for ordering from <strong>${escapeHtml(seller?.name ?? "your baker")}</strong>!</p>
         <p style="background:#fef3c7;padding:12px;border-radius:8px">${lines.join("<br/>")}</p>
         <p><strong>Method:</strong> ${method}<br/>
         <strong>Total:</strong> ${total}</p>
         <p>The seller will confirm your order shortly. You can message them in the app.</p>
         ${button("View Order")}`,
      ),
    },
  ];
}

async function newMessage(admin: SupabaseClient, callerId: string, body: Record<string, unknown>): Promise<Email[]> {
  const messageId = requireId(body.message_id, "message_id");
  const { data: msg, error } = await admin
    .from("messages")
    .select("id,order_id,sender_id,receiver_id,body")
    .eq("id", messageId)
    .maybeSingle();
  if (error) throw new Error(`message lookup failed: ${error.message}`);
  if (!msg) throw new HttpError(404, "Message not found");
  if (msg.sender_id !== callerId) throw new HttpError(403, "Not allowed");

  // The receiver must be the other party on the message's order.
  const order = await loadOrder(admin, msg.order_id);
  const parties = [order.buyer_id, order.seller_id];
  if (!parties.includes(callerId) || !parties.includes(msg.receiver_id) || msg.receiver_id === callerId) {
    throw new HttpError(403, "Not allowed");
  }

  const [sender, receiver] = await Promise.all([loadProfile(admin, callerId), loadProfile(admin, msg.receiver_id)]);
  return [{
    userId: msg.receiver_id,
    prefKey: "email_new_message",
    subject: "💬 New message on HomeBaked",
    html: emailHtml(
      "You have a new message",
      `<p>Hi ${escapeHtml(receiver?.first_name || "there")},</p>
       <p><strong>${escapeHtml(sender?.first_name || "Someone")}</strong> sent you a message about order #${shortId(order.id)}:</p>
       <p style="background:#f5f5f4;padding:12px;border-radius:8px;font-style:italic">"${escapeHtml(String(msg.body ?? "").slice(0, 200))}"</p>
       ${button("Reply in App")}`,
    ),
  }];
}

const DISPUTE_REASONS: Record<string, string> = {
  wrong_item: "wrong item received",
  quality_issue: "quality not as described",
  damaged: "item arrived damaged",
  not_received: "order not received",
  other: "an issue",
};

async function dispute(admin: SupabaseClient, callerId: string, body: Record<string, unknown>): Promise<Email[]> {
  const order = await loadOrder(admin, requireId(body.order_id, "order_id"));
  if (order.buyer_id !== callerId) throw new HttpError(403, "Not allowed");
  const { data: d, error } = await admin
    .from("disputes")
    .select("reason,description")
    .eq("order_id", order.id)
    .eq("buyer_id", callerId)
    .eq("status", "open")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`dispute lookup failed: ${error.message}`);
  if (!d) throw new HttpError(404, "Dispute not found");

  const [buyer, seller] = await Promise.all([loadProfile(admin, callerId), loadProfile(admin, order.seller_id)]);
  return [{
    userId: order.seller_id,
    prefKey: "email_dispute",
    subject: "⚠️ A buyer has reported an issue — HomeBaked",
    html: emailHtml(
      "A buyer reported an issue with their order",
      `<p>Hi ${escapeHtml(seller?.first_name || "there")},</p>
       <p><strong>${escapeHtml(buyer?.first_name || "A buyer")}</strong> has reported an issue with order #${shortId(order.id)}:</p>
       <p><strong>Reason:</strong> ${escapeHtml(DISPUTE_REASONS[d.reason] ?? d.reason)}</p>
       <p style="background:#fef2f2;padding:12px;border-radius:8px">"${escapeHtml(String(d.description ?? "").slice(0, 300))}"</p>
       <p>Please log in and message the buyer to resolve this.</p>
       ${button("Respond Now")}`,
    ),
  }];
}

async function orderStatus(admin: SupabaseClient, callerId: string, body: Record<string, unknown>): Promise<Email[]> {
  const order = await loadOrder(admin, requireId(body.order_id, "order_id"));
  if (order.seller_id !== callerId) throw new HttpError(403, "Not allowed");
  const seller = await loadProfile(admin, callerId);
  const name = `<strong>${escapeHtml(seller?.name ?? "Your baker")}</strong>`;

  // Status is read from the database, not taken from the request.
  const templates: Record<string, { subject: string; title: string; body: string }> = {
    confirmed: {
      subject: "✅ Order confirmed — HomeBaked",
      title: "Your order has been confirmed!",
      body: `<p>Great news! ${name} has confirmed your order.</p><p>They'll let you know when it's ready.</p>`,
    },
    ready: order.method === "pickup"
      ? {
        subject: "📦 Ready for pickup — HomeBaked",
        title: "Your order is ready for pickup!",
        body: `<p>Your order from ${name} is ready to collect.</p><p>Contact the seller to arrange pickup.</p>`,
      }
      : {
        subject: "🚗 Out for delivery — HomeBaked",
        title: "Your order is on its way!",
        body: `<p>Your order from ${name} is out for delivery.</p>`,
      },
    completed: {
      subject: "🍰 Order complete — HomeBaked",
      title: "Order complete!",
      body: `<p>Your order from ${name} has been marked complete.</p><p>Thanks for supporting a local baker!</p>`,
    },
    cancelled: {
      subject: "Order cancelled — HomeBaked",
      title: "Your order has been cancelled",
      body: `<p>Unfortunately your order from ${name} has been cancelled.</p><p>Please message the seller for more details.</p>`,
    },
  };
  const t = templates[order.status];
  if (!t) return [];
  return [{
    userId: order.buyer_id,
    prefKey: "email_order_update",
    subject: t.subject,
    html: emailHtml(t.title, t.body + button("View Order")),
  }];
}

const HANDLERS: Record<
  string,
  (admin: SupabaseClient, callerId: string, body: Record<string, unknown>) => Promise<Email[]>
> = {
  new_order: newOrder,
  new_message: newMessage,
  dispute: dispute,
  order_status: orderStatus,
};

// ─── Entry point ──────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    // 1. Authenticate: must be a signed-in user's JWT, not just the anon key.
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token) throw new HttpError(401, "Unauthorized");
    const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    const { data: userData, error: userErr } = await authClient.auth.getUser(token);
    if (userErr || !userData?.user) throw new HttpError(401, "Unauthorized");
    const callerId = userData.user.id;

    // 2. Parse the event. Only `type` and ids are read; anything else is ignored.
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      throw new HttpError(400, "Invalid JSON");
    }
    if (!body || typeof body !== "object") throw new HttpError(400, "Invalid body");
    const handler = HANDLERS[String(body.type)];
    if (!handler) throw new HttpError(400, "Unknown event type");

    // 3. Load data, authorise, build and send.
    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const emails = await handler(admin, callerId, body);
    const results = [];
    for (const email of emails) results.push(await deliver(admin, email));
    return json({ ok: true, results });
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error("[send-notification]", e);
    return json({ error: "Internal error" }, 500);
  }
});
