// "Tip your baker" (F9). Body: { action: "status" | "onboard" | "checkout" }.
// * status:   is the caller's own Stripe account ready for tips?
// * onboard:  a link to Stripe's own sign-up page for the caller (a baker).
// * checkout: { order_id, amount_cents } -> a link to Stripe's payment page.
// Card and identity details are only ever typed on Stripe's pages.
// The payment is a direct charge on the baker's account: Stripe takes its fee out of the tip,
// the baker receives the rest, and Stripe (not HomeBaked) carries refund and dispute losses.
import { StripeError, type Stripe } from "../_shared/stripe.ts";

export const DEFAULT_ALLOWED_ORIGINS = ["https://home-bake.pages.dev", "https://dev.home-bake.pages.dev"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class UserError extends Error {}

export interface Db {
  // The signed-in user behind this access token, or null.
  user(token: string): Promise<{ id: string; email: string | null } | null>;
  // A baker who has declared to their council and isn't suspended.
  canSell(userId: string): Promise<boolean>;
  account(sellerId: string): Promise<string | null>;
  // Saves the account unless one is already there; returns the one that counts.
  saveAccount(sellerId: string, accountId: string): Promise<string>;
  syncAccount(accountId: string, charges: boolean, details: boolean): Promise<void>;
  openTip(orderId: string, buyerId: string): Promise<{ id: string; session: string | null; account: string } | null>;
  expireTip(tipId: string): Promise<void>;
  // Throws UserError with a message for people when the tip isn't allowed.
  startTip(buyerId: string, orderId: string, amount: number): Promise<{ id: string; account: string; sellerName: string }>;
  // false when the tip was replaced meanwhile.
  attachSession(tipId: string, sessionId: string): Promise<boolean>;
}

type Deps = { db: Db; stripe: Stripe | null; allowedOrigins?: string[]; now?: () => number };

export function createHandler({ db, stripe, allowedOrigins = DEFAULT_ALLOWED_ORIGINS, now = Date.now }: Deps) {
  return async (req: Request): Promise<Response> => {
    const asked = req.headers.get("Origin");
    const origin = asked && allowedOrigins.includes(asked) ? asked : allowedOrigins[0];
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
    };
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    if (req.method !== "POST") return json(405, { error: "method not allowed" });
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const me = token ? await db.user(token).catch(() => null) : null;
    if (!me) return json(401, { error: "sign in required" });
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || !["status", "onboard", "checkout"].includes(String(body.action))) return json(400, { error: "unknown action" });
    // Not switched on yet (no Stripe key): the app hides tips.
    if (!stripe) return json(200, { configured: false });

    try {
      if (body.action === "status") {
        const account = await db.account(me.id);
        if (!account) return json(200, { configured: true, started: false, ready: false });
        const a = await stripe("GET", `/accounts/${encodeURIComponent(account)}`);
        await db.syncAccount(account, !!a.charges_enabled, !!a.details_submitted);
        return json(200, { configured: true, started: true, submitted: !!a.details_submitted, ready: !!(a.charges_enabled && a.details_submitted) });
      }

      if (body.action === "onboard") {
        if (!await db.canSell(me.id)) return json(403, { error: "Set up your kitchen first" });
        let account = await db.account(me.id);
        if (!account) {
          const made = await stripe("POST", "/accounts", {
            country: "AU",
            email: me.email ?? undefined,
            controller: {
              fees: { payer: "account" },
              losses: { payments: "stripe" },
              requirement_collection: "stripe",
              stripe_dashboard: { type: "full" },
            },
            capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
            metadata: { seller_id: me.id },
          }, { idempotencyKey: `acct-${me.id}` }); // a double tap gets the same account
          account = await db.saveAccount(me.id, made.id);
        }
        const link = await stripe("POST", "/account_links", {
          account, type: "account_onboarding", return_url: `${origin}/sell`, refresh_url: `${origin}/sell`,
        });
        return json(200, { url: link.url });
      }

      const { order_id: orderId, amount_cents: amount } = body;
      if (typeof orderId !== "string" || !UUID.test(orderId)) return json(400, { error: "order_id must be a uuid" });
      if (!Number.isInteger(amount) || (amount as number) < 500 || (amount as number) > 10000) return json(400, { error: "Tips can be from $5 to $100" });

      // A tip left unfinished: close its payment page first, so it can never be paid twice.
      const open = await db.openTip(orderId, me.id);
      if (open) {
        if (open.session) {
          const path = `/checkout/sessions/${encodeURIComponent(open.session)}`;
          const session = await stripe("GET", path, {}, { account: open.account });
          if (session.status === "complete") return json(409, { error: "Your tip is already being confirmed. Check back in a minute." });
          if (session.status === "open") await stripe("POST", `${path}/expire`, {}, { account: open.account });
        }
        await db.expireTip(open.id);
      }

      const tip = await db.startTip(me.id, orderId, amount as number);
      let session;
      try {
        session = await stripe("POST", "/checkout/sessions", {
          mode: "payment",
          submit_type: "pay",
          payment_method_types: ["card"],
          line_items: [{ quantity: 1, price_data: { currency: "aud", unit_amount: amount, product_data: { name: `Tip for ${tip.sellerName}` } } }],
          customer_email: me.email ?? undefined,
          client_reference_id: tip.id,
          metadata: { tip_id: tip.id },
          payment_intent_data: { metadata: { tip_id: tip.id } },
          expires_at: Math.floor(now() / 1000) + 31 * 60,
          success_url: `${origin}/account?tip=thanks`,
          cancel_url: `${origin}/account?tip=cancelled`,
        }, { account: tip.account, idempotencyKey: `tip-${tip.id}` });
      } catch (e) {
        await db.expireTip(tip.id);
        throw e;
      }
      if (!await db.attachSession(tip.id, session.id)) {
        await stripe("POST", `/checkout/sessions/${encodeURIComponent(session.id)}/expire`, {}, { account: tip.account });
        return json(409, { error: "A tip for this order is already open. Please try again." });
      }
      return json(200, { url: session.url });
    } catch (e) {
      if (e instanceof UserError) return json(409, { error: e.message });
      console.error("stripe-tips:", body.action, e instanceof StripeError ? `${e.status} ${e.code} ${e.message}` : e);
      return json(502, { error: "Couldn't reach Stripe. Please try again." });
    }
  };
}
