// Request handler for the admin-account edge function (Admin Dashboard, Security R4/R9).
// Kept free of Deno globals so it can be unit tested under Node (see tests/).
//
// Suspend or unsuspend an account. Only an admin signed in with MFA can call it: the
// function checks is_admin() with the caller's own access token (never anything in the
// body). The database change and its audit row run as the caller through admin_suspend()
// / admin_unsuspend(), which need a 10-500 character reason and refuse to touch an admin.
// Then the function bans (or unbans) sign-in with the service role.
// Both steps are safe to repeat: if the ban fails, run the same request again.

export interface Caller {
  isAdmin(): Promise<boolean>;
  setSuspended(userId: string, suspended: boolean, reason: string): Promise<{ changed: boolean }>;
}

export interface Service {
  setSignInBan(userId: string, banned: boolean): Promise<void>;
}

export const DEFAULT_ALLOWED_ORIGINS = ["https://home-bake.pages.dev", "https://dev.home-bake.pages.dev"];

type Deps = {
  asCaller: (token: string) => Caller;
  service: Service;
  allowedOrigins?: string[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createHandler({ asCaller, service, allowedOrigins = DEFAULT_ALLOWED_ORIGINS }: Deps) {
  return async (req: Request): Promise<Response> => {
    const origin = req.headers.get("Origin");
    const cors = {
      "Access-Control-Allow-Origin": origin && allowedOrigins.includes(origin) ? origin : allowedOrigins[0],
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
    };
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    if (req.method !== "POST") return json(405, { error: "method not allowed" });

    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return json(401, { error: "sign in required" });
    const caller = asCaller(token);
    let ok = false;
    try {
      ok = await caller.isAdmin();
    } catch {
      ok = false;
    }
    if (!ok) return json(403, { error: "admin only" });

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json(400, { error: "body must be JSON" });
    }
    const action = body?.action;
    const userId = body?.user_id;
    const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
    if (action !== "suspend" && action !== "unsuspend") return json(400, { error: "action must be suspend or unsuspend" });
    if (typeof userId !== "string" || !UUID.test(userId)) return json(400, { error: "user_id must be a uuid" });
    if (reason.length < 10 || reason.length > 500) return json(400, { error: "reason must be 10 to 500 characters" });

    const suspend = action === "suspend";
    let changed: boolean;
    try {
      ({ changed } = await caller.setSuspended(userId, suspend, reason));
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      // Database refusals the admin can act on (not found, admin target, reason).
      if (/admin|not found|reason/.test(message)) return json(400, { error: message });
      console.error("admin-account: database step failed", e);
      return json(500, { error: "couldn't save; nothing was changed" });
    }
    try {
      await service.setSignInBan(userId, suspend);
    } catch (e) {
      console.error("admin-account: sign-in ban failed", e);
      return json(500, {
        error: suspend
          ? "the account is suspended in the app, but blocking sign-in failed. Try again."
          : "the account is unsuspended in the app, but unblocking sign-in failed. Try again.",
        changed,
      });
    }
    return json(200, { ok: true, action, changed });
  };
}
