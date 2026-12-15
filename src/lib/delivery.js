// Delivery prices, distance and daily order limit (Product spec, owner-approved 12 Dec;
// per-distance prices, owner 15 Dec). The server (place_order, 20261215000100) applies the
// same rules; these helpers only decide what the browser shows.
import { getDistance } from "../theme.js";

export const PLATFORM_FEE = 8.5; // what every kitchen charged before it set its own fee
export const FEE_MAX = 30;
export const RADIUS_OPTIONS = [5, 10, 15, 20, 30];
export const LIMIT_OPTIONS = [[null, "No limit"], [3, "3"], [5, "5"], [10, "10"], [20, "20"]];

// A kitchen's prices by distance, nearest first: [{ km, fee }]. Kitchens without
// delivery_fees fall back to their single fee and radius.
export function bandsOf(k) {
  const f = k?.delivery_fees;
  const bands = f && typeof f === "object" && !Array.isArray(f)
    ? Object.entries(f).map(([km, fee]) => ({ km: Number(km), fee: Number(fee) }))
        .filter(b => RADIUS_OPTIONS.includes(b.km) && Number.isFinite(b.fee))
    : [];
  if (bands.length) return bands.sort((a, b) => a.km - b.km);
  const fee = k?.delivery_fee == null || k.delivery_fee === "" ? PLATFORM_FEE : Number(k.delivery_fee);
  return [{ km: Number(k?.delivery_radius_km) || 15, fee }];
}
// How far the kitchen delivers: its furthest priced distance.
export const radiusOf = k => bandsOf(k).at(-1).km;
// The band a buyer at `km` falls in (null km: the furthest band), or null if beyond it.
export const bandFor = (k, km) => (km == null ? bandsOf(k).at(-1) : bandsOf(k).find(b => b.km >= km) ?? null);
// What a buyer at `place` pays. Unknown locations pay the furthest band, as the server does.
export const feeOf = (k, place = null) => (bandFor(k, kmTo(k, place)) ?? bandsOf(k).at(-1)).fee;

// A fee the seller typed: dollars from $0 to $30 in 50c steps, or null if it isn't one.
export function parseFee(text) {
  const v = Number(String(text ?? "").replace(/^\$/, "").trim());
  if (String(text ?? "").trim() === "" || !Number.isFinite(v) || v < 0 || v > FEE_MAX || Math.round(v * 2) !== v * 2) return null;
  return v;
}

// Kilometres from the buyer's chosen place to the kitchen, or null if either has no location.
export function kmTo(k, place) {
  if (!place || !Number.isFinite(place.lat) || !Number.isFinite(place.lng) || k?.lat == null || k?.lng == null) return null;
  return Math.round(getDistance(place.lat, place.lng, Number(k.lat), Number(k.lng)) * 10) / 10;
}
// Unknown locations count as in range; the server checks again.
export const inRange = (k, place) => bandFor(k, kmTo(k, place)) != null;

// "Delivery $6.00 · within 10 km" / "Free delivery · within 10 km" for a buyer whose place is
// known; "Delivery from $4.00 · within 20 km" when prices differ and it isn't. Or out of range.
export function deliveryBadge(k, place, money) {
  if (!inRange(k, place)) return { out: true, text: `🚗 Doesn't deliver to ${place.name}` };
  const bands = bandsOf(k), within = `within ${radiusOf(k)} km`;
  const known = kmTo(k, place) != null;
  const fee = known ? feeOf(k, place) : Math.min(...bands.map(b => b.fee));
  const varies = !known && bands.some(b => b.fee !== fee);
  if (fee === 0 && !varies) return { out: false, text: `🚗 Free delivery · ${within}` };
  return { out: false, text: `🚗 ${varies ? (fee === 0 ? "Free delivery nearby" : `Delivery from ${money(fee)}`) : `Delivery ${money(fee)}`} · ${within}` };
}

export const outOfRangeMessage = (k, place) =>
  `${k.name} doesn't deliver to ${place.name} (delivers within ${radiusOf(k)} km). Choose Pickup or remove their items.`;
