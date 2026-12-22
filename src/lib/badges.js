import { t } from "../theme.js";
// Baker tiers and the Verified badge (backlog spec: Bronze 1 / Silver 10 / Gold 100 /
// Diamond 1000 completed orders; Verified = council registration seen, set by an admin).
// Both come from the database: profiles.completed_orders and profiles.verified.
// Badge art: owner-approved, public/badges/. Icons are decorative (alt=""); the pill text
// carries the meaning.

export const TIERS = [
  { key: "diamond", min: 1000, label: "Diamond baker", border: "#7c6cf0", bg: "#ede9fe", fg: "#4c1d95" },
  { key: "gold", min: 100, label: "Gold baker", border: "#d4a017", bg: "#fef3c7", fg: "#78350f" },
  { key: "silver", min: 10, label: "Silver baker", border: "#9ca3af", bg: "#f3f4f6", fg: "#374151" },
  { key: "bronze", min: 1, label: "Bronze baker", border: "#c2763a", bg: "#ffedd5", fg: "#7c2d12" },
];

export const tierFor = completed => TIERS.find(t => (completed || 0) >= t.min) || null;
export const badgeSrc = key => `/badges/badge-${key}.png`;
export const kitchenTier = kitchen => tierFor(kitchen?.completed_orders);

// Card border for a kitchen's tier (owner decision B): Bronze has none,
// Silver a slate metallic gradient, Gold a light-to-deep gold gradient, Diamond a blue-violet
// gradient with a soft glow (the only tier with one).
const metallic = stops => ({ border: "2px solid transparent",
  background: `linear-gradient(${t.card},${t.card}) padding-box, linear-gradient(135deg,${stops}) border-box` });
export const tierCardStyle = tier => {
  if (!tier || tier.key === "bronze") return {};
  if (tier.key === "silver") return metallic("#cbd5e1,#64748b 50%,#cbd5e1");
  if (tier.key === "gold") return metallic("#fde68a,#b8860b 50%,#fde68a");
  // Diamond is the top tier: deeper blue-violet and a soft glow (Product P2).
  if (tier.key === "diamond") return { ...metallic("#bae6fd,#3b82f6 35%,#8b5cf6 65%,#bae6fd"), boxShadow: "0 0 0 3px #ede9fe" };
  return { border: `2px solid ${tier.border}` };
};

// Luxe block 2 (owner, 18 Dec): soft line-icon badge art (24 viewBox, stroke 1.75, no fill).
const MEDAL = "M8.2 2.5h7.6L13 9.2M12 9.2 9.6 2.5M12 22a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM12 12.6l1 2 2.2.3-1.6 1.5.4 2.2-2-1-2 1 .4-2.2-1.6-1.5 2.2-.3z";
const GEM = "M6 3h12l4 6-10 12L2 9zM2 9h20M12 21 8.5 9 12 3l3.5 6z";
const CHECK = "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM8 12.5l2.7 2.7L16.5 9.5";
export const BADGE_ICON = {
  bronze: { d: MEDAL, c: "#b45309" }, silver: { d: MEDAL, c: "#64748b" }, gold: { d: MEDAL, c: "#b8860b" },
  diamond: { d: GEM, c: "#6366f1" }, verified: { d: CHECK, c: "#2563eb" },
};

// Browse card ring (block 2): Bronze none; Silver a 1.5px inset outline; Gold and Diamond a thinner metallic gradient.
const thinMetal = stops => ({ border: "1.5px solid transparent",
  background: `linear-gradient(${t.card},${t.card}) padding-box, linear-gradient(135deg,${stops}) border-box` });
export const tierRing = tier => {
  if (!tier || tier.key === "bronze") return {};
  if (tier.key === "silver") return { outline: "1.5px solid #94a3b8", outlineOffset: "-1.5px" };
  if (tier.key === "gold") return thinMetal("#fde68a,#b8860b 50%,#fde68a");
  return thinMetal("#bae6fd,#3b82f6 35%,#8b5cf6 65%,#bae6fd");
};
