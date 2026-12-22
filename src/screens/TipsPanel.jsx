import { useContext, useEffect, useState } from "react";
import { AppCtx } from "../appContext.js";
import { callTips, goToStripe } from "../lib/tips.js";
import { supabase } from "../supabaseClient";
import { ic, t } from "../theme.js";
import { I } from "../ui.jsx";

// Your Kitchen → Tips: the baker connects their own Stripe account. Hidden until Stripe is switched on.
export const TipsPanel = () => {
  const { s, showError } = useContext(AppCtx);
  const [st, setSt] = useState(null); // null while loading
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    callTips(supabase, "status").then(x => { if (live) setSt(x); }, () => { if (live) setSt({ failed: true }); });
    return () => { live = false; };
  }, []);
  if (!st || st.failed || !st.configured) return null;
  const setUp = async () => {
    setBusy(true);
    try { goToStripe((await callTips(supabase, "onboard")).url); }
    catch (e) { showError(e.message); setBusy(false); }
  };
  return <section aria-labelledby="tips-title" style={s.panel}>
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <h2 id="tips-title" style={{ ...s.title, flex: 1 }}>Tips</h2>
      {st.ready && <span style={{ display: "flex", alignItems: "center", gap: 4, color: "#166534", fontSize: 13, fontWeight: 600 }}><I d={ic.check} s={18} c="#166534" />On</span>}
    </div>
    <div style={{ ...s.help, marginTop: 2 }}>{st.ready
      ? "Buyers can tip you after a completed order. Stripe's card fee comes out of each tip, and the rest goes to your Stripe balance."
      : st.submitted
        ? "Stripe is checking your details, or needs something more. Tips switch on once Stripe approves your account."
        : "Let buyers tip you by card after a completed order. You set up your own account with Stripe, which checks your ID and pays into your bank. Stripe's card fee comes out of each tip."}</div>
    {st.ready
      ? <a href="https://dashboard.stripe.com/" target="_blank" rel="noopener noreferrer" style={{ display: "inline-flex", alignItems: "center", minHeight: 44, fontSize: 14, fontWeight: 600, color: t.pri }}>Open my Stripe account</a>
      : <button type="button" disabled={busy} onClick={setUp} style={{ ...s.btnS(true), minHeight: 44, marginTop: 10, opacity: busy ? 0.6 : 1 }}>{busy ? "Opening Stripe..." : st.started ? "Continue with Stripe" : "Set up tips"}</button>}
  </section>;
};
