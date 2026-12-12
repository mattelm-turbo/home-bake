import { useEffect, useId, useState } from "react";
import { badgeSrc, kitchenTier } from "../lib/badges.js";
import { t } from "../theme.js";

const VERIFIED = { key: "verified", label: "Verified", bg: "#dbeafe", fg: "#1e3a8a",
  about: "HomeBaked has seen this kitchen's council registration." };
const tierAbout = tier => `This kitchen has completed ${tier.min.toLocaleString("en-AU")}+ orders on HomeBaked.`;

// A kitchen's tier and Verified badges. Tapping a badge shows what it means underneath;
// tapping it again, tapping another badge or pressing Esc hides it. On a Browse card the
// tap doesn't open the shop. Each badge is a 44px-tall target without making the row taller.
export function BadgeRow({ kitchen, s, size = 16, fontSize = 11 }) {
  const id = useId();
  const [open, setOpen] = useState(null);
  useEffect(() => {
    if (!open) return;
    const onKey = e => { if (e.key === "Escape") setOpen(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const tier = kitchenTier(kitchen);
  const badges = [
    ...(tier ? [{ key: tier.key, label: tier.label, bg: tier.bg, fg: tier.fg, about: tierAbout(tier) }] : []),
    ...(kitchen?.verified ? [VERIFIED] : []),
  ];
  if (!badges.length) return null;
  const shown = badges.find(b => b.key === open);
  return <>
    {badges.map(b => <button key={b.key} type="button" aria-expanded={open === b.key} aria-controls={`${id}-about`}
      onClick={e => { e.stopPropagation(); setOpen(o => (o === b.key ? null : b.key)); }}
      style={{ background: "none", border: "none", padding: "10px 0", margin: "-10px 0", minHeight: 44, cursor: "pointer", font: "inherit" }}>
      <span style={{ ...s.badge(b.bg, b.fg), fontSize, boxShadow: open === b.key ? `0 0 0 2px ${b.fg}` : "none" }}>
        <img src={badgeSrc(b.key)} alt="" width={size} height={size} />{b.label}
      </span>
    </button>)}
    <div id={`${id}-about`} role="status" onClick={e => e.stopPropagation()}
      style={{ flexBasis: "100%", fontSize: 12, lineHeight: 1.5, color: "#44403c", ...(shown ? { background: t.bg, borderRadius: t.rs, padding: "8px 10px", marginTop: 2 } : {}) }}>
      {shown ? <><b>{shown.label}:</b> {shown.about}</> : null}
    </div>
  </>;
}
