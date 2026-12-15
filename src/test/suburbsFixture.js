// A few real rows from public/data/suburbs-au.json, in the same column format.
const rows = [
  [51230, "Perth", "WA", -31.949, 115.861], [51416, "Subiaco", "WA", -31.949, 115.827],
  [50580, "Fremantle", "WA", -32.054, 115.75], [50380, "Claremont", "WA", -31.98, 115.778],
  [51359, "Rockingham", "WA", -32.278, 115.738], [60503, "Perth", "TAS", -41.602, 147.199],
  [13375, "Richmond", "NSW", -33.605, 150.774], [22170, "Richmond", "VIC", -37.822, 145.003],
  [41256, "Richmond", "SA", -34.939, 138.562], [60551, "Richmond", "TAS", -42.736, 147.417],
  [20018, "Albert Park", "VIC", -37.845, 144.955], [30011, "Albion (Brisbane)", "QLD", -27.431, 153.044],
];
rows.sort((a, b) => a[0] - b[0]);
const states = ["NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT"];
export const SUBURBS_FIXTURE = {
  v: 1, source: "test", states,
  id: rows.map((r, i) => (i ? r[0] - rows[i - 1][0] : r[0])), name: rows.map(r => r[1]),
  st: rows.map(r => states.indexOf(r[2])).join(""), lat: rows.map(r => Math.round(r[3] * 1000)), lng: rows.map(r => Math.round(r[4] * 1000)),
};
