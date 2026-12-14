import { useEffect, useId, useState } from "react";
import { kitchenTier } from "./badges.js";

const VERIFIED = { key: "verified", label: "Verified", bg: "#dbeafe", fg: "#1e3a8a",
  about: "HomeBaked has seen this baker's council registration or notification. We don't inspect kitchens." };
const tierAbout = tier => `This kitchen has completed ${tier.min.toLocaleString("en-AU")}+ orders on HomeBaked.`;

// Shared state for a kitchen's badges: which one's meaning is showing. Esc hides it.
export function useKitchenBadges(kitchen) {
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
  // Tapping a badge never opens the shop (Browse cards are clickable).
  const toggle = (e, key) => { e.stopPropagation(); setOpen(o => (o === key ? null : key)); };
  return { id, badges, open, toggle, shown: badges.find(b => b.key === open) };
}

