// Stripe calls this when something happens on a baker's account ("events on connected accounts").
// Nothing is trusted until the signature checks out; a tip is marked paid only here, never by the browser.
// A 500 makes Stripe send the event again, and every step is safe to repeat.
import { feeOfIntent, StripeError, validSignature, type Stripe } from "../_shared/stripe.ts";

export interface Db {
  tipPaid(t: { tip: string; session: string; account: string; amount: number; currency: string; intent: string; fee: number | null; net: number | null }): Promise<{ session: string; account: string }[]>; // other payment pages to close for that order
  tipExpired(session: string, account: string): Promise<void>;
  tipFee(intent: string, account: string, fee: number, net: number): Promise<void>;
  tipRefunded(intent: string, account: string, refunded: number): Promise<void>;
  syncAccount(account: string, charges: boolean, details: boolean): Promise<void>;
  accountRemoved(account: string): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOf = (x: unknown) => typeof x === "string" ? x : (x as { id?: string } | null)?.id ?? null;

type Deps = { db: Db; stripe: Stripe | null; secret: string; live: boolean; now?: () => number };

export function createHandler({ db, stripe, secret, live, now = Date.now }: Deps) {
  return async (req: Request): Promise<Response> => {
    const reply = (status: number, text: string) => new Response(text, { status });
    if (req.method !== "POST") return reply(405, "method not allowed");
    if (!stripe || !secret) return reply(503, "not configured");
    const payload = await req.text();
    if (!await validSignature(payload, req.headers.get("Stripe-Signature"), secret, now())) return reply(400, "bad signature");
    const event = JSON.parse(payload);
    const account: string | null = event.account ?? null;
    // Stripe also sends test events to live Connect endpoints: only our own mode counts.
    if (!account || event.livemode !== live) return reply(200, "ignored");
    const o = event.data?.object ?? {};
    try {
      switch (event.type) {
        case "checkout.session.completed": {
          const tip = o.metadata?.tip_id, intent = idOf(o.payment_intent);
          if (!UUID.test(tip ?? "") || o.payment_status !== "paid" || !intent) return reply(200, "ignored");
          // The fee is nice to have; never lose a payment over it.
          const f = await feeOfIntent(stripe, intent, account).catch(() => null);
          const close = await db.tipPaid({ tip, session: o.id, account, amount: o.amount_total, currency: o.currency, intent, fee: f?.fee ?? null, net: f?.net ?? null });
          for (const other of close) {
            // 400: already closed or paid. 403/404: that account has since been disconnected. Nothing left to do; anything else is retried.
            await stripe("POST", `/checkout/sessions/${encodeURIComponent(other.session)}/expire`, {}, { account: other.account })
              .catch(e => { if (!(e instanceof StripeError && [400, 403, 404].includes(e.status))) throw e; });
          }
          break;
        }
        case "checkout.session.expired":
          await db.tipExpired(o.id, account);
          break;
        case "charge.updated": {
          const intent = idOf(o.payment_intent);
          if (!intent || !o.balance_transaction) return reply(200, "ignored");
          const f = await feeOfIntent(stripe, intent, account);
          if (f) await db.tipFee(intent, account, f.fee, f.net);
          break;
        }
        case "charge.refunded": {
          const intent = idOf(o.payment_intent);
          if (intent) await db.tipRefunded(intent, account, o.amount_refunded);
          break;
        }
        case "account.updated":
          await db.syncAccount(account, !!o.charges_enabled, !!o.details_submitted);
          break;
        case "account.application.deauthorized":
          await db.accountRemoved(account);
          break;
        default:
          return reply(200, "ignored");
      }
      return reply(200, "ok");
    } catch (e) {
      console.error("stripe-webhook:", event.type, event.id, e);
      return reply(500, "try again");
    }
  };
}
