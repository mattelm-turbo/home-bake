// Built-in Australian suburb list (owner-approved 15 Dec; replaces Google Places).
// Suburb data © Australian Bureau of Statistics, CC BY 4.0 (ASGS Edition 3, SAL 2021).
// public/data/suburbs-au.json is built by scripts/build-suburbs.mjs and loaded the first time
// someone searches, then cached. Searching runs here, with no network calls.
import { getDistance } from "../theme.js";

export const ATTRIBUTION = "Suburb data © Australian Bureau of Statistics, CC BY 4.0";
// Perth, WA: the default when location is denied, unavailable or slow.
export const PERTH = { id: 51230, name: "Perth", state: "WA", lat: -31.949, lng: 115.861 };

export const norm = s => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
export const suburbLabel = s => (s ? `${s.name}, ${s.state}` : "");

// Decodes the column file into [{ id, name, state, lat, lng, key }].
export function decodeSuburbs(d) {
  let id = 0;
  return d.name.map((name, i) => {
    id += d.id[i];
    return { id, name, state: d.states[Number(d.st[i])], lat: d.lat[i] / 1000, lng: d.lng[i] / 1000, key: norm(name) };
  });
}

let cache = null;
export function loadSuburbs(fetcher = globalThis.fetch) {
  cache ??= fetcher("/data/suburbs-au.json")
    .then(r => { if (!r.ok) throw new Error(`suburbs: HTTP ${r.status}`); return r.json(); })
    .then(decodeSuburbs)
    .catch(e => { cache = null; throw e; });
  return cache;
}
export const _resetSuburbCache = () => { cache = null; };

// Up to `limit` matches for `text` (2+ letters): the exact name, then names starting with it,
// then names containing it; within each, the current state first, then the nearest to `near`.
export function searchSuburbs(list, text, { state = null, near = null, limit = 8 } = {}) {
  const q = norm(text);
  if (q.length < 2) return [];
  const rank = s => (s.key === q ? 0 : s.key.startsWith(q) ? 1 : s.key.includes(q) ? 2 : -1);
  const km = s => (near ? getDistance(near.lat, near.lng, s.lat, s.lng) : 0);
  return list.map(s => ({ s, r: rank(s) })).filter(x => x.r >= 0)
    .map(x => ({ ...x, st: x.s.state === state ? 0 : 1, km: km(x.s) }))
    .sort((a, b) => a.r - b.r || a.st - b.st || a.km - b.km || a.s.name.localeCompare(b.s.name))
    .slice(0, limit).map(x => x.s);
}

export function nearestSuburb(list, lat, lng) {
  let best = null, bestKm = Infinity;
  for (const s of list) {
    const d = getDistance(lat, lng, s.lat, s.lng);
    if (d < bestKm) { best = s; bestKm = d; }
  }
  return best;
}

// The list entry for a saved suburb name and state, or null ("Suburb not matched" in Admin).
export const matchSuburb = (list, name, state) => {
  const k = norm(name);
  return list.find(s => s.key === k && s.state === String(state || "").toUpperCase()) ?? null;
};

// The browser's location within 8 s, or null (denied, unavailable or too slow).
export const currentPosition = (geo = globalThis.navigator?.geolocation, ms = 8000) => new Promise(resolve => {
  if (!geo) { resolve(null); return; }
  const timer = setTimeout(() => resolve(null), ms);
  geo.getCurrentPosition(p => { clearTimeout(timer); resolve({ lat: p.coords.latitude, lng: p.coords.longitude }); },
    () => { clearTimeout(timer); resolve(null); }, { timeout: ms, maximumAge: 600000 });
});

// Remembered on this device only. Storage can be unavailable (private mode, blocked).
const KEY = "hb.suburb";
export function savedSuburb() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null");
    return s && Number.isFinite(s.lat) && Number.isFinite(s.lng) && s.name ? s : null;
  } catch { return null; }
}
export function rememberSuburb(s) {
  try { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); } catch { /* not available */ }
}
