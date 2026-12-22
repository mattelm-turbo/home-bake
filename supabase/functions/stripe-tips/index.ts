// Deno entry point for stripe-tips. See handler.ts for what it does.
import { createClient } from "npm:@supabase/supabase-js@2";
import { stripeClient } from "../_shared/stripe.ts";
import { createHandler, DEFAULT_ALLOWED_ORIGINS, UserError } from "./handler.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
// deno-lint-ignore no-explicit-any
function check<T>({ data, error }: { data: T; error: any }): T {
  if (error) throw error.code === "22023" ? new UserError(error.message) : new Error(error.message);
  return data;
}
const origins = Deno.env.get("ALLOWED_ORIGINS");
const key = Deno.env.get("STRIPE_SECRET_KEY");

Deno.serve(createHandler({
  stripe: key ? stripeClient(key) : null,
  allowedOrigins: origins ? origins.split(",").map(s => s.trim()).filter(Boolean) : DEFAULT_ALLOWED_ORIGINS,
  db: {
    async user(token) {
      const { data, error } = await db.auth.getUser(token);
      return error || !data.user ? null : { id: data.user.id, email: data.user.email ?? null };
    },
    async canSell(id) {
      const p = check(await db.from("profiles").select("council_declared_at,suspended_at").eq("id", id).maybeSingle());
      return !!p?.council_declared_at && !p.suspended_at;
    },
    async account(id) {
      return check(await db.from("tip_accounts").select("stripe_account_id").eq("seller_id", id).maybeSingle())?.stripe_account_id ?? null;
    },
    async saveAccount(id, account) {
      check(await db.from("tip_accounts").upsert({ seller_id: id, stripe_account_id: account }, { onConflict: "seller_id", ignoreDuplicates: true }));
      return check(await db.from("tip_accounts").select("stripe_account_id").eq("seller_id", id).single())!.stripe_account_id;
    },
    async syncAccount(account, charges, details) {
      check(await db.rpc("tip_account_sync", { p_account: account, p_charges: charges, p_details: details }));
    },
    async openTip(order, buyer) {
      const t = check(await db.from("tips").select("id,stripe_session_id,stripe_account_id").eq("order_id", order).eq("buyer_id", buyer).eq("status", "pending").maybeSingle());
      return t ? { id: t.id, session: t.stripe_session_id, account: t.stripe_account_id } : null;
    },
    async expireTip(id) {
      check(await db.from("tips").update({ status: "expired" }).eq("id", id).eq("status", "pending"));
    },
    async startTip(buyer, order, amount) {
      const [t] = check(await db.rpc("tip_start", { p_buyer: buyer, p_order: order, p_amount: amount }));
      return { id: t.tip_id, account: t.account_id, sellerName: t.seller_name };
    },
    async attachSession(id, session) {
      return check(await db.from("tips").update({ stripe_session_id: session }).eq("id", id).eq("status", "pending").select("id"))!.length === 1;
    },
  },
}));
