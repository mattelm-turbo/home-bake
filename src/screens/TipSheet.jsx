import { useContext, useState } from "react";
import { AppCtx } from "../appContext.js";
import { TIP_PRESETS, callTips, goToStripe, tipCents } from "../lib/tips.js";
import { useDialog } from "../lib/useDialog.js";
import { supabase } from "../supabaseClient";
import { ic, t } from "../theme.js";
import { I } from "../ui.jsx";

// "Tip your baker": pick an amount, then pay on Stripe's page.
export const TipSheet = ({ order, onClose }) => {
  const { bp, money, s } = useContext(AppCtx);
  const [pick, setPick] = useState(TIP_PRESETS[0]); // a preset, or "other"
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const ref = useDialog(true, () => !busy && onClose());
  const name = order.seller?.name || "your baker";
  const cents = pick === "other" ? tipCents(text) : pick * 100;
  const pay = async () => {
    if (!cents) { setErr("Enter an amount from $5 to $100"); return; }
    setBusy(true); setErr("");
    try {
      const { url } = await callTips(supabase, "checkout", { order_id: order.id, amount_cents: cents });
      goToStripe(url);
    } catch (e) { setErr(e.message); setBusy(false); }
  };
  return <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 250, display: "flex", alignItems: bp.mobile ? "flex-end" : "center", justifyContent: "center" }} onClick={() => !busy && onClose()}>
    <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="tip-title" onClick={e => e.stopPropagation()} style={{ outline: "none", position: "relative", width: "100%", maxWidth: 440, maxHeight: "92vh", overflowY: "auto", boxSizing: "border-box", background: t.card, borderRadius: bp.mobile ? "20px 20px 0 0" : t.r, padding: "20px 20px 28px" }}>
      <button type="button" aria-label="Close" disabled={busy} onClick={onClose} style={{ position: "absolute", top: 8, right: 8, width: 44, height: 44, border: "none", background: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}><I d={ic.x} s={20} c={t.txt} /></button>
      <h2 id="tip-title" style={{ fontSize: 18, fontWeight: 700, margin: "4px 44px 6px 0" }}>Tip {name}</h2>
      <p style={{ fontSize: 14, color: "#57534e", lineHeight: 1.5, margin: "0 0 16px" }}>Loved your order? Say thanks with a tip.</p>
      <div role="radiogroup" aria-label="Tip amount" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        {[...TIP_PRESETS, "other"].map(x => <button key={x} type="button" role="radio" aria-checked={pick === x} disabled={busy} onClick={() => { setPick(x); setErr(""); }} style={{ ...s.chip(pick === x), minWidth: 64, flex: 1, fontSize: 15 }}>{x === "other" ? "Other" : `$${x}`}</button>)}
      </div>
      {pick === "other" && <div style={{ marginBottom: 12 }}>
        <label htmlFor="tip-other" style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>Amount ($5 to $100)</label>
        <input id="tip-other" inputMode="decimal" value={text} disabled={busy} aria-invalid={!!err && !cents} onChange={e => { setText(e.target.value); setErr(""); }} onKeyDown={e => { if (e.key === "Enter") pay(); }} placeholder="e.g. 15" style={{ ...s.inp, minHeight: 44 }} />
      </div>}
      {err && <div role="alert" style={{ fontSize: 13, color: "#b91c1c", marginBottom: 12 }}>{err}</div>}
      <button type="button" disabled={busy} onClick={pay} style={{ ...s.btn(true), opacity: busy ? 0.6 : 1 }}>{busy ? "Opening Stripe..." : cents ? `Pay ${money(cents / 100)} with Stripe` : "Pay with Stripe"}</button>
      <p style={{ fontSize: 12, color: "#57534e", lineHeight: 1.5, margin: "12px 0 0" }}>You pay by card on Stripe&apos;s secure page. Stripe&apos;s card fee comes out of the tip, and {name} receives the rest.</p>
    </div>
  </div>;
};
