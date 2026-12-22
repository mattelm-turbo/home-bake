// Deno entry point for stripe-webhook. See handler.ts for what it does.
import { createClient } from "npm:@supabase/supabase-js@2";
import { stripeClient } from "../_shared/stripe.ts";
import { createHandler } from "./handler.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const run = async (q: PromiseLike<{ error: { message: string } | null }>) => {
  const { error } = await q;
  if (error) throw new Error(error.message);
};
const key = Deno.env.get("STRIPE_SECRET_KEY") ?? "";

Deno.serve(createHandler({
  stripe: key ? stripeClient(key) : null,
  secret: Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "",
  live: /^(sk|rk)_live_/.test(key),
  db: {
    async tipPaid(t) {
      const { data, error } = await db.rpc("tip_paid", { p_tip: t.tip, p_session: t.session, p_account: t.account, p_amount: t.amount,
      p_currency: t.currency, p_intent: t.intent, p_fee: t.fee, p_net: t.net });
      if (error) throw new Error(error.message);
      return data?.close ?? [];
    },
    tipExpired: (session, account) => run(db.from("tips").update({ status: "expired" }).eq("stripe_session_id", session).eq("stripe_account_id", account).eq("status", "pending")),
    tipFee: (intent, account, fee, net) => run(db.rpc("tip_fee", { p_intent: intent, p_account: account, p_fee: fee, p_net: net })),
    tipRefunded: (intent, account, refunded) => run(db.rpc("tip_refunded", { p_intent: intent, p_account: account, p_refunded: refunded })),
    syncAccount: (account, charges, details) => run(db.rpc("tip_account_sync", { p_account: account, p_charges: charges, p_details: details })),
    accountRemoved: account => run(db.rpc("tip_account_removed", { p_account: account })),
  },
}));
