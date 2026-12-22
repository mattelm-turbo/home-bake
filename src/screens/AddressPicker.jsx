// Street address search (Google Places, Australia). An accessible combobox like SuburbPicker:
// starts at 3 characters, waits 250 ms after typing, shows up to 5 addresses.
import { useEffect, useId, useRef, useState } from "react";
import { t } from "../theme.js";
import { addressDetails, newSessionToken, searchAddresses } from "../lib/places.js";

export function AddressPicker({ label, placeholder = "Start typing your address", initial = "", onPick, onEdit = null, onFail = null, inputStyle = {}, describedBy }) {
  const uid = useId();
  const [text, setText] = useState(initial);
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [status, setStatus] = useState("");
  const token = useRef(newSessionToken());
  const ref = useRef(null);
  const seq = useRef(0);
  useEffect(() => { setText(initial); }, [initial]);
  useEffect(() => {
    const q = text.trim();
    if (!open || q.length < 3) { setResults([]); return undefined; }
    const n = ++seq.current;
    const h = setTimeout(async () => {
      try {
        const r = await searchAddresses(q, token.current);
        if (n !== seq.current) return;
        setResults(r); setActive(-1);
        setStatus(r.length ? `${r.length} address${r.length === 1 ? "" : "es"} found` : "No matching address. Check the spelling.");
      } catch {
        if (n !== seq.current) return;
        setResults([]); setStatus("Couldn't search addresses right now."); onFail?.();
      }
    }, 250);
    return () => clearTimeout(h);
  }, [text, open, onFail]);
  const pick = async r => {
    setOpen(false); setResults([]); setText(`${r.main}${r.rest ? `, ${r.rest}` : ""}`); ref.current?.blur();
    try {
      const p = await addressDetails(r.id, token.current);
      token.current = newSessionToken();
      if (!p.number || !p.street) { setStatus("Pick a full street address, including the number."); return; }
      setStatus(""); onPick?.(p);
    } catch { setStatus("Couldn't get that address right now."); onFail?.(); }
  };
  const onKey = e => {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive(a => Math.min(results.length - 1, a + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(a => Math.max(0, a - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); if (open && results.length) pick(results[Math.max(0, active)]); else ref.current?.blur(); }
    else if (e.key === "Escape") { if (open) e.preventDefault(); setOpen(false); setActive(-1); }
  };
  const showList = open && results.length > 0;
  return <div style={{ position: "relative" }}>
    {label && <label htmlFor={`${uid}-in`} style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>{label}</label>}
    <input id={`${uid}-in`} ref={ref} role="combobox" aria-autocomplete="list" aria-expanded={showList} aria-controls={`${uid}-list`}
      aria-activedescendant={active >= 0 && results[active] ? `${uid}-o${active}` : undefined} aria-describedby={[`${uid}-st`, `${uid}-g`, describedBy].filter(Boolean).join(" ")}
      autoComplete="off" placeholder={placeholder} value={text} style={inputStyle}
      onChange={e => { setText(e.target.value); setOpen(true); onEdit?.(e.target.value); }} onFocus={() => setOpen(true)}
      onKeyDown={onKey} onBlur={() => setTimeout(() => setOpen(false), 150)} />
    <div id={`${uid}-g`} style={{ fontSize: 11, color: t.mut, marginTop: 4 }}>Address search by Google: what you type here is sent to Google.</div>
    <div id={`${uid}-st`} role="status" aria-live="polite" style={showList ? { position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" } : { fontSize: 12, color: t.mut, marginTop: status ? 6 : 0 }}>{status}</div>
    {showList && <div style={{ position: "absolute", top: "100%", left: 0, right: 0, marginTop: 4, background: t.card, borderRadius: t.rs, boxShadow: "0 8px 24px rgba(0,0,0,0.12)", border: `1px solid ${t.bdr}`, zIndex: 20 }}>
      <ul id={`${uid}-list`} role="listbox" aria-label="Addresses" style={{ margin: 0, padding: 0, listStyle: "none" }}>
      {results.map((r, i) => <li key={r.id} id={`${uid}-o${i}`} role="option" aria-selected={i === active}
        onMouseDown={e => { e.preventDefault(); pick(r); }} onMouseEnter={() => setActive(i)}
        style={{ minHeight: 44, display: "flex", flexDirection: "column", justifyContent: "center", padding: "6px 16px", cursor: "pointer", fontSize: 14, color: t.txt, background: i === active ? t.bg : "none", borderBottom: i < results.length - 1 ? `1px solid ${t.bdr}` : "none" }}>
        <span>{r.main}</span>{r.rest && <span style={{ fontSize: 12, color: t.mut }}>{r.rest}</span>}</li>)}
      </ul>
      <div style={{ fontSize: 11, color: t.mut, padding: "4px 16px", textAlign: "right" }}>Powered by Google</div>
    </div>}
  </div>;
}
