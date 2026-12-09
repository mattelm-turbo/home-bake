// Deno entry point for admin-account. See handler.ts for what it does.
import { createClient } from "npm:@supabase/supabase-js@2";
import { createHandler, DEFAULT_ALLOWED_ORIGINS, type Caller } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const service = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function check<T>({ data, error }: { data: T; error: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data;
}

// Acts as the caller (their access token), so the database sees their uid and aal.
function asCaller(token: string): Caller {
  const user = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  return {
    async isAdmin() {
      return check(await user.rpc("is_admin")) === true;
    },
    async setSuspended(userId, suspended, reason) {
      return check(await user.rpc(suspended ? "admin_suspend" : "admin_unsuspend", { target: userId, reason })) as { changed: boolean };
    },
  };
}

const origins = Deno.env.get("ALLOWED_ORIGINS");

Deno.serve(createHandler({
  asCaller,
  service: {
    async setSignInBan(userId, banned) {
      const { error } = await service.auth.admin.updateUserById(userId, { ban_duration: banned ? "876000h" : "none" });
      if (error) throw new Error(error.message);
    },
  },
  allowedOrigins: origins ? origins.split(",").map(s => s.trim()).filter(Boolean) : DEFAULT_ALLOWED_ORIGINS,
}));
