// Builds public/data/suburbs-au.json from the ABS ASGS Edition 3 (2021) "Suburbs and
// Localities" (SAL) point layer. Suburb data © Australian Bureau of Statistics, CC BY 4.0.
// Run: node scripts/build-suburbs.mjs   (needs network access to geo.abs.gov.au)
// Output (columns, to stay small: about 150 KB gzipped), rows sorted by ABS SAL code:
//   { v: 1, source, states: ["NSW", ...], id: [first code, then differences], name: [...],
//     st: "0123..." (index into states, one digit per row), lat: [...], lng: [...] (degrees x 1000) }
// The database's public.suburbs table is seeded from this same file, so the app and the
// server measure distances from the same points.
import { writeFileSync } from "node:fs";

const LAYER = "https://geo.abs.gov.au/arcgis/rest/services/ASGS2021/SAL/MapServer/2/query";
const STATES = { 1: "NSW", 2: "VIC", 3: "QLD", 4: "SA", 5: "WA", 6: "TAS", 7: "NT", 8: "ACT", 9: "OT" };
// The app always shows the state, so ABS's state tags are dropped:
// "Richmond (Vic.)" -> "Richmond", "Albion (Brisbane - Qld)" -> "Albion (Brisbane)".
const STATE_TAG = /\s*\((NSW|Vic\.|Qld|SA|WA|Tas\.|NT|ACT|OT|Jervis Bay)\)$/;
const STATE_SUFFIX = / - (NSW|Vic\.|Qld|SA|WA|Tas\.|NT|ACT)\)$/;
const ORDER = ["NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT"];

const rows = [];
for (let offset = 0; ; offset += 2000) {
  const q = new URLSearchParams({ where: "1=1", outFields: "sal_code_2021,sal_name_2021,state_code_2021",
    returnGeometry: "true", outSR: "4326", orderByFields: "objectid", resultOffset: String(offset),
    resultRecordCount: "2000", f: "json" });
  const res = await fetch(`${LAYER}?${q}`);
  if (!res.ok) throw new Error(`ABS service: HTTP ${res.status}`);
  const page = await res.json();
  if (page.error) throw new Error(`ABS service: ${JSON.stringify(page.error)}`);
  for (const f of page.features) {
    const a = f.attributes, pt = f.geometry?.points?.[0];
    const state = STATES[Number(a.state_code_2021)];
    // Skip "No usual address" / "Migratory" codes and anything without a point.
    if (!pt || !state || state === "OT" || /No usual address|Migratory/i.test(a.sal_name_2021)) continue;
    // "Richmond (Richmond - Qld)" -> "Richmond (Richmond)" -> "Richmond": a tag repeating the name adds nothing.
    const name = a.sal_name_2021.replace(STATE_TAG, "").replace(STATE_SUFFIX, ")").trim()
      .replace(/^(.+) \((.+)\)$/, (m, base, tag) => (base === tag ? base : m));
    rows.push([Number(a.sal_code_2021), name, state, Math.round(pt[1] * 1e3), Math.round(pt[0] * 1e3)]);
  }
  if (!page.exceededTransferLimit && page.features.length < 2000) break;
}
rows.sort((a, b) => a[0] - b[0]);
const out = { v: 1, source: "Suburb data © Australian Bureau of Statistics, CC BY 4.0 (ASGS Edition 3, SAL 2021)",
  states: ORDER, id: rows.map((r, i) => (i ? r[0] - rows[i - 1][0] : r[0])), name: rows.map(r => r[1]),
  st: rows.map(r => ORDER.indexOf(r[2])).join(""), lat: rows.map(r => r[3]), lng: rows.map(r => r[4]) };
writeFileSync(new URL("../public/data/suburbs-au.json", import.meta.url), JSON.stringify(out));
console.log(`${rows.length} suburbs written`);
