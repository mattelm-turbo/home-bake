// Email notifications. The browser only reports that something happened; the
// send-notification edge function decides who to email, checks their notification
// settings and builds the email (see supabase/functions/send-notification/).
//
//   notify(supabase, "new_order", { order_id })
//   notify(supabase, "order_status", { order_id })
//   notify(supabase, "new_message", { message_id })
//   notify(supabase, "dispute", { order_id })
//
// Never throws: a failed email must not break the action that triggered it.
// Returns { ok: true, data } or { ok: false, error }.
export async function notify(supabase, type, ids) {
  try {
    const { data, error } = await supabase.functions.invoke("send-notification", { body: { type, ...ids } });
    if (error) {
      console.error("[notify] send-notification failed:", type, error);
      return { ok: false, error };
    }
    return { ok: true, data };
  } catch (e) {
    console.error("[notify] Exception:", type, e);
    return { ok: false, error: e };
  }
}
