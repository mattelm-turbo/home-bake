// Minimal Stripe client (no SDK) and webhook signature check. No Deno globals, so tests run under Node.
export const STRIPE_VERSION = "2026-12-16.endive";

export class StripeError extends Error {
  status: number;
  code: string | null;
  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Stripe takes form fields: { a: { b: [1] } } -> a[b][0]=1
export function toForm(value: unknown, key = "", out = new URLSearchParams()): URLSearchParams {
  if (value === undefined || value === null) return out;
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) toForm(v, key ? `${key}[${k}]` : k, out);
  } else out.append(key, String(value));
  return out;
}

type Options = { account?: string; idempotencyKey?: string };
// deno-lint-ignore no-explicit-any
export type Stripe = (method: "GET" | "POST", path: string, params?: Record<string, unknown>, options?: Options) => Promise<any>;

export function stripeClient(secretKey: string, fetchImpl: typeof fetch = fetch): Stripe {
  return async (method, path, params = {}, { account, idempotencyKey } = {}) => {
    const form = toForm(params).toString();
    const res = await fetchImpl(`https://api.stripe.com/v1${path}${method === "GET" && form ? `?${form}` : ""}`, {
      method,
      headers: {
        "Authorization": `Bearer ${secretKey}`,
        "Stripe-Version": STRIPE_VERSION,
        ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        ...(account ? { "Stripe-Account": account } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      ...(method === "POST" ? { body: form } : {}),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new StripeError(res.status, body?.error?.code ?? null, body?.error?.message ?? `Stripe error ${res.status}`);
    return body;
  };
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");

// Stripe-Signature: t=<seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">[,v1=...]
export async function validSignature(payload: string, header: string | null, secret: string, nowMs = Date.now(), toleranceSec = 300) {
  if (!header || !secret) return false;
  const parts = header.split(",").map(p => p.trim().split("="));
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  if (!Number.isInteger(t) || Math.abs(nowMs / 1000 - t) > toleranceSec) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`)));
  return parts.some(([k, v]) => {
    if (k !== "v1" || !v || v.length !== want.length) return false;
    let diff = 0;
    for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ v.charCodeAt(i);
    return diff === 0;
  });
}

// The fee Stripe took from a charge on the baker's account, and what is left; null until Stripe has it.
export async function feeOfIntent(stripe: Stripe, intent: string, account: string): Promise<{ fee: number; net: number } | null> {
  const pi = await stripe("GET", `/payment_intents/${encodeURIComponent(intent)}`, { expand: ["latest_charge.balance_transaction"] }, { account });
  const bt = pi?.latest_charge?.balance_transaction;
  return bt && typeof bt === "object" && Number.isInteger(bt.fee) && Number.isInteger(bt.net) ? { fee: bt.fee, net: bt.net } : null;
}
