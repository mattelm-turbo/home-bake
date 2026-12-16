// Google address search (owner, 16 Dec): Places API (New) over plain HTTPS, Australia only.
// The key is a browser key restricted to our sites; without it the app falls back to typed fields.
let key = import.meta.env.VITE_GOOGLE_PLACES_KEY || "";
export const placesAvailable = () => !!key;
export const _setPlacesKey = k => { key = k || ""; }; // tests only

const BASE = "https://places.googleapis.com/v1";
export const newSessionToken = () => (globalThis.crypto?.randomUUID?.() || String(Math.random()).slice(2));

// Up to 5 address suggestions: [{ id, main, rest }].
export async function searchAddresses(input, sessionToken, fetcher = globalThis.fetch) {
  const res = await fetcher(`${BASE}/places:autocomplete`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key },
    body: JSON.stringify({ input, sessionToken, includedRegionCodes: ["au"], includedPrimaryTypes: ["street_address", "subpremise", "premise"], languageCode: "en-AU" }),
  });
  if (!res.ok) throw new Error(`autocomplete ${res.status}`);
  const d = await res.json();
  return (d.suggestions || []).map(s => s.placePrediction).filter(Boolean).slice(0, 5).map(p => ({
    id: p.placeId, main: p.structuredFormat?.mainText?.text || p.text?.text || "", rest: p.structuredFormat?.secondaryText?.text || "",
  }));
}

// Address parts from Google's address components.
export function partsFromComponents(components = []) {
  const get = (type, short = false) => { const c = components.find(x => (x.types || []).includes(type)); return c ? (short ? c.shortText : c.longText) || "" : ""; };
  return {
    unit: get("subpremise"), number: get("street_number"), street: get("route", true) || get("route"),
    suburb: get("locality") || get("sublocality") || get("postal_town"), state: get("administrative_area_level_1", true), postcode: get("postal_code"),
  };
}

export async function addressDetails(placeId, sessionToken, fetcher = globalThis.fetch) {
  const res = await fetcher(`${BASE}/places/${encodeURIComponent(placeId)}?sessionToken=${encodeURIComponent(sessionToken)}`, {
    headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": "addressComponents,formattedAddress" },
  });
  if (!res.ok) throw new Error(`details ${res.status}`);
  const d = await res.json();
  return { ...partsFromComponents(d.addressComponents), formatted: d.formattedAddress || "" };
}

// "4/12 Baker St" from parts; and back again from a saved profile address "4/12 Baker St, Subiaco WA 6008".
export const streetLine = p => `${p.unit ? `${p.unit}/` : ""}${p.number} ${p.street}`.trim();
export function parseStreetLine(address) {
  const first = String(address || "").split(",")[0].trim();
  const m = first.match(/^(?:([A-Za-z0-9-]{1,10})\/)?([A-Za-z0-9-]{1,10})\s+(.{2,80})$/);
  return m && /\d/.test(m[2]) ? { unit: m[1] || "", number: m[2], street: m[3].trim() } : null;
}
