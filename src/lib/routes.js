// Web addresses for the main screens, so the phone's Back button, refresh and shared shop links work.
// Cloudflare Pages serves index.html for any path that isn't a file.
const TABS = { "/order": "cart", "/sell": "sell", "/account": "account" };

export function pathFor(tab, view) {
  if (view?.type === "admin") return "/#admin";
  if (view?.type === "seller") return `/shop/${encodeURIComponent(view.id)}`;
  return Object.keys(TABS).find(p => TABS[p] === tab) || "/";
}

// Address -> { tab, view }. Anything unknown opens Browse.
export function screenFor({ pathname, hash }) {
  if (hash === "#admin") return { tab: "browse", view: { type: "admin" } };
  const shop = pathname.match(/^\/shop\/([^/]+)\/?$/);
  if (shop) { try { return { tab: "browse", view: { type: "seller", id: decodeURIComponent(shop[1]) } }; } catch { /* bad link */ } }
  return { tab: TABS[pathname.replace(/\/$/, "")] || "browse", view: null };
}
