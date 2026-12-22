// Suburb search box: an accessible combobox over the built-in suburb list (no network calls
// after the list has loaded). Starts at 2 letters, shows up to 8 "Name, STATE" results.
import { useEffect, useId, useRef, useState } from "react";
import { t } from "../theme.js";
import { loadSuburbs, searchSuburbs, suburbLabel } from "../lib/suburbs.js";

export function SuburbPicker({ label, hideLabel = false, placeholder = "Search suburb...", initial = "", onPick, near = null, state = null,
  inputRef = null, onFocus = null, inputStyle = {}, icon = null, autoFocus = false, onEdit = null, describedBy = undefined }) {
  const uid = useId();
  const [text, setText] = useState(initial);
  const [list, setList] = useState(null);
  const [loadErr, setLoadErr] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const own = useRef(null);
  const ref = inputRef || own;
  useEffect(() => { setText(initial); }, [initial]);
  const ensure = () => { if (!list) loadSuburbs().then(setList, () => setLoadErr(true)); };
  const results = list && open ? searchSuburbs(list, text, { state, near }) : [];
  const typed = text.trim().length >= 2;
  // Blurring the box closes the phone keyboard once a suburb is chosen (owner, 15 Dec).
  const pick = s => { setText(suburbLabel(s)); setOpen(false); setActive(-1); ref.current?.blur(); onPick?.(s); };
  const onKey = e => {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive(a => Math.min(results.length - 1, a + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(a => Math.max(0, a - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); if (open && results.length) pick(results[Math.max(0, active)]); else ref.current?.blur(); }
    else if (e.key === "Escape") { if (open) e.preventDefault(); setOpen(false); setActive(-1); }
  };
  const status = !typed || !open ? "" : loadErr ? "Couldn't load the suburb list. Check your connection and try again."
    : !list ? "Loading suburbs…" : results.length ? `${results.length} suburb${results.length === 1 ? "" : "s"} found` : `No suburb called '${text.trim()}'. Check the spelling, or pick a nearby suburb.`;
  return <div style={{ position: "relative" }}>
    {label && <label htmlFor={`${uid}-in`} style={hideLabel ? { position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" } : { fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>{label}</label>}
    <div style={{ position: "relative" }}>
      <input id={`${uid}-in`} ref={ref} role="combobox" aria-autocomplete="list" aria-expanded={open && results.length > 0} aria-controls={`${uid}-list`}
        aria-activedescendant={active >= 0 && results[active] ? `${uid}-o${active}` : undefined} autoComplete="off" autoFocus={autoFocus}
        placeholder={placeholder} value={text} style={inputStyle}
        onFocus={e => { ensure(); onFocus?.(e); }} onChange={e => { setText(e.target.value); setOpen(true); setActive(-1); ensure(); onEdit?.(e.target.value); }} aria-describedby={describedBy}
        onKeyDown={onKey} onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {icon && <span style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", color: t.mut, pointerEvents: "none" }}>{icon}</span>}
    </div>
    <div role="status" aria-live="polite" style={results.length ? { position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" } : { fontSize: 12, color: loadErr || (list && typed) ? "#b91c1c" : t.mut, marginTop: status ? 6 : 0 }}>{status}</div>
    {open && results.length > 0 && <ul id={`${uid}-list`} role="listbox" aria-label="Suburbs" style={{ position: "absolute", top: "100%", left: 0, right: 0, margin: "4px 0 0", padding: 0, listStyle: "none", background: t.card, borderRadius: t.rs, boxShadow: "0 8px 24px rgba(0,0,0,0.12)", border: `1px solid ${t.bdr}`, zIndex: 20, maxHeight: 360, overflowY: "auto" }}>
      {results.map((s, i) => <li key={s.id} id={`${uid}-o${i}`} role="option" aria-selected={i === active}
        onMouseDown={e => { e.preventDefault(); pick(s); }} onMouseEnter={() => setActive(i)}
        style={{ minHeight: 44, display: "flex", alignItems: "center", padding: "0 16px", cursor: "pointer", fontSize: 14, color: t.txt, background: i === active ? t.bg : "none", borderBottom: i < results.length - 1 ? `1px solid ${t.bdr}` : "none" }}>
        <span>{s.name}<span style={{ color: t.mut }}>, {s.state}</span></span></li>)}
    </ul>}
  </div>;
}
