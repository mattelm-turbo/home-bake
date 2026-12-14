// Delivery fee, radius and daily order limit (Product spec, owner-approved 12 Dec).
// The server (place_order, 20261214000400) applies the same rules; these helpers only
// decide what the browser shows.
import { getDistance } from "../theme.js";

export const PLATFORM_FEE = 8.5; // what every kitchen charged before it set its own fee
export const FEE_MAX = 30;
export const RADIUS_OPTIONS = [5, 10, 15, 20, 30];
export const LIMIT_OPTIONS = [[null, "No limit"], [3, "3"], [5, "5"], [10, "10"], [20, "20"]];

export const feeOf = k => (k?.delivery_fee == null || k.delivery_fee === "" ? PLATFORM_FEE : Number(k.delivery_fee));
export const radiusOf = k => Number(k?.delivery_radius_km) || 15;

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
export const inRange = (k, place) => { const km = kmTo(k, place); return km == null || km <= radiusOf(k); };

// "Delivery $6.00 · within 10 km" / "Free delivery · within 10 km", or out of range.
export function deliveryBadge(k, place, money) {
  if (!inRange(k, place)) return { out: true, text: `🚗 Doesn't deliver to ${place.name}` };
  const fee = feeOf(k);
  return { out: false, text: `🚗 ${fee > 0 ? `Delivery ${money(fee)}` : "Free delivery"} · within ${radiusOf(k)} km` };
}

export const outOfRangeMessage = (k, place) =>
  `${k.name} doesn't deliver to ${place.name} (delivers within ${radiusOf(k)} km). Choose Pickup or remove their items.`;
