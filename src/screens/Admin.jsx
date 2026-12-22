// Admin Dashboard (owner request, 9 Dec). Loaded lazily, only when an admin opens it
// (Account → Admin, or #admin). This file holds no secrets and hides nothing the server
// allows: every read and action is an admin_* database function or an admin edge
// function that checks is_admin() (a listed admin signed in with an authenticator code).
// Security R11/R12: entering needs the MFA step-up; the screen renders only after
// is_admin() is true; user text is shown as plain React text.
import { IssuePhotos } from "./IssuePhotos.jsx";
import { fulfilLine } from "../lib/timing.js";
import { useCallback, useContext, useEffect, useState } from "react";
import { AppCtx } from "../appContext.js";
import { supabase } from "../supabaseClient";
import { t } from "../theme.js";
import { loadSuburbs, matchSuburb } from "../lib/suburbs.js";

const TABS = [["overview", "Overview"], ["accounts", "Accounts"], ["orders", "Orders"], ["moderation", "Moderation"], ["deletions", "Deletions"], ["log", "Log"]];
const ACCOUNT_CHIPS = [["all", "All"], ["sellers", "Sellers"], ["buyers", "Buyers"], ["suspended", "Suspended"], ["hidden", "Shop hidden"], ["paused", "Paused"], ["needs_look", "Needs a look"], ["verified", "Verified"], ["verified_old", "Verified 12+ months ago"]];
const ORDER_CHIPS = [["open", "Open"], ["stuck", "Stuck"], ["disputed", "Disputed"], ["all", "All"], ["completed", "Completed"], ["cancelled", "Cancelled"]];
const RED = "#b91c1c";
const tap = { minHeight: 44 };
const fmtDate = v => (v ? new Date(v).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "—");
const fmtTime = v => (v ? new Date(v).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
const shortId = id => String(id || "").slice(0, 8);
const label = v => (v == null || v === "" ? "—" : String(v));
// en-AU currency with thousands separators ($18,234.75).
const AUD = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const money = v => AUD.format(Number(v || 0));
const orderTotal = obj => Object.values(obj || {}).reduce((a, b) => a + Number(b || 0), 0);

// Reason pick-lists per action (Product point 4). The free text is optional; the chosen
// reason alone is long enough for the server's 10-character minimum.
const REASONS = {
  suspend: ["Unsafe or prohibited food", "Abuse or harassment", "Fraud or payment problem", "Repeated complaints"],
  unsuspend: ["Issue resolved after review", "Suspended by mistake"],
  hide_shop: ["Listing breaks food rules", "Misleading shop details", "Under investigation"],
  unhide_shop: ["Issue resolved after review", "Hidden by mistake"],
  hide_item: ["Item breaks food rules", "Misleading item details", "Needs refrigeration"],
  unhide_item: ["Issue resolved after review", "Hidden by mistake"],
  cancel_order: ["Buyer asked us to cancel", "Seller can't fulfil it", "Order stuck with no response", "Fraud or payment problem"],
  remove_review: ["Abusive or offensive language", "Personal details in review", "Not about the order", "Spam"],
  delete_account: ["User asked to delete their account"],
  unverify: ["Proof expired", "Proof not valid", "Verified by mistake"],
  reset_order_count: ["Fake or self-placed orders", "Order count manipulation", "Confirmed fraud"],
};

// Runs an admin function and turns its errors into a short message.
async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message || "Something went wrong");
  return data;
}
async function invoke(fn, body) {
  const { data, error } = await supabase.functions.invoke(fn, { body });
  if (error) {
    let message = error.message || "Something went wrong";
    try { message = (await error.context?.json?.())?.error || message; } catch { /* keep the generic message */ }
    throw new Error(message);
  }
  return data;
}

// ─── Entry gate: MFA step-up, then is_admin() ────────────────────────────────
function Gate({ onReady, onDenied }) {
  const { s, session, handleLogout } = useContext(AppCtx);
  const [stage, setStage] = useState("checking"); // checking | denied | challenge | enrol | error
  const [factorId, setFactorId] = useState(null);
  const [qr, setQr] = useState(null);
  const [secret, setSecret] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const check = useCallback(async () => {
    setErr("");
    try {
      // Only listed admins get as far as the authenticator (Security L1).
      // Not listed: say so (and which account this is) instead of a silent redirect (PM).
      // No authenticator set-up is offered here (Security L1).
      if ((await rpc("am_i_admin")) !== true) { setStage("denied"); return; }
      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal?.currentLevel === "aal2") {
        const ok = await rpc("is_admin");
        if (ok === true) onReady(); else setStage("denied");
        return;
      }
      const { data: factors } = await supabase.auth.mfa.listFactors();
      const totp = (factors?.totp || []).find(f => f.status === "verified");
      if (totp) { setFactorId(totp.id); setStage("challenge"); return; }
      setStage("enrol");
    } catch {
      setStage("error");
    }
  }, [onReady]);

  useEffect(() => { let live = true; Promise.resolve().then(() => { if (live) check(); }); return () => { live = false; }; }, [check]);

  async function startEnrol() {
    setBusy(true); setErr("");
    // Clear an unfinished enrolment from an earlier visit, then start a new one.
    const { data: factors } = await supabase.auth.mfa.listFactors();
    for (const f of (factors?.all || []).filter(f => f.factor_type === "totp" && f.status !== "verified")) await supabase.auth.mfa.unenroll({ factorId: f.id });
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "HomeBaked admin" });
    setBusy(false);
    if (error) { setErr("Couldn't start set-up. Please try again."); return; }
    setFactorId(data.id); setQr(data.totp?.qr_code || null); setSecret(data.totp?.secret || "");
  }

  async function verify() {
    if (!/^\d{6}$/.test(code.trim())) { setErr("Enter the 6-digit code from your authenticator app."); return; }
    setBusy(true); setErr("");
    let { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    // Auth refuses when the challenge and the answer come from different IP addresses (a
    // phone switching between Wi-Fi and mobile data). Try once more with a new challenge.
    if (error?.code === "mfa_ip_address_mismatch") ({ error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() }));
    setBusy(false);
    if (error?.code === "mfa_ip_address_mismatch") { setErr("Your connection changed while checking the code. Stay on one network (Wi-Fi or mobile data) and try again."); return; }
    if (error) { setErr("That code didn't work. Check the time on your phone and try the newest code."); return; }
    setCode(""); setStage("checking"); check();
  }

  const codeInput = <>
    <label htmlFor="admin-code" style={{ fontSize: 12, fontWeight: 600, display: "block", margin: "12px 0 4px" }}>6-digit code</label>
    <input id="admin-code" style={{ ...s.inp, fontSize: 20, letterSpacing: 4, textAlign: "center" }} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
      value={code} onChange={e => { setCode(e.target.value.replace(/\D/g, "")); setErr(""); }} onKeyDown={e => e.key === "Enter" && verify()} />
    {err && <div role="alert" style={{ color: RED, fontSize: 13, marginTop: 8 }}>{err}</div>}
    <button type="button" style={{ ...s.btn(true), ...tap, marginTop: 12, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={verify}>Verify</button>
  </>;

  return <div style={{ ...s.sec, paddingTop: 16 }}><div style={{ ...s.card, padding: 16 }}>
    <h2 style={{ fontSize: 18, margin: "0 0 8px" }}>Admin</h2>
    {stage === "checking" && <div style={{ color: t.mut, fontSize: 14 }}>Checking…</div>}
    {stage === "denied" && <>
      <div role="alert" style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>Not an admin on this account</div>
      <div style={{ fontSize: 14, color: "#57534e", lineHeight: 1.5, overflowWrap: "anywhere" }}>You're signed in as <b>{session?.user?.email || "this account"}</b>. If you have another account, sign out and sign in with that one.</div>
      <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
        <button type="button" style={{ ...s.btn(false), ...tap, flex: 1, minWidth: 140 }} onClick={onDenied}>Back to Browse</button>
        <button type="button" style={{ ...s.btn(false), ...tap, flex: 1, minWidth: 140, color: RED }} onClick={handleLogout}>Sign out</button>
      </div>
    </>}
    {stage === "error" && <><div role="alert" style={{ color: RED, fontSize: 14 }}>Couldn't check your access.</div>
      <button type="button" style={{ ...s.btn(false), ...tap, marginTop: 12 }} onClick={() => { setStage("checking"); check(); }}>Try again</button></>}
    {stage === "challenge" && <><div style={{ fontSize: 14, color: t.mut, lineHeight: 1.5 }}>Enter the code from your authenticator app to open Admin.</div>{codeInput}</>}
    {stage === "enrol" && !factorId && <>
      <div style={{ fontSize: 14, color: t.mut, lineHeight: 1.5 }}>Admin needs an authenticator app (for example Google Authenticator or 1Password) on your phone. Set it up once; you'll enter a code each time you open Admin.</div>
      {err && <div role="alert" style={{ color: RED, fontSize: 13, marginTop: 8 }}>{err}</div>}
      <button type="button" style={{ ...s.btn(true), ...tap, marginTop: 12, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={startEnrol}>Set up authenticator</button>
    </>}
    {stage === "enrol" && factorId && <>
      <div style={{ fontSize: 14, color: t.mut, lineHeight: 1.5 }}>Scan this with your authenticator app, then enter the code it shows.</div>
      {qr && <img src={qr} alt="QR code for your authenticator app" width={180} height={180} style={{ display: "block", margin: "12px auto", background: "#fff" }} />}
      {secret && <div style={{ fontSize: 12, color: t.mut, wordBreak: "break-all" }}>Can't scan? Enter this key: <span style={{ fontFamily: "monospace" }}>{secret}</span></div>}
      {codeInput}
    </>}
  </div></div>;
}

// ─── Bottom sheets ───────────────────────────────────────────────────────────
function Sheet({ title, onClose, children, z = 220 }) {
  useEffect(() => {
    const onKey = e => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: z, display: "flex", alignItems: "flex-end", justifyContent: "center" }} onClick={onClose}>
    <div role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}
      style={{ background: t.bg, width: "100%", maxWidth: 640, maxHeight: "88vh", overflowY: "auto", overflowX: "hidden", borderRadius: "16px 16px 0 0", padding: "16px 16px calc(24px + env(safe-area-inset-bottom, 0px))", boxSizing: "border-box" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
        <h2 style={{ fontSize: 17, margin: 0, flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close" style={{ ...tap, minWidth: 44, background: "none", border: "none", fontSize: 22, cursor: "pointer", color: t.mut }}>×</button>
      </div>
      {children}
    </div>
  </div>;
}

// Confirm sheet (Product point 4): names the target, says the consequence, needs a reason;
// account deletion also needs the name typed.
function Confirm({ c, onClose, onDone }) {
  const { s } = useContext(AppCtx);
  const [pick, setPick] = useState("");
  const [note, setNote] = useState("");
  const [typed, setTyped] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const reason = c.noNote ? pick : (pick + (note.trim() ? `: ${note.trim()}` : "")).slice(0, 500);
  const nameOk = !c.typeName || typed.trim().toLocaleLowerCase() === c.typeName.trim().toLocaleLowerCase();
  const msgOk = !c.message || (msg.trim().length > 0 && msg.trim().length <= 1000);
  const ready = pick && nameOk && msgOk && !busy;
  async function go() {
    if (!ready) return;
    setBusy(true); setErr("");
    try {
      const res = await c.run(reason, msg.trim());
      onDone(c, reason, res);
    } catch (e) {
      setErr(e.message || "Something went wrong");
      setBusy(false);
    }
  }
  return <Sheet title={c.title} onClose={onClose} z={240}>
    <div style={{ fontSize: 14, lineHeight: 1.5, marginBottom: 12 }}>{c.consequence}</div>
    {c.message && <>
      <label htmlFor="admin-msg" style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>Message to buyer & seller (required)</label>
      <div id="admin-msg-hint" style={{ fontSize: 12, color: "#57534e", marginBottom: 4 }}>Both of them see this in their order chat, from "HomeBaked".</div>
      <textarea id="admin-msg" style={{ ...s.ta, marginBottom: 12 }} maxLength={1000} value={msg} onChange={e => setMsg(e.target.value)} aria-describedby="admin-msg-hint" />
    </>}
    <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
      <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>{c.message ? "Internal reason (required, never sent)" : "Reason (required)"}</legend>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {REASONS[c.kind].map(r => <button key={r} type="button" aria-pressed={pick === r} onClick={() => setPick(r)} style={{ ...s.btnS(pick === r), ...tap }}>{r}</button>)}
      </div>
    </fieldset>
    {!c.noNote && <>
      <label htmlFor="admin-note" style={{ fontSize: 12, fontWeight: 600, display: "block", margin: "12px 0 4px" }}>{c.message ? "Internal notes (optional, never sent)" : "Details (optional)"}</label>
      <textarea id="admin-note" style={s.ta} maxLength={400} value={note} onChange={e => setNote(e.target.value)} />
    </>}
    {c.typeName && <>
      <label htmlFor="admin-typed" style={{ fontSize: 12, fontWeight: 600, display: "block", margin: "12px 0 4px" }}>Type <b>{c.typeName}</b> to confirm</label>
      <input id="admin-typed" style={s.inp} value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off" aria-describedby="admin-typed-hint" />
      <div id="admin-typed-hint" aria-live="polite" style={{ fontSize: 12, color: RED, minHeight: 16, marginTop: 4 }}>{typed.trim() && !nameOk ? "Name doesn't match" : ""}</div>
    </>}
    {err && <div role="alert" style={{ color: RED, fontSize: 13, marginTop: 10 }}>{err}</div>}
    <button type="button" disabled={!ready} onClick={go}
      style={{ ...s.btn(true), ...tap, marginTop: 14, background: RED, opacity: ready ? 1 : 0.45, cursor: ready ? "pointer" : "not-allowed" }}>{busy ? "Working…" : c.button}</button>
  </Sheet>;
}

// Verify sheet (tiers spec B6): council, proof seen and date seen are required; the server
// builds the audit reason ("Council registration seen: City of Subiaco · Notification receipt · 12 Dec 2026").
const PROOFS = ["Registration certificate", "Notification receipt", "Email from council"];
const todayISO = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
function VerifyForm({ c, onClose, onDone }) {
  const { s } = useContext(AppCtx);
  const [council, setCouncil] = useState("");
  const [proof, setProof] = useState("");
  const [seen, setSeen] = useState(todayISO());
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(seen) && seen <= todayISO();
  const ready = council.trim().length >= 2 && proof && dateOk && !busy;
  async function go() {
    if (!ready) return;
    setBusy(true); setErr("");
    try { const res = await c.run({ council: council.trim(), proof, seen_on: seen, notes: notes.trim() || null }); onDone(c, res?.reason, res); }
    catch (e) { setErr(e.message || "Something went wrong"); setBusy(false); }
  }
  return <Sheet title={c.title} onClose={onClose} z={240}>
    <div style={{ fontSize: 14, lineHeight: 1.5, marginBottom: 12 }}>{c.consequence}</div>
    <label htmlFor="verify-council" style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>Council (required)</label>
    <input id="verify-council" style={s.inp} maxLength={100} placeholder="e.g. City of Subiaco" value={council} onChange={e => setCouncil(e.target.value)} />
    <fieldset style={{ border: "none", padding: 0, margin: "12px 0 0" }}>
      <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Proof seen (required)</legend>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {PROOFS.map(p => <button key={p} type="button" aria-pressed={proof === p} onClick={() => setProof(p)} style={{ ...s.btnS(proof === p), ...tap }}>{p}</button>)}
      </div>
    </fieldset>
    <label htmlFor="verify-date" style={{ fontSize: 12, fontWeight: 600, display: "block", margin: "12px 0 4px" }}>Date seen (required)</label>
    <input id="verify-date" type="date" style={{ ...s.inp, minHeight: 44 }} max={todayISO()} value={seen} onChange={e => setSeen(e.target.value)} aria-describedby="verify-date-hint" />
    <div id="verify-date-hint" aria-live="polite" style={{ fontSize: 12, color: RED, minHeight: 16, marginTop: 4 }}>{seen && !dateOk ? "Choose today or an earlier date" : ""}</div>
    <label htmlFor="verify-notes" style={{ fontSize: 12, fontWeight: 600, display: "block", margin: "8px 0 4px" }}>Notes (optional, admins only)</label>
    <textarea id="verify-notes" style={s.ta} maxLength={500} value={notes} onChange={e => setNotes(e.target.value)} />
    {err && <div role="alert" style={{ color: RED, fontSize: 13, marginTop: 10 }}>{err}</div>}
    <button type="button" disabled={!ready} onClick={go}
      style={{ ...s.btn(true), ...tap, marginTop: 14, opacity: ready ? 1 : 0.45, cursor: ready ? "pointer" : "not-allowed" }}>{busy ? "Working…" : c.button}</button>
  </Sheet>;
}

// ─── Small pieces ────────────────────────────────────────────────────────────
const Badge = ({ kind, children }) => {
  const c = { warn: ["#fef3c7", "#92400e"], bad: ["#fee2e2", "#991b1b"], ok: [t.okBg, "#166534"], info: ["#dbeafe", "#1e40af"], plain: ["#f5f5f4", "#44403c"] }[kind] || ["#f5f5f4", "#44403c"];
  return <span style={{ display: "inline-block", padding: "3px 10px", borderRadius: 20, fontSize: 11, fontWeight: 600, background: c[0], color: c[1], whiteSpace: "nowrap" }}>{children}</span>;
};
const reasonText = r => ({ wrong_item: "Wrong item", quality_issue: "Quality issue", damaged: "Damaged", not_received: "Not received", other: "Other" }[r] || r);
const Waiting = ({ d }) => d.waiting_on ? <>{d.no_reply && <Badge kind="bad">No reply</Badge>}<Badge kind={d.waiting_on === "you" ? "bad" : "plain"}>Waiting on {d.waiting_on}</Badge></> : null;
const openFor = at => { const h = Math.max(0, Math.floor((Date.now() - new Date(at)) / 3600000)); return h < 48 ? `${h} h` : `${Math.floor(h / 24)} days`; };
const STATUS_KIND = { pending: "warn", confirmed: "info", ready: "info", completed: "ok", cancelled: "plain", disputed: "bad" };
const accountStatus = a => a.is_admin ? "Admin" : a.suspended ? "Suspended" : a.deletion_requested_at ? "Deletion requested"
  : a.shop_hidden_by_admin ? "Shop hidden" : a.orders_paused ? "Paused" : a.is_seller ? "Seller" : "Buyer";
const accountBadge = a => a.is_admin ? <Badge kind="info">Admin</Badge>
  : a.suspended ? <Badge kind="bad">Suspended</Badge>
  : a.deletion_requested_at ? <Badge kind="warn">Deletion requested</Badge>
  : a.shop_hidden_by_admin ? <Badge kind="bad">Shop hidden</Badge>
  : a.orders_paused ? <Badge kind="warn">Paused</Badge>
  : <Badge kind="plain">{a.is_seller ? "Seller" : "Buyer"}</Badge>;

function Row({ onClick, children, label: aria }) {
  const { s } = useContext(AppCtx);
  return <button type="button" onClick={onClick} aria-label={aria}
    style={{ ...s.card, ...tap, display: "block", width: "100%", textAlign: "left", padding: 12, marginBottom: 8, border: "none", cursor: "pointer", font: "inherit", color: t.txt }}>{children}</button>;
}
// Spec item 10: an existing seller whose saved suburb isn't on the built-in list.
function SuburbCheck({ suburb, state }) {
  const [matched, setMatched] = useState(null);
  useEffect(() => { let on = true; loadSuburbs().then(list => { if (on) setMatched(!!matchSuburb(list, suburb, state)); }, () => {}); return () => { on = false; }; }, [suburb, state]);
  return matched === false ? <Line k="Suburb" v={<span style={{ color: "#b45309", fontWeight: 600 }}>Suburb not matched: "{suburb}, {state || "?"}" isn't on the suburb list</span>} /> : null;
}
const Line = ({ k, v }) => <div style={{ display: "flex", gap: 8, fontSize: 13, padding: "4px 0", borderBottom: `1px solid ${t.bdr}` }}>
  <div style={{ color: t.mut, width: 110, flexShrink: 0 }}>{k}</div><div style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{v}</div></div>;
const H = ({ children }) => <h3 style={{ fontSize: 14, margin: "16px 0 6px" }}>{children}</h3>;
const Empty = ({ children }) => <div style={{ color: t.mut, fontSize: 13, padding: "12px 0" }}>{children}</div>;
const LastAction = ({ a }) => a ? <div style={{ fontSize: 12, color: t.mut, marginTop: 12 }}>Last action by you: {a.action.replace(/_/g, " ")} · {fmtTime(a.at)} · {a.reason}</div> : null;

function useList(load, deps) {
  const [rows, setRows] = useState([]);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState(0);
  const [state, setState] = useState("loading");
  const fetchPage = useCallback(async p => {
    setState("loading");
    try {
      const data = (await load(p)) || [];
      setMore(data.length > 20);
      setRows(prev => (p === 0 ? data.slice(0, 20) : [...prev, ...data.slice(0, 20)]));
      setPage(p);
      setState("ok");
    } catch {
      setState("error");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { let live = true; Promise.resolve().then(() => { if (live) fetchPage(0); }); return () => { live = false; }; }, [fetchPage]);
  return { rows, more, state, reload: () => fetchPage(0), next: () => fetchPage(page + 1) };
}

function ListFooter({ list }) {
  const { s } = useContext(AppCtx);
  if (list.state === "error") return <div role="alert" style={{ color: RED, fontSize: 13, padding: "8px 0" }}>Couldn't load. <button type="button" onClick={list.reload} style={{ ...s.btnS(false), ...tap }}>Try again</button></div>;
  if (list.state === "loading") return <Empty>Loading…</Empty>;
  if (!list.rows.length) return <Empty>Nothing here.</Empty>;
  return list.more ? <button type="button" onClick={list.next} style={{ ...s.btn(false), ...tap }}>Load more</button> : null;
}

function Chips({ value, onChange, options, label: aria }) {
  const { s } = useContext(AppCtx);
  return <div role="group" aria-label={aria} style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "8px 0" }}>
    {options.map(([k, l]) => <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)} style={{ ...s.btnS(value === k), ...tap }}>{l}</button>)}
  </div>;
}

// ─── Tabs ────────────────────────────────────────────────────────────────────
function Overview({ data, sys, onTile }) {
  const { s } = useContext(AppCtx);
  if (!data) return <Empty>Loading…</Empty>;
  const tiles = [
    ["deletions", "Deletion requests", data.deletions_pending],
    ["disputes", "Open issues", data.disputes_open],
    ["stuck", "Stuck orders", data.orders_stuck],
    ["paused", "Paused kitchens", data.kitchens_paused],
    ["needs_look", "Sellers needing a look", data.sellers_needing_look ?? 0],
  ];
  const num = (k, v) => <div style={{ ...s.card, padding: 12 }}><div style={{ fontSize: 12, color: t.mut }}>{k}</div><div style={{ fontSize: 18, fontWeight: 700 }}>{v}</div></div>;
  return <>
    <H>Needs you now</H>
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
      {tiles.map(([k, l, n]) => <button key={k} type="button" onClick={() => onTile(k)}
        style={{ ...s.card, ...tap, border: Number(n) > 0 ? "1.5px solid #b45309" : "none", padding: 12, textAlign: "left", cursor: "pointer", font: "inherit", color: t.txt }}>
        <div style={{ fontSize: 24, fontWeight: 800 }}>{n}</div><div style={{ fontSize: 13, color: t.mut }}>{l}</div></button>)}
    </div>
    <H>Totals</H>
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
      {num("Sellers", data.sellers)}{num("Buyers", data.buyers)}
      {num("Active kitchens", data.kitchens_active)}{num("Suspended", data.accounts_suspended)}
      {num("Orders today", orderTotal(data.orders_today))}{num("Orders, 7 days", orderTotal(data.orders_7d))}
      {num("Orders, all time", orderTotal(data.orders_all))}{num("Completed sales, 7 days", money(data.gmv_7d))}
      {num("Completed sales, 30 days", money(data.gmv_30d))}{num("Completed sales, all time", money(data.gmv_all))}
    </div>
    <H>System</H>
    {sys ? <div style={{ ...s.card, padding: 12 }}>
      <Line k="Latest migration" v={sys.latest_migration ? `${sys.latest_migration.version} ${sys.latest_migration.name}` : "—"} />
      <Line k="Emails, 7 days" v={`${sys.emails_sent_7d} sent, ${sys.emails_failed_7d} not sent`} />
      <Line k="Last email not sent" v={sys.last_email_failure ? `${sys.last_email_failure.type} · ${sys.last_email_failure.status} · ${fmtTime(sys.last_email_failure.at)}` : "None"} />
      <div style={{ fontSize: 12, color: t.mut, marginTop: 6 }}>Function versions: Supabase dashboard → Edge Functions.</div>
    </div> : <Empty>Loading…</Empty>}
  </>;
}

function Accounts({ initialKind, openAccount, version }) {
  const { s } = useContext(AppCtx);
  const [kind, setKind] = useState(initialKind || "all");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const list = useList(p => rpc("admin_list_accounts", { search, kind, page: p }), [search, kind, version]);
  return <>
    <form role="search" onSubmit={e => { e.preventDefault(); setSearch(q); }} style={{ display: "flex", gap: 8 }}>
      <label htmlFor="admin-acc-q" style={{ position: "absolute", left: -9999 }}>Search accounts</label>
      <input id="admin-acc-q" style={{ ...s.inp, flex: 1, minWidth: 0 }} placeholder="Name, handle or suburb" value={q} onChange={e => setQ(e.target.value)} />
      <button type="submit" style={{ ...s.btnS(true), ...tap }}>Search</button>
    </form>
    <Chips value={kind} onChange={setKind} options={ACCOUNT_CHIPS} label="Filter accounts" />
    {list.rows.map(a => <Row key={a.id} onClick={() => openAccount(a.id)} label={`${a.name || "No name"}, ${accountStatus(a)}${a.needs_look ? ", needs a look" : ""}, open details`}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 600, fontSize: 14, overflowWrap: "anywhere" }}>{a.name || "No name"}</div>
          <div style={{ fontSize: 12, color: t.mut }}>{[a.handle, a.suburb].filter(Boolean).join(" · ")} · joined {fmtDate(a.created_at)}</div></div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end" }}>{accountBadge(a)}{a.needs_look && <Badge kind="warn">Needs a look</Badge>}</div>
      </div>
    </Row>)}
    <ListFooter list={list} />
  </>;
}

function Orders({ initialStatus, openOrder, version }) {
  const { s } = useContext(AppCtx);
  const [status, setStatus] = useState(initialStatus || "open");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const list = useList(p => rpc("admin_list_orders", { status, seller: null, since: since || null, until: until || null, page: p }), [status, since, until, version]);
  return <>
    <Chips value={status} onChange={setStatus} options={ORDER_CHIPS} label="Filter orders" />
    <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
      <label style={{ flex: 1, fontSize: 12, fontWeight: 600 }}>From<input type="date" style={{ ...s.inp, ...tap, marginTop: 4 }} value={since} onChange={e => setSince(e.target.value)} /></label>
      <label style={{ flex: 1, fontSize: 12, fontWeight: 600 }}>To<input type="date" style={{ ...s.inp, ...tap, marginTop: 4 }} value={until} onChange={e => setUntil(e.target.value)} /></label>
    </div>
    {list.rows.map(o => <Row key={o.id} onClick={() => openOrder(o.id)} label={`Order ${shortId(o.id)}, ${o.status}${o.stuck ? ", stuck" : ""}, open details`}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 14, overflowWrap: "anywhere" }}>{o.seller_name || "Deleted user"} ← {o.buyer_name || "Deleted user"}</div>
          <div style={{ fontSize: 12, color: t.mut }}>#{shortId(o.id)} · {fmtTime(o.created_at)} · {money(o.total)}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end" }}>
          <Badge kind={STATUS_KIND[o.status]}>{o.status}</Badge>{o.stuck && <Badge kind="bad">Stuck</Badge>}
        </div>
      </div>
    </Row>)}
    <ListFooter list={list} />
  </>;
}

function Moderation({ openOrder, ask, version }) {
  const { s } = useContext(AppCtx);
  const [disputes, setDisputes] = useState([]);
  const list = useList(async p => {
    const d = await rpc("admin_list_moderation", { page: p });
    if (p === 0) setDisputes(d.disputes || []);
    return d.reviews;
  }, [version]);
  const reviews = list.rows;
  return <>
    <H>Open issues ({disputes.length})</H>
    {disputes.map(d => <Row key={d.id} onClick={() => openOrder(d.order_id)} label={`Issue on order ${shortId(d.order_id)}, waiting on ${d.waiting_on || "baker"}, open order`}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 4 }}><div style={{ fontWeight: 600, fontSize: 14, flex: 1 }}>{reasonText(d.reason)}</div><Waiting d={d} /></div>
      <div style={{ fontSize: 13, overflowWrap: "anywhere" }}>{d.description}</div>
      <div style={{ fontSize: 12, color: t.mut, marginTop: 4 }}>{d.buyer_name || "Deleted user"} → {d.seller_name || "Deleted user"} · {d.total != null ? `${money(d.total)} · ` : ""}open {openFor(d.created_at)}</div>
    </Row>)}
    {list.state === "ok" && !disputes.length && <Empty>No open issues.</Empty>}
    <H>Recent reviews</H>
    {reviews.map(r => <div key={r.id} style={{ ...s.card, padding: 12, marginBottom: 8 }}>
      <div style={{ fontSize: 14 }}><b>{"★".repeat(r.rating || 0)}</b> <span style={{ color: t.mut, fontSize: 12 }}>({r.rating} of 5)</span></div>
      <div style={{ fontSize: 13, overflowWrap: "anywhere", margin: "4px 0" }}>{r.comment || <i style={{ color: t.mut }}>No comment</i>}</div>
      <div style={{ fontSize: 12, color: t.mut }}>{r.buyer_name || "Deleted user"} → {r.seller_name || "Deleted user"} · {fmtDate(r.created_at)}</div>
      <button type="button" onClick={() => ask({ kind: "remove_review", title: `Remove this review of ${r.seller_name || "Deleted user"}?`,
        consequence: "The review is deleted for everyone. Its text is kept in the admin log.", button: "Remove review",
        run: reason => rpc("admin_remove_review", { review: r.id, reason }) })}
        style={{ ...s.btnS(false), ...tap, marginTop: 8, color: RED }}>Remove review</button>
    </div>)}
    <ListFooter list={list} />
  </>;
}

function Deletions({ openAccount, version }) {
  const list = useList(async () => rpc("admin_list_deletions"), [version]);
  return <>
    <div style={{ fontSize: 13, color: "#57534e", lineHeight: 1.5, margin: "8px 0" }}>Accounts are deleted 30 days after the request, unless the person cancels. Open one to delete it.</div>
    {list.rows.map(d => <Row key={d.user_id} onClick={() => openAccount(d.user_id)} label={`${d.name || "No name"}, deletion requested, ${d.due ? "due" : "waiting"}, open details`}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 600, fontSize: 14, overflowWrap: "anywhere" }}>{d.name || "No name"}</div>
          <div style={{ fontSize: 12, color: t.mut }}>Requested {fmtDate(d.requested_at)} · {d.open_orders} open order{d.open_orders === 1 ? "" : "s"} · {d.is_seller ? "Seller" : "Buyer"}</div></div>
        {d.due ? <Badge kind="bad">Due</Badge> : <Badge kind="warn">Waiting</Badge>}
      </div>
    </Row>)}
    <ListFooter list={list} />
  </>;
}

function Log({ target, clearTarget, version }) {
  const { s } = useContext(AppCtx);
  const [rows, setRows] = useState([]);
  const [state, setState] = useState("loading");
  const [more, setMore] = useState(false);
  const load = useCallback(async before => {
    setState("loading");
    try {
      const data = (await rpc("admin_audit_list", { target: target || null, before: before || null })) || [];
      setMore(data.length > 50);
      setRows(prev => (before ? [...prev, ...data.slice(0, 50)] : data.slice(0, 50)));
      setState("ok");
    } catch { setState("error"); }
  }, [target]);
  useEffect(() => { let live = true; Promise.resolve().then(() => { if (live) load(null); }); return () => { live = false; }; }, [load, version]);
  return <>
    {target && <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "8px 0" }}>
      <div style={{ fontSize: 13, flex: 1 }}>Showing one {target.type}: #{shortId(target.id)}</div>
      <button type="button" onClick={clearTarget} style={{ ...s.btnS(false), ...tap }}>Show all</button></div>}
    {rows.map(r => <div key={r.id} style={{ ...s.card, padding: 12, marginBottom: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}><div style={{ fontWeight: 600, fontSize: 14, flex: 1 }}>{r.action.replace(/_/g, " ")}</div><div style={{ fontSize: 12, color: t.mut }}>{fmtTime(r.at)}</div></div>
      <div style={{ fontSize: 12, color: t.mut }}>{r.admin_name || "Admin"} · {r.target_type} #{shortId(r.target_id)}</div>
      {r.reason && <div style={{ fontSize: 13, marginTop: 4, overflowWrap: "anywhere" }}>{r.reason}</div>}
    </div>)}
    {state === "error" && <div role="alert" style={{ color: RED, fontSize: 13 }}>Couldn't load the log.</div>}
    {state === "loading" && <Empty>Loading…</Empty>}
    {state === "ok" && !rows.length && <Empty>No actions yet.</Empty>}
    {state === "ok" && more && <button type="button" onClick={() => load(rows[rows.length - 1].id)} style={{ ...s.btn(false), ...tap }}>Load more</button>}
  </>;
}

// ─── Detail sheets ───────────────────────────────────────────────────────────
function AccountSheet({ id, onClose, ask, openOrder, showLog, version }) {
  const { s } = useContext(AppCtx);
  const [d, setD] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    rpc("admin_get_account", { target: id }).then(x => { if (live) setD(x); }).catch(e => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [id, version]);
  const p = d?.profile;
  const name = p?.name || [p?.first_name, p?.last_name].filter(Boolean).join(" ") || "this account";
  const actions = p && !p.is_admin ? [
    p.suspended_at
      ? { kind: "unsuspend", title: `Unsuspend ${name}?`, consequence: "They can sign in and order again. Their shop shows again unless it's hidden for another reason.", button: "Unsuspend",
          run: reason => invoke("admin-account", { action: "unsuspend", user_id: id, reason }), undo: null }
      : { kind: "suspend", title: `Suspend ${name}?`, consequence: "They're signed out within an hour and can't sign in. Their shop is hidden and no one can order from them. Open orders carry on.", button: "Suspend account",
          run: reason => invoke("admin-account", { action: "suspend", user_id: id, reason }),
          undo: reason => invoke("admin-account", { action: "unsuspend", user_id: id, reason: `Undo: ${reason}` }) },
    p.is_seller && (p.admin_hidden_at
      ? { kind: "unhide_shop", title: `Show ${name}'s shop again?`, consequence: "Buyers can find and order from the shop again (unless it's paused or hidden for another reason).", button: "Show shop",
          run: reason => rpc("admin_set_shop_hidden", { target: id, hidden: false, reason }) }
      : { kind: "hide_shop", title: `Hide ${name}'s shop?`, consequence: "Buyers can't find or order from it. The seller can still sign in and finish open orders.", button: "Hide shop",
          run: reason => rpc("admin_set_shop_hidden", { target: id, hidden: true, reason }),
          undo: reason => rpc("admin_set_shop_hidden", { target: id, hidden: false, reason: `Undo: ${reason}` }) }),
    p.is_seller && (p.verified
      ? { kind: "unverify", noNote: true, title: `Remove ${name}'s Verified badge?`, consequence: "Buyers stop seeing the Verified badge. The verification details are removed; the log keeps them.", button: "Unverify",
          run: reason => rpc("admin_unverify", { target: id, reason }) }
      : { kind: "verify", form: "verify", title: `Verify ${name}?`, consequence: "Buyers see the Verified badge. Council, proof and notes are for admins only.", button: "Verify",
          run: f => rpc("admin_verify", { target: id, council: f.council, proof: f.proof, seen_on: f.seen_on, notes: f.notes }) }),
    p.is_seller && p.completed_orders > 0 && { kind: "reset_order_count", title: `Reset ${name}'s order count?`,
      consequence: `Their count goes from ${p.completed_orders} to 0 and only orders completed from now on count. Their tier badge goes with it. Use this for fraud.`, button: "Reset order count",
      run: reason => rpc("admin_reset_order_count", { target: id, reason }) },
    d.deletion_requested_at && { kind: "delete_account", title: `Delete ${name}'s account?`, typeName: name,
      consequence: "This can't be undone. Their open orders are cancelled and the other person is emailed; past orders stay with the other person as \"Deleted user\".", button: "Delete account",
      run: reason => invoke("delete-account", { user_id: id, confirm: true, reason }), closes: true },
  ].filter(Boolean) : [];
  return <Sheet title={p ? name : "Account"} onClose={onClose}>
    {err && <div role="alert" style={{ color: RED, fontSize: 13 }}>{err}</div>}
    {!d && !err && <Empty>Loading…</Empty>}
    {p && <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
        <Badge kind="plain">{p.is_seller ? "Seller" : "Buyer"}</Badge>
        {p.is_admin && <Badge kind="info">Admin</Badge>}
        {p.suspended_at && <Badge kind="bad">Suspended {fmtDate(p.suspended_at)}</Badge>}
        {p.admin_hidden_at && <Badge kind="bad">Shop hidden by admin</Badge>}
        {p.orders_paused && <Badge kind="warn">Orders paused</Badge>}
        {d.needs_look && <Badge kind="warn">Needs a look</Badge>}
        {d.deletion_requested_at && <Badge kind="warn">Deletion requested {fmtDate(d.deletion_requested_at)}</Badge>}
      </div>
      <div style={{ ...s.card, padding: 12 }}>
        <Line k="Handle" v={label(p.handle)} />
        <Line k="Email" v={p.email ? <a href={`mailto:${p.email}`} style={{ color: t.acc }}>{p.email}</a> : "—"} />
        <Line k="Phone" v={p.phone ? <a href={`tel:${p.phone.replace(/[^\d+]/g, "")}`} style={{ color: t.acc }}>{p.phone}</a> : "—"} />
        <Line k="Address" v={[p.address, p.suburb, p.state, p.postcode].filter(Boolean).join(", ") || "—"} />
        {p.suburb && <SuburbCheck suburb={p.suburb} state={p.state} />}
        <Line k="Joined" v={fmtDate(p.created_at)} />
        <Line k="Council rules" v={p.council_declared_at ? `Declared ${fmtDate(p.council_declared_at)}` : "Not declared"} />
        {p.is_seller && <Line k="Verified" v={p.verified ? (d.verification ? `Verified ${fmtDate(d.verification.seen_on)} · ${d.verification.council}` : "Verified (no details on file)") : "Not verified"} />}
        {p.verified && d.verification && <Line k="Proof seen" v={d.verification.proof} />}
        {p.verified && d.verification?.notes && <Line k="Notes" v={d.verification.notes} />}
        {p.is_seller && <Line k="Completed orders" v={`${p.completed_orders ?? 0}${p.completed_buyers != null ? ` · from ${p.completed_buyers} ${p.completed_buyers === 1 ? "buyer" : "buyers"}` : ""}${p.count_reset_at ? ` (reset ${fmtDate(p.count_reset_at)})` : ""}`} />}
      </div>
      {actions.length > 0 && <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
        {actions.map(a => <button key={a.kind} type="button" onClick={() => ask(a)}
          style={{ ...s.btnS(false), ...tap, color: ["suspend", "hide_shop", "delete_account", "unverify", "reset_order_count"].includes(a.kind) ? RED : t.acc }}>{a.button}</button>)}
      </div>}
      {p.is_admin && <div style={{ fontSize: 12, color: t.mut, marginTop: 8 }}>Admin accounts can't be changed from here.</div>}
      <LastAction a={d.last_action_by_you} />
      <button type="button" onClick={() => showLog({ type: "account", id })} style={{ ...s.btnS(false), ...tap, marginTop: 8 }}>See log for this account</button>
      {d.record && <SellerRecord r={d.record} />}
      {p.is_seller && <><H>Items ({d.items.length})</H>
        {d.items.map(it => <div key={it.id} style={{ ...s.card, padding: 12, marginBottom: 8, display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 600, overflowWrap: "anywhere" }}>{it.name}</div><div style={{ fontSize: 12, color: t.mut }}>{it.category} · {money(it.price)}{it.admin_hidden_at ? " · Hidden by admin" : ""}</div></div>
          {!p.is_admin && <button type="button" style={{ ...s.btnS(false), ...tap, color: it.admin_hidden_at ? t.acc : RED }} onClick={() => ask(it.admin_hidden_at
            ? { kind: "unhide_item", title: `Show "${it.name}" again?`, consequence: "Buyers can see and order this item again.", button: "Show item", run: reason => rpc("admin_set_item_hidden", { item: it.id, hidden: false, reason }) }
            : { kind: "hide_item", title: `Hide "${it.name}"?`, consequence: "Buyers can't see or order it, and the seller can't bring it back.", button: "Hide item",
                run: reason => rpc("admin_set_item_hidden", { item: it.id, hidden: true, reason }),
                undo: reason => rpc("admin_set_item_hidden", { item: it.id, hidden: false, reason: `Undo: ${reason}` }) })}>{it.admin_hidden_at ? "Show" : "Hide"}</button>}
        </div>)}
        {!d.items.length && <Empty>No items.</Empty>}</>}
      <H>Orders (latest 20)</H>
      {d.orders.map(o => <Row key={o.id} onClick={() => openOrder(o.id)} label={`Order ${shortId(o.id)}, ${o.status}, open details`}>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}><div style={{ flex: 1, fontSize: 13 }}>#{shortId(o.id)} · as {o.role} · {fmtDate(o.created_at)} · {money(o.total)}</div><Badge kind={STATUS_KIND[o.status]}>{o.status}</Badge></div>
      </Row>)}
      {!d.orders.length && <Empty>No orders.</Empty>}
      <H>Reviews</H>
      {d.reviews.map(r => <div key={r.id} style={{ ...s.card, padding: 12, marginBottom: 8, fontSize: 13 }}>
        <div><b>{r.rating} of 5</b> · {r.role} · {fmtDate(r.created_at)}</div><div style={{ overflowWrap: "anywhere" }}>{r.comment || "No comment"}</div></div>)}
      {!d.reviews.length && <Empty>No reviews.</Empty>}
    </>}
  </Sheet>;
}

// Counted on the server from orders and issues. Admin only.
function SellerRecord({ r }) {
  const { s } = useContext(AppCtx);
  const cell = { padding: "8px 4px", textAlign: "right", fontSize: 14, fontWeight: 600, verticalAlign: "top" };
  const rows = [
    ["Orders received", x => x.orders],
    ["Completed", x => x.completed],
    ["Reported problems", x => x.problem_pct != null && x.problems > 0 ? `${x.problems} (${Number(x.problem_pct)}%)` : x.problems],
    ["Cancelled by the baker", x => x.cancelled_by_baker],
    ["Never marked completed", x => x.never_completed],
    ["Problems not answered in 24 h", x => x.unanswered ?? 0],
    ["Average reply to a problem", x => x.avg_reply_hours != null ? `${Number(x.avg_reply_hours)} h` : "—"],
  ];
  return <><H>Seller record</H>
    <div style={{ ...s.card, padding: 12 }}><table style={{ width: "100%", borderCollapse: "collapse" }}>
      <thead><tr><td /><th scope="col" style={{ ...cell, fontSize: 12, color: t.mut }}>90 days</th><th scope="col" style={{ ...cell, fontSize: 12, color: t.mut }}>All time</th></tr></thead>
      <tbody>{rows.map(([k, v]) => <tr key={k} style={{ borderTop: `1px solid ${t.bdr}` }}><th scope="row" style={{ padding: "8px 4px", textAlign: "left", fontSize: 13, fontWeight: 400 }}>{k}</th><td style={cell}>{v(r.d90)}</td><td style={cell}>{v(r.all)}</td></tr>)}</tbody>
    </table></div></>;
}

function OrderSheet({ id, onClose, ask, openAccount, showLog, version }) {
  const { s } = useContext(AppCtx);
  const [d, setD] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    rpc("admin_get_order", { order_id: id }).then(x => { if (live) setD(x); }).catch(e => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [id, version]);
  const o = d?.order;
  const open = o && ["pending", "confirmed", "ready", "disputed"].includes(o.status);
  const person = (role, x) => <div style={{ ...s.card, padding: 12, marginBottom: 8 }}>
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}><div style={{ fontWeight: 600, fontSize: 14, flex: 1, overflowWrap: "anywhere" }}>{role}: {x?.name || "Deleted user"}</div>
      {x && <button type="button" onClick={() => openAccount(x.id)} style={{ ...s.btnS(false), ...tap }}>Open</button>}</div>
    {x && <div style={{ fontSize: 13, color: t.mut, overflowWrap: "anywhere" }}>
      {x.email ? <a href={`mailto:${x.email}`} style={{ color: t.acc }}>{x.email}</a> : "—"} · {x.phone ? <a href={`tel:${x.phone.replace(/[^\d+]/g, "")}`} style={{ color: t.acc }}>{x.phone}</a> : "—"}</div>}
  </div>;
  return <Sheet title={`Order #${shortId(id)}`} onClose={onClose}>
    {err && <div role="alert" style={{ color: RED, fontSize: 13 }}>{err}</div>}
    {!d && !err && <Empty>Loading…</Empty>}
    {o && <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}><Badge kind={STATUS_KIND[o.status]}>{o.status}</Badge>{o.stuck && <Badge kind="bad">Stuck</Badge>}</div>
      <div style={{ ...s.card, padding: 12, marginBottom: 8 }}>
        <Line k="Placed" v={fmtTime(o.created_at)} />
        <Line k="Method" v={o.method} />
        <Line k="Total" v={money(o.total)} />
        {o.method === "delivery" && <Line k="Delivery fee" v={Number(o.delivery_fee) > 0 ? money(o.delivery_fee) : "Free"} />}
        {o.method === "delivery" && o.delivery_suburb && <Line k="Delivers to" v={`${o.delivery_suburb}${o.delivery_km != null ? ` · ${Number(o.delivery_km)} km` : ""}`} />}
        <Line k="Address" v={label(d.contact?.address || o.delivery_address)} />
        {d.contact?.instructions && <Line k="Instructions" v={d.contact.instructions} />}
        {d.contact?.buyer_phone && <Line k="Buyer phone (at order)" v={d.contact.buyer_phone} />}
        <Line k="When" v={fulfilLine(o) || "Not set (placed before order timing)"} />
        <Line k="Notes" v={label(o.notes)} />
      </div>
      {person("Seller", d.seller)}{person("Buyer", d.buyer)}
      <H>Items</H>
      <div style={{ ...s.card, padding: 12 }}>{d.items.map((i, n) => <Line key={n} k={`${i.qty}×`} v={`${i.name} · ${money(i.unit_price)}`} />)}</div>
      {d.dispute && <><H>Issue</H>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}><Waiting d={d.dispute} /></div>
        <div style={{ ...s.card, padding: 12 }}>
        <Line k="Reason" v={reasonText(d.dispute.reason)} /><Line k="Details" v={label(d.dispute.description)} /><IssuePhotos paths={d.dispute.photos} /><Line k="Status" v={`${d.dispute.status}${d.dispute.resolution ? ` (${d.dispute.resolution})` : ""}`} /><Line k="Raised" v={fmtTime(d.dispute.created_at)} /></div>
        {d.dispute.messages && <><H>Messages since the report</H><div style={{ ...s.card, padding: 12 }}>
          {d.dispute.messages.map((m, n) => <div key={n} style={{ padding: "6px 0", borderTop: n ? `1px solid ${t.bdr}` : "none" }}>
            <div style={{ fontSize: 12, color: t.mut }}><b style={{ color: t.txt }}>{m.from}</b> · {fmtTime(m.at)}</div><div style={{ fontSize: 14, overflowWrap: "anywhere" }}>{m.body}</div></div>)}
          {!d.dispute.messages.length && <div style={{ fontSize: 13, color: t.mut }}>No messages yet.</div>}</div></>}</>}
      <H>Timeline</H>
      <div style={{ ...s.card, padding: 12 }}>
        <Line k={fmtTime(o.created_at)} v="Order placed" />
        {d.emails.map((e, n) => <Line key={n} k={fmtTime(e.created_at)} v={`Email to ${e.to}: ${e.type.replace(/_/g, " ")} (${e.status})`} />)}
      </div>
      {open && <button type="button" onClick={() => ask({ kind: "cancel_order", title: `Cancel order #${shortId(id)}?`,
        consequence: "The order is cancelled and any open issue on it is closed. The buyer and seller each get an \"Order cancelled\" email and your message in their order chat.", button: "Cancel order", message: true,
        run: async (reason, message) => {
          const res = await rpc("admin_cancel_order", { order_id: id, reason, message });
          if (res?.changed === false) return res;
          try { await invoke("send-notification", { type: "admin_order_cancelled", order_id: id }); }
          catch { return { ...res, emailFailed: true }; }
          return res;
        } })}
        style={{ ...s.btnS(false), ...tap, marginTop: 12, color: RED }}>Cancel order</button>}
      <LastAction a={d.last_action_by_you} />
      <button type="button" onClick={() => showLog({ type: "order", id })} style={{ ...s.btnS(false), ...tap, marginTop: 8 }}>See log for this order</button>
    </>}
  </Sheet>;
}

// ─── Screen ──────────────────────────────────────────────────────────────────
export default function Admin() {
  const { s, setTab, setView, showToast } = useContext(AppCtx);
  const [ready, setReady] = useState(false);
  const [tab, setAdminTab] = useState("overview");
  const [filter, setFilter] = useState({});
  const [overview, setOverview] = useState(null);
  const [sys, setSys] = useState(null);
  const [account, setAccount] = useState(null);
  const [order, setOrder] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [logTarget, setLogTarget] = useState(null);
  const [version, setVersion] = useState(0);
  const [undo, setUndo] = useState(null);

  const leave = useCallback(() => {
    if (window.location.hash === "#admin") window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setView(null); setTab("browse");
  }, [setView, setTab]);
  const onReady = useCallback(() => setReady(true), []);

  useEffect(() => {
    if (!ready) return;
    let live = true;
    rpc("admin_overview").then(x => { if (live) setOverview(x); }).catch(() => {});
    rpc("admin_system").then(x => { if (live) setSys(x); }).catch(() => {});
    return () => { live = false; };
  }, [ready, version]);

  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 8000);
    return () => clearTimeout(timer);
  }, [undo]);

  if (!ready) return <Gate onReady={onReady} onDenied={leave} />;

  const go = (k, f = {}) => { setAdminTab(k); setFilter(f); };
  const onTile = k => k === "deletions" ? go("deletions") : k === "disputes" ? go("moderation") : k === "stuck" ? go("orders", { status: "stuck" }) : go("accounts", { kind: k });
  const badge = { deletions: overview?.deletions_pending, moderation: overview?.disputes_open };

  function done(c, reason, res) {
    setConfirm(null);
    setVersion(v => v + 1);
    if (c.closes) { setAccount(null); }
    if (res && res.changed === false) { showToast("Nothing to change: it was already done"); return; }
    if (res?.emailFailed) { showToast("Order cancelled. Your message is in their chat, but the email didn't send."); return; }
    if (c.kind === "cancel_order") { showToast("Order cancelled. Buyer and seller notified."); return; }
    if (c.undo) setUndo({ text: `${c.button}: done`, run: () => c.undo(reason) });
    else showToast(`${c.button}: done`);
  }
  async function runUndo() {
    const u = undo; setUndo(null);
    try { await u.run(); setVersion(v => v + 1); showToast("Undone"); } catch { showToast("Couldn't undo. Open it and change it back."); }
  }

  return <div style={{ paddingBottom: 24 }}>
    <div style={{ ...s.hdr, paddingBottom: 4 }}><h1 style={{ ...s.hdrT, margin: 0 }}>Admin</h1>
      <button type="button" onClick={leave} style={{ ...s.btnS(false), ...tap }}>Exit</button></div>
    <nav aria-label="Admin sections" className="hb-noscroll" style={{ position: "sticky", top: 0, zIndex: 50, background: t.bg, display: "flex", gap: 6, overflowX: "auto", padding: `8px ${s.px}px`, borderBottom: `1px solid ${t.bdr}` }}>
      {TABS.map(([k, l]) => <button key={k} type="button" aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}
        style={{ ...s.btnS(tab === k), ...tap, whiteSpace: "nowrap", flexShrink: 0 }}>{l}{Number(badge[k]) > 0 && <span aria-label={`, ${badge[k]} waiting`} style={{ marginLeft: 6, background: tab === k ? "#fff" : RED, color: tab === k ? RED : "#fff", borderRadius: 10, padding: "1px 7px", fontSize: 11 }}>{badge[k]}</span>}</button>)}
    </nav>
    <div style={{ ...s.sec, paddingTop: 8 }}>
      {tab === "overview" && <Overview data={overview} sys={sys} onTile={onTile} />}
      {tab === "accounts" && <Accounts key={filter.kind || "all"} initialKind={filter.kind} openAccount={setAccount} version={version} />}
      {tab === "orders" && <Orders key={filter.status || "open"} initialStatus={filter.status} openOrder={setOrder} version={version} />}
      {tab === "moderation" && <Moderation openOrder={setOrder} ask={setConfirm} version={version} />}
      {tab === "deletions" && <Deletions openAccount={setAccount} version={version} />}
      {tab === "log" && <Log target={logTarget} clearTarget={() => setLogTarget(null)} version={version} />}
    </div>
    {account && <AccountSheet id={account} onClose={() => setAccount(null)} ask={setConfirm} openOrder={id => { setAccount(null); setOrder(id); }}
      showLog={tg => { setAccount(null); setLogTarget(tg); go("log"); }} version={version} />}
    {order && <OrderSheet id={order} onClose={() => setOrder(null)} ask={setConfirm} openAccount={id => { setOrder(null); setAccount(id); }}
      showLog={tg => { setOrder(null); setLogTarget(tg); go("log"); }} version={version} />}
    {confirm && (confirm.form === "verify"
      ? <VerifyForm c={confirm} onClose={() => setConfirm(null)} onDone={done} />
      : <Confirm c={confirm} onClose={() => setConfirm(null)} onDone={done} />)}
    {undo && <div role="status" style={{ position: "fixed", left: 16, right: 16, top: "calc(12px + env(safe-area-inset-top, 0px))", zIndex: 260, background: "#1c1917", color: "#fff", borderRadius: 12, padding: "8px 8px 8px 14px", display: "flex", alignItems: "center", gap: 8, maxWidth: 560, margin: "0 auto" }}>
      <div style={{ flex: 1, fontSize: 14 }}>{undo.text}</div>
      <button type="button" onClick={runUndo} style={{ ...tap, background: "none", border: "1.5px solid #fff", color: "#fff", borderRadius: 8, padding: "0 14px", fontWeight: 600, cursor: "pointer" }}>Undo</button>
    </div>}
  </div>;
}
