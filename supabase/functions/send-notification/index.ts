// Deno entry point. Wires the handler to Resend and a service-role Supabase client.
// The service role bypasses RLS, which is what lets this function read the other
// party's email and notification_prefs; the handler checks the caller is on the order.
import { createClient } from "npm:@supabase/supabase-js@2";
import { createHandler, type Db, type PrefKey, DEFAULT_ALLOWED_ORIGINS, DEFAULT_APP_URL } from "./handler.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function check<T>({ data, error }: { data: T; error: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data;
}

const db: Db = {
  async getOrder(id) {
    const order = check(await admin.from("orders")
      .select("id,buyer_id,seller_id,method,status,total,delivery_fee,fulfil_date,fulfil_window,notes,order_items(item_name,quantity)")
      .eq("id", id).maybeSingle());
    if (!order) return null;
    // Notes stay in the app (Security): pass on only whether there is one, never the text.
    const { order_items, notes, ...rest } = order as typeof order & { notes: string | null; order_items: { item_name: string; quantity: number }[] };
    return { ...rest, total: Number(rest.total), delivery_fee: Number(rest.delivery_fee || 0), items: order_items || [], has_notes: !!(notes || "").trim() };
  },
  async getProfile(id) {
    return check(await admin.from("profiles").select("email,first_name,name").eq("id", id).maybeSingle());
  },
  async getPref(userId, key: PrefKey) {
    const row = check(await admin.from("notification_prefs").select(key).eq("id", userId).maybeSingle()) as Record<string, boolean> | null;
    return row ? row[key] !== false : null;
  },
  async getMessage(id) {
    return check(await admin.from("messages").select("id,order_id,sender_id,receiver_id,body").eq("id", id).maybeSingle());
  },
  async getLatestDispute(orderId, buyerId) {
    return check(await admin.from("disputes").select("id,order_id,buyer_id,seller_id,reason,description")
      .eq("order_id", orderId).eq("buyer_id", buyerId).order("created_at", { ascending: false }).limit(1).maybeSingle());
  },
  async getDeletionRequest(userId) {
    const row = check(await admin.from("account_deletion_requests").select("requested_at").eq("user_id", userId).maybeSingle()) as { requested_at: string } | null;
    return row?.requested_at ?? null;
  },
  async getLatestDeletionCancellation(userId) {
    return check(await admin.from("account_deletion_cancellations").select("requested_at,cancelled_at")
      .eq("user_id", userId).order("cancelled_at", { ascending: false }).limit(1).maybeSingle()) as { requested_at: string; cancelled_at: string } | null;
  },
  async countRecentEmailsOfType(type, userId, sinceIso) {
    const { count, error } = await admin.from("email_log").select("id", { count: "exact", head: true })
      .eq("type", type).eq("user_id", userId).gte("created_at", sinceIso);
    if (error) throw new Error(error.message);
    return count ?? 0;
  },
  async countRecentMessageEmails(senderId, recipientId, sinceIso) {
    const { count, error } = await admin.from("email_log").select("id", { count: "exact", head: true })
      .eq("type", "new_message").eq("user_id", senderId).eq("recipient_id", recipientId).gte("created_at", sinceIso);
    if (error) throw new Error(error.message);
    return count ?? 0;
  },
  async claimEmail(entry, staleBeforeIso) {
    // Clear a claim left behind by a request that crashed mid-send.
    check(await admin.from("email_log").delete()
      .eq("dedupe_key", entry.dedupe_key).eq("status", "pending").lt("created_at", staleBeforeIso));
    const { error } = await admin.from("email_log").insert({ ...entry, status: "pending" });
    if (error?.code === "23505") return false; // already sent, or being sent now
    if (error) throw new Error(error.message);
    return true;
  },
  async adminCancelledOrder(orderId) {
    return check(await admin.rpc("admin_cancelled_order", { order_id: orderId })) === true;
  },
  async markEmailSent(dedupeKey) {
    check(await admin.from("email_log").update({ status: "sent" }).eq("dedupe_key", dedupeKey));
  },
  async releaseEmail(dedupeKey) {
    check(await admin.from("email_log").delete().eq("dedupe_key", dedupeKey).eq("status", "pending"));
  },
};

const origins = Deno.env.get("ALLOWED_ORIGINS");

Deno.serve(createHandler({
  apiKey: Deno.env.get("RESEND_API_KEY") ?? "",
  db,
  // Security R4: is_admin() runs as the caller, with their own token.
  isAdmin: async token => {
    const user = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    return check(await user.rpc("is_admin")) === true;
  },
  getUserId: async token => {
    const { data, error } = await admin.auth.getUser(token);
    return error ? null : data.user?.id ?? null;
  },
  from: (Deno.env.get("EMAIL_FROM") ?? "").trim(),
  ownerAlertEmail: (Deno.env.get("OWNER_ALERT_EMAIL") ?? "").trim(),
  appUrl: Deno.env.get("APP_URL") || DEFAULT_APP_URL,
  allowedOrigins: origins ? origins.split(",").map(s => s.trim()).filter(Boolean) : DEFAULT_ALLOWED_ORIGINS,
}));
