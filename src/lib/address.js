// Delivery address in parts (Product, 16 Dec). Same rules as place_order (20261216000300).
export const INSTRUCTIONS_MAX = 200;
export const emptyAddress = { unit: "", number: "", street: "", postcode: "", instructions: "" };

const clean = v => String(v ?? "").trim();

// The first problem with the address, or "" when it can be sent.
export function addressProblem(a) {
  const unit = clean(a.unit), no = clean(a.number), street = clean(a.street), pc = clean(a.postcode);
  if (unit && (unit.length > 10 || !/^[A-Za-z0-9 /-]+$/.test(unit))) return "Check the unit number";
  if (!no || no.length > 10 || !/^[A-Za-z0-9/-]+$/.test(no)) return "Enter your street number";
  if (street.length < 2 || street.length > 80) return "Enter your street name";
  if (!/^\d{4}$/.test(pc)) return "Postcode must be 4 digits";
  if (clean(a.instructions).length > INSTRUCTIONS_MAX) return `Delivery instructions can be up to ${INSTRUCTIONS_MAX} characters`;
  return "";
}

// "4/12 Baker St, Subiaco WA 6008", built the same way as the database does.
export function addressLine(a, suburb) {
  const unit = clean(a.unit);
  return `${unit ? `${unit}/` : ""}${clean(a.number)} ${clean(a.street)}, ${suburb?.name || ""} ${suburb?.state || ""} ${clean(a.postcode)}`;
}

// What place_order receives in delivery.address.
export const addressPayload = a => ({ unit: clean(a.unit), number: clean(a.number), street: clean(a.street),
  postcode: clean(a.postcode), instructions: clean(a.instructions) });

// Seller's map link: a plain Google Maps search, no API key.
export const mapsUrl = line => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(line)}`;
export const telUrl = phone => `tel:${String(phone || "").replace(/[^\d+]/g, "")}`;
