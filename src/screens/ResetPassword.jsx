// Opened by the link in a password-reset email: the person is signed in by the link and sets a new password here.
import { useState } from "react";
import { supabase } from "../supabaseClient";
import { t } from "../theme.js";

export function ResetPassword({ s, email, onDone, onCancel }) {
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  // Accounts with an authenticator app must enter its code before the password can change.
  async function stepUp() {
    if (!/^\d{6}$/.test(code)) return "Enter the 6-digit code from your authenticator app.";
    const { data } = await supabase.auth.mfa.listFactors();
    const f = data?.totp?.find(x => x.status === "verified");
    const { error } = f ? await supabase.auth.mfa.challengeAndVerify({ factorId: f.id, code }) : { error: true };
    return error ? "That code didn't work. Try the newest code." : "";
  }
  async function save() {
    if (busy) return;
    if (pass.length < 6) { setErr("Password must be at least 6 characters."); return; }
    if (pass !== again) { setErr("The passwords don't match."); return; }
    setErr(""); setBusy(true);
    try {
      if (needCode) { const m = await stepUp(); if (m) { setErr(m); return; } setNeedCode(false); /* a code works once, and this session now has it */ }
      const { error } = await supabase.auth.updateUser({ password: pass });
      if (!error) { onDone(); return; }
      if (error.code === "insufficient_aal") { setNeedCode(true); setErr("Enter the code from your authenticator app to finish."); return; }
      setErr(error.code === "same_password" ? "Choose a password you haven't used here before." : error.message || "Couldn't save your password. Please try again.");
    } catch { setErr("Couldn't save your password. Please try again."); }
    finally { setBusy(false); }
  }
  const lab = { fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 };
  const onKeyDown = e => { if (e.key === "Enter") save(); };
  return <div style={{ ...s.page, display: "flex", alignItems: "center", justifyContent: "center", padding: 20, boxSizing: "border-box" }}>
    <div style={{ ...s.card, width: "100%", maxWidth: 440, padding: 24 }}>
      <h1 style={{ fontSize: 20, margin: "0 0 4px" }}>Set a new password</h1>
      <div style={{ fontSize: 13, color: t.mut, marginBottom: 16, overflowWrap: "anywhere" }}>For {email}</div>
      <div style={{ marginBottom: 12 }}><label htmlFor="rp-new" style={lab}>New password (min 6 characters)</label>
        <input id="rp-new" type="password" autoComplete="new-password" style={{ ...s.inp, minHeight: 44 }} value={pass} onChange={e => setPass(e.target.value)} onKeyDown={onKeyDown}/></div>
      <div style={{ marginBottom: 16 }}><label htmlFor="rp-again" style={lab}>Type it again</label>
        <input id="rp-again" type="password" autoComplete="new-password" style={{ ...s.inp, minHeight: 44 }} value={again} onChange={e => setAgain(e.target.value)} onKeyDown={onKeyDown}/></div>
      {needCode && <div style={{ marginBottom: 16 }}><label htmlFor="rp-code" style={lab}>6-digit authenticator code</label>
        <input id="rp-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} style={{ ...s.inp, minHeight: 44 }} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))} onKeyDown={onKeyDown}/></div>}
      {err && <div role="alert" style={{ padding: "10px 14px", background: "#fef2f2", borderRadius: t.rs, color: "#b91c1c", fontSize: 13, marginBottom: 12 }}>{err}</div>}
      <button type="button" style={{ ...s.btn(true), minHeight: 44, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={save}>{busy ? "Saving..." : "Save password"}</button>
      <button type="button" style={{ ...s.btn(false), minHeight: 44, marginTop: 8 }} disabled={busy} onClick={onCancel}>Cancel and sign out</button>
    </div>
  </div>;
}
