// Deno entry point for purge-photos. See handler.ts for what it does.
import { createClient } from "npm:@supabase/supabase-js@2";
import { createHandler } from "./handler.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(createHandler({
  async due(key) {
    const { data, error } = await db.rpc("photo_purge_due", { key });
    if (error?.code === "42501") return null;
    if (error) throw new Error(error.message);
    return data ?? [];
  },
  async remove(paths) {
    const { error } = await db.storage.from("issue-photos").remove(paths);
    if (error) throw new Error(error.message);
  },
  async done() {
    const { data, error } = await db.rpc("photo_purge_done");
    if (error) throw new Error(error.message);
    return data ?? 0;
  },
}));
