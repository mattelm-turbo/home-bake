import { BADGE_ICON } from "../lib/badges.js";
import { I } from "../ui.jsx";
import { useKitchenBadges } from "../lib/useKitchenBadges.js";
import { t } from "../theme.js";

// The meaning of the open badge, shown under the badges.
export function BadgeAbout({ b }) {
  return <div id={`${b.id}-about`} role="status" onClick={e => e.stopPropagation()}
    style={{ flexBasis: "100%", fontSize: 12, lineHeight: 1.5, color: "#44403c", fontWeight: 400,
      ...(b.shown ? { background: t.bg, borderRadius: t.rs, padding: "8px 10px", marginTop: 6 } : {}) }}>
    {b.shown ? <><b>{b.shown.label}:</b> {b.shown.about}</> : null}
  </div>;
}

// Browse cards (Product): icons only, inline after the name. Each is a 44px-tall button whose
// negative margins keep the line height, named by aria-label.
export function BadgeIcons({ b, size = 17 }) {
  return b.badges.map(x => <button key={x.key} type="button" aria-label={`${x.label}: what does this mean?`} aria-expanded={b.open === x.key}
    aria-controls={`${b.id}-about`} onClick={e => b.toggle(e, x.key)}
    style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 30, height: 44, margin: "-10px 0",
      padding: 0, background: "none", border: "none", cursor: "pointer", verticalAlign: "middle" }}>
    <span aria-hidden="true" style={{ display: "inline-flex", borderRadius: "50%", boxShadow: b.open === x.key ? `0 0 0 2px ${BADGE_ICON[x.key].c}` : "none" }}>
      <I d={BADGE_ICON[x.key].d} s={size} c={BADGE_ICON[x.key].c} /></span>
  </button>);
}

// Shop page: full text pills, with the meaning underneath.
export function BadgeRow({ kitchen, s, size = 16, fontSize = 11 }) {
  const b = useKitchenBadges(kitchen);
  if (!b.badges.length) return null;
  return <>
    {b.badges.map(x => <button key={x.key} type="button" aria-expanded={b.open === x.key} aria-controls={`${b.id}-about`}
      onClick={e => b.toggle(e, x.key)}
      style={{ background: "none", border: "none", padding: "10px 0", margin: "-10px 0", minHeight: 44, cursor: "pointer", font: "inherit" }}>
      <span style={{ ...s.badge(x.bg, x.fg), fontSize, boxShadow: b.open === x.key ? `0 0 0 2px ${x.fg}` : "none" }}>
        <span aria-hidden="true" style={{ display: "inline-flex" }}><I d={BADGE_ICON[x.key].d} s={size} c={BADGE_ICON[x.key].c} /></span>{x.label}
      </span>
    </button>)}
    <BadgeAbout b={b} />
  </>;
}
