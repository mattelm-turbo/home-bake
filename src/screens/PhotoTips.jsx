import { useEffect, useRef, useState } from "react";
import { ic, t } from "../theme.js";
import { I } from "../ui.jsx";

// Luxe Block 3: short photo tips, opened from a text button next to each uploader.
const PHOTO_TIPS = [
  "Use daylight near a window, no flash.",
  "Plain background, close up.",
  "Landscape for your cover, square for items.",
  "Your own bakes only: no stock or internet photos.",
];

export const PhotoTips = () => {
  const [open, setOpen] = useState(false);
  const btn = useRef(null), close = useRef(null);
  useEffect(() => {
    if (!open) return;
    close.current?.focus();
    const onKey = e => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const shut = () => { setOpen(false); btn.current?.focus(); };
  return <>
    <button ref={btn} type="button" onClick={() => setOpen(true)} style={{ background: "none", border: "none", padding: "0 6px", minHeight: 44, color: t.pri, fontSize: 13, fontWeight: 600, cursor: "pointer", textDecoration: "underline" }}>Photo tips</button>
    {open && <div onClick={shut} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 300, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div role="dialog" aria-modal="true" aria-labelledby="photo-tips-title" onClick={e => e.stopPropagation()} style={{ position: "relative", width: "100%", maxWidth: 440, background: t.card, borderRadius: "18px 18px 0 0", padding: "20px 20px 28px", boxSizing: "border-box" }}>
        <button ref={close} type="button" aria-label="Close" onClick={shut} style={{ position: "absolute", top: 8, right: 8, width: 44, height: 44, border: "none", background: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}><I d={ic.x} s={20} c={t.txt} /></button>
        <h2 id="photo-tips-title" style={{ fontSize: 17, fontWeight: 700, margin: "4px 0 12px" }}>Photo tips</h2>
        <ul style={{ margin: 0, paddingLeft: 20, fontSize: 14, lineHeight: 1.7, color: t.txt }}>{PHOTO_TIPS.map(x => <li key={x}>{x}</li>)}</ul>
      </div>
    </div>}
  </>;
};
