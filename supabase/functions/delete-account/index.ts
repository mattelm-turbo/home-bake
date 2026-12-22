// Deno entry point for delete-account. Wires the handler to a service-role Supabase client
// and Resend. See handler.ts for what it does and how the owner runs it.
import { createClient } from "npm:@supabase/supabase-js@2";
import { createHandler, type Admin, type AdminCaller, DEFAULT_ALLOWED_ORIGINS } from "./handler.ts";

const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function check<T>({ data, error }: { data: T; error: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data;
}

// Where the app uploads a user's files (Sell.jsx / MenuItemForm.jsx).
const FOLDERS = [
  { bucket: "gallery", folder: (id: string) => id },
  { bucket: "menu-images", folder: (id: string) => id },
];

const impl: Admin = {
  async getPendingRequest(userId) {
    const row = check(await admin.from("account_deletion_requests").select("requested_at").eq("user_id", userId).maybeSingle()) as { requested_at: string } | null;
    return row?.requested_at ?? null;
  },
  async getPerson(userId) {
    return check(await admin.from("profiles").select("email,name").eq("id", userId).maybeSingle());
  },
  async wantsOrderEmails(userId) {
    const row = check(await admin.from("notification_prefs").select("email_order_update").eq("id", userId).maybeSingle()) as { email_order_update: boolean } | null;
    return row ? row.email_order_update !== false : null;
  },
  async listOpenOrders(userId) {
    const rows = check(await admin.from("orders").select("id,status,buyer_id")
      .or(`buyer_id.eq.${userId},seller_id.eq.${userId}`).in("status", ["pending", "confirmed", "ready", "disputed"])) as { id: string; status: string; buyer_id: string }[];
    return rows.map(r => ({ id: r.id, status: r.status, role: r.buyer_id === userId ? "buyer" : "seller" }));
  },
  async processDeletion(userId) {
    const res = check(await admin.rpc("process_account_deletion", { target: userId })) as { cancelled_orders: { order_id: string; buyer_id: string | null; seller_id: string | null; method: string }[] };
    return res.cancelled_orders;
  },
  async listFiles(userId) {
    const out: { bucket: string; path: string }[] = [];
    // Everything under <bucket>/<uid>/, sub-folders included (an entry with no id is a folder),
    // a page of 1000 at a time.
    async function walk(bucket: string, dir: string) {
      for (let offset = 0; ; offset += 1000) {
        const items = check(await admin.storage.from(bucket).list(dir, { limit: 1000, offset })) as { name: string; id: string | null }[];
        for (const it of items || []) {
          if (it.id) out.push({ bucket, path: `${dir}/${it.name}` });
          else await walk(bucket, `${dir}/${it.name}`);
        }
        if (!items || items.length < 1000) break;
      }
    }
    for (const { bucket, folder } of FOLDERS) await walk(bucket, folder(userId));
    for (const path of check(await admin.rpc("issue_photos_of", { person: userId })) as string[] || []) out.push({ bucket: "issue-photos", path });
    const icons = check(await admin.storage.from("shop-images").list("shop-icons", { limit: 100, search: userId })) as { name: string; id: string | null }[];
    for (const it of icons || []) if (it.id && it.name.startsWith(userId + ".")) out.push({ bucket: "shop-images", path: `shop-icons/${it.name}` });
    return out;
  },
  async removeFiles(files) {
    const byBucket = new Map<string, string[]>();
    for (const f of files) byBucket.set(f.bucket, [...(byBucket.get(f.bucket) || []), f.path]);
    for (const [bucket, paths] of byBucket) check(await admin.storage.from(bucket).remove(paths));
  },
  async deleteAuthUser(userId) {
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) throw new Error(error.message);
  },
};

// The gateway has already checked the JWT signature (verify_jwt), so its role claim can be
// trusted. The exact service key is also accepted.
function isServiceRole(token: string): boolean {
  if (token === serviceKey) return true;
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return payload?.role === "service_role";
  } catch {
    return false;
  }
}

// Admin Dashboard path: a client that acts as the caller (their access token), so
// is_admin() and admin_process_account_deletion() see the caller's uid and aal.
function asCaller(token: string): AdminCaller {
  const user = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  return {
    async isAdmin() {
      return check(await user.rpc("is_admin")) === true;
    },
    async processDeletion(userId, reason) {
      const res = check(await user.rpc("admin_process_account_deletion", { target: userId, reason })) as { cancelled_orders: { order_id: string; buyer_id: string | null; seller_id: string | null; method: string }[] };
      return res.cancelled_orders;
    },
  };
}

const origins = Deno.env.get("ALLOWED_ORIGINS");

Deno.serve(createHandler({
  admin: impl,
  isServiceRole,
  asCaller,
  allowedOrigins: origins ? origins.split(",").map(s => s.trim()).filter(Boolean) : DEFAULT_ALLOWED_ORIGINS,
  apiKey: Deno.env.get("RESEND_API_KEY") ?? "",
  from: (Deno.env.get("EMAIL_FROM") ?? "").trim(),
  appUrl: Deno.env.get("APP_URL") || undefined,
}));
