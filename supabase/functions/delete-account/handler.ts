// Request handler for the delete-account edge function (batch 2, item 3(d)).
// Kept free of Deno globals so it can be unit tested under Node (see tests/).
//
// Two ways in:
// * Admin Dashboard (Security R4): an admin's own access token, signed in with MFA. The
//   function checks is_admin() with that token, and the database part runs as the admin
//   through admin_process_account_deletion(), which needs a reason and writes the audit
//   row. Body: { "user_id", "reason", "confirm" }. The dry run returns no email address.
// * The owner by hand, with the service role key (Supabase dashboard → Edge Functions →
// delete-account → Test, role "service_role"). Body: { "user_id": "<uuid>" } shows what
// would happen and changes nothing. Add "confirm": true to delete. It refuses unless the
// user has a pending deletion request. On confirm it:
//   1. runs process_account_deletion(): cancels open orders, closes open disputes, clears
//      the buyer's address and notes on their purchases;
//   2. deletes the auth user. Profile, menu, gallery, favourites, addresses, prefs and the
//      request go with it; past orders, order lines, messages, disputes and reviews stay,
//      with the user link set to null ("Deleted user");
//   3. emails the other person on each cancelled order ("Order cancelled");
//   4. removes the user's uploaded images.
// The account is deleted before anyone is emailed or any file removed (Security D-4). If a
// later step fails, the response says so; the account is already gone.
// If step 2 fails, step 1 has already cancelled the orders and a re-run will not list them
// again, so nobody gets an "Order cancelled" email. The 500 response (and the logs) list
// those order ids as cancelled_order_ids: tell the other person on each order yourself,
// then run it again to finish the delete.
import { accountDeletedOrderCancelledEmail } from "../_shared/templates.ts";

export type CancelledOrder = { order_id: string; buyer_id: string | null; seller_id: string | null; method: string };
export type Person = { email: string | null; name: string | null };
export type OpenOrder = { id: string; status: string; role: "buyer" | "seller" };

export interface Admin {
  getPendingRequest(userId: string): Promise<string | null>;
  getPerson(userId: string): Promise<Person | null>;
  // true/false from notification_prefs.email_order_update, or null when there is no row.
  wantsOrderEmails(userId: string): Promise<boolean | null>;
  listOpenOrders(userId: string): Promise<OpenOrder[]>;
  processDeletion(userId: string): Promise<CancelledOrder[]>;
  // Paths of the user's uploaded files, per bucket.
  listFiles(userId: string): Promise<{ bucket: string; path: string }[]>;
  removeFiles(files: { bucket: string; path: string }[]): Promise<void>;
  deleteAuthUser(userId: string): Promise<void>;
}

// The admin path: runs as the caller (their access token), never as the service role.
export interface AdminCaller {
  isAdmin(): Promise<boolean>;
  processDeletion(userId: string, reason: string): Promise<CancelledOrder[]>;
}

export const DEFAULT_ALLOWED_ORIGINS = ["https://home-bake.pages.dev", "https://dev.home-bake.pages.dev"];

type Deps = {
  admin: Admin;
  // true when the bearer token is the service role.
  isServiceRole: (token: string) => boolean;
  // Builds an AdminCaller for a user access token (null when not configured).
  asCaller?: (token: string) => AdminCaller | null;
  allowedOrigins?: string[];
  apiKey: string;
  from?: string;
  appUrl?: string;
  fetchImpl?: typeof fetch;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createHandler({ admin, isServiceRole, asCaller, allowedOrigins = DEFAULT_ALLOWED_ORIGINS, apiKey, from = "", appUrl = "https://home-bake.pages.dev", fetchImpl = fetch }: Deps) {
  const corsFor = (req: Request): Record<string, string> => {
    const origin = req.headers.get("Origin");
    return {
      "Access-Control-Allow-Origin": origin && allowedOrigins.includes(origin) ? origin : allowedOrigins[0],
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
    };
  };

  async function emailOtherParty(o: CancelledOrder, deletedId: string, deletedName: string | null) {
    const recipientRole = o.buyer_id === deletedId ? "seller" : "buyer";
    const recipientId = recipientRole === "seller" ? o.seller_id : o.buyer_id;
    if (!recipientId) return { order_id: o.order_id, skipped: "no_recipient" };
    if (!from.trim()) return { order_id: o.order_id, skipped: "no_sender" };
    if ((await admin.wantsOrderEmails(recipientId)) === false) return { order_id: o.order_id, skipped: "opted_out" };
    const person = await admin.getPerson(recipientId);
    if (!person?.email) return { order_id: o.order_id, skipped: "no_email" };
    const email = accountDeletedOrderCancelledEmail(appUrl, { recipientRole, orderId: o.order_id, otherName: recipientRole === "buyer" ? deletedName : null });
    try {
      const res = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: person.email, subject: email.subject, html: email.html }),
      });
      return { order_id: o.order_id, status: res.status };
    } catch (e) {
      console.error("delete-account: email failed", o.order_id, e);
      return { order_id: o.order_id, status: 0 };
    }
  }

  return async (req: Request): Promise<Response> => {
    const cors = corsFor(req);
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body, null, 2), { status, headers: { ...cors, "Content-Type": "application/json" } });
    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    if (req.method !== "POST") return json(405, { error: "method not allowed" });
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return json(403, { error: "service role or admin only" });
    let caller: AdminCaller | null = null;
    if (!isServiceRole(token)) {
      caller = asCaller ? asCaller(token) : null;
      let ok = false;
      try {
        ok = !!caller && await caller.isAdmin();
      } catch {
        ok = false;
      }
      if (!ok) return json(403, { error: "service role or admin only" });
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json(400, { error: "body must be JSON" });
    }
    const userId = body?.user_id;
    if (typeof userId !== "string" || !UUID.test(userId)) return json(400, { error: "user_id must be a uuid" });
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (caller && body.confirm === true && (reason.length < 10 || reason.length > 500)) {
      return json(400, { error: "reason must be 10 to 500 characters" });
    }

    try {
      const requestedAt = await admin.getPendingRequest(userId);
      if (!requestedAt) return json(409, { error: "this user has no pending deletion request; nothing was changed" });
      const person = await admin.getPerson(userId);

      if (body.confirm !== true) {
        const [openOrders, files] = await Promise.all([admin.listOpenOrders(userId), admin.listFiles(userId)]);
        return json(200, {
          dry_run: true,
          note: 'Nothing was changed. Send the same body with "confirm": true to delete this account.',
          user: { id: userId, ...(caller ? {} : { email: person?.email ?? null }), name: person?.name ?? null, requested_at: requestedAt },
          open_orders_to_cancel: openOrders,
          files_to_remove: files.length,
        });
      }

      const files = await admin.listFiles(userId);
      const cancelled = caller ? await caller.processDeletion(userId, reason) : await admin.processDeletion(userId);
      try {
        await admin.deleteAuthUser(userId);
      } catch (e) {
        const ids = cancelled.map(o => o.order_id);
        console.error("delete-account: deleting the user failed after cancelling orders", ids, e);
        return json(500, {
          error: "the orders below were cancelled but the account was not deleted, and nobody was emailed. Tell the other person on each order, then run this again.",
          cancelled_order_ids: ids,
        });
      }
      const emails = [];
      for (const o of cancelled) emails.push(await emailOtherParty(o, userId, person?.name ?? null));
      let filesRemoved = 0;
      let filesError: string | undefined;
      try {
        if (files.length) await admin.removeFiles(files);
        filesRemoved = files.length;
      } catch (e) {
        console.error("delete-account: removing files failed", e);
        filesError = "the account is deleted, but some uploaded files could not be removed; see the function logs";
      }
      return json(200, { deleted: true, user_id: userId, cancelled_orders: cancelled.length, emails, files_removed: filesRemoved, ...(filesError ? { files_error: filesError } : {}) });
    } catch (e) {
      console.error("delete-account error:", e);
      return json(500, { error: "internal error; check the function logs. Re-run the dry run to see what is left." });
    }
  };
}
