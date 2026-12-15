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
