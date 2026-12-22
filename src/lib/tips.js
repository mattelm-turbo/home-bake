// Tips for bakers (F9). Money moves on Stripe's pages; the stripe-tips function makes the links,
// and only Stripe's signed message to the server marks a tip as paid.
export const TIP_PRESETS = [5, 10, 20];
export const TIP_MIN = 5, TIP_MAX = 100;

// "7.50" -> 750 cents, or null when it isn't an amount from $5 to $100.
export function tipCents(text) {
  const m = String(text ?? "").trim().match(/^\$?(\d{1,3})(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0"));
  return cents >= TIP_MIN * 100 && cents <= TIP_MAX * 100 ? cents : null;
}

export async function callTips(supabase, action, body = {}) {
  const { data, error } = await supabase.functions.invoke("stripe-tips", { body: { action, ...body } });
  if (!error) return data || {};
  // The function's own message for people is in the response body.
  const said = await error.context?.json?.().catch(() => null);
  throw new Error(said?.error || "Couldn't reach Stripe. Please try again.");
}

// Leaves the app, for Stripe's own pages only.
export const leave = { to: url => window.location.assign(url) };
export function goToStripe(url) {
  let host = "";
  try { const u = new URL(url); if (u.protocol === "https:") host = u.hostname; } catch { /* not a link */ }
  if (host !== "stripe.com" && !host.endsWith(".stripe.com")) throw new Error("Couldn't open Stripe. Please try again.");
  leave.to(url);
}
