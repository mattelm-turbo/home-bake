// Email helpers. Extracted verbatim from App.jsx so they can be unit tested.
// Every function takes the Supabase client as its first argument so tests can
// pass a fake one.

export const APP_URL = "https://home-bake.pages.dev";

export async function sendEmail(supabase, to, subject, html) {
  try {
    console.log("[sendEmail] Invoking edge function — to:", to, "subject:", subject);
    const res = await supabase.functions.invoke("send-notification", { body: { to, subject, html } });
    console.log("[sendEmail] Edge function response:", JSON.stringify(res));
  } catch (e) {
    console.error("[sendEmail] Exception:", e);
  }
}

// Sends only if the recipient's notification_prefs[prefKey] is truthy.
// No prefs row (or a failed lookup) means "send anyway".
export async function sendEmailIfEnabled(supabase, userId, prefKey, to, subject, html) {
  try {
    console.log("[sendEmailIfEnabled] Checking pref — userId:", userId, "prefKey:", prefKey, "to:", to || "MISSING EMAIL");
    if (!to) { console.warn("[sendEmailIfEnabled] Skipping — no email address for user", userId); return; }
    const { data, error } = await supabase.from("notification_prefs").select(prefKey).eq("id", userId).single();
    if (error || !data) {
      console.warn("[sendEmailIfEnabled] No prefs row found — sending email anyway");
      await sendEmail(supabase, to, subject, html);
      return;
    }
    console.log("[sendEmailIfEnabled] Pref lookup result — data:", JSON.stringify(data));
    if (data[prefKey]) { console.log("[sendEmailIfEnabled] Pref enabled — sending email"); await sendEmail(supabase, to, subject, html); }
    else console.warn("[sendEmailIfEnabled] Pref disabled — skipping email");
  } catch (e) {
    console.error("[sendEmailIfEnabled] Exception:", e);
  }
}

export function emailHtml(title, body) {
  return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px">
      <div style="margin-bottom:20px"><span style="font-size:22px;font-weight:800"><span style="color:#c2410c">Home</span>Baked</span></div>
      <h2 style="font-size:18px;margin:0 0 12px">${title}</h2>
      <div style="font-size:14px;line-height:1.7;color:#44403c">${body}</div>
      <div style="margin-top:28px;padding-top:16px;border-top:1px solid #e7e5e4;font-size:11px;color:#a8a29e">
        HomeBaked · <a href="${APP_URL}" style="color:#c2410c">home-bake.pages.dev</a>
      </div>
    </div>`;
}

export function ctaButton(label, marginTop = 12) {
  return `<a href="${APP_URL}" style="display:inline-block;margin-top:${marginTop}px;padding:10px 20px;background:#c2410c;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">${label}</a>`;
}
