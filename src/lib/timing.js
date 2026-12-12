// Order timing (owner-approved spec): a kitchen's notice and baking days, the dates and
// windows a buyer can pick, and how an order's date is shown. The database applies the
// same rules in place_order (migration 20261212000100), so keep the two in step.

export const NOTICE_OPTIONS = [[0, "Same day"], [1, "1 day"], [2, "2 days"], [3, "3 days"], [7, "1 week"]];
export const WINDOWS = [
  { key: "morning", label: "Morning (8–12)", end: 12 },
  { key: "afternoon", label: "Afternoon (12–5)", end: 17 },
  { key: "evening", label: "Evening (5–8)", end: 20 },
];
export const WINDOW_LABEL = Object.fromEntries(WINDOWS.map(w => [w.key, w.label]));
// ISO weekdays: 1 = Monday ... 7 = Sunday.
export const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
export const MAX_AHEAD_DAYS = 21;
export const NOTES_MAX = 300;

const TZ = { NSW: "Australia/Sydney", ACT: "Australia/Sydney", VIC: "Australia/Melbourne", QLD: "Australia/Brisbane",
  SA: "Australia/Adelaide", TAS: "Australia/Hobart", NT: "Australia/Darwin" };
// Unknown or missing state: Perth time, like public.state_timezone (Security T1).
export const stateTimezone = state => TZ[String(state || "").trim().toUpperCase()] || "Australia/Perth";

const parts = (tz, now) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit",
  day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map(p => [p.type, p.value]));
// Today's date ("YYYY-MM-DD") and hour (0-23) in a kitchen's timezone.
export const todayIn = (tz, now = new Date()) => { const p = parts(tz, now); return `${p.year}-${p.month}-${p.day}`; };
export const hourIn = (tz, now = new Date()) => Number(parts(tz, now).hour) % 24;

const toUtc = iso => new Date(`${iso}T00:00:00Z`);
export const addDays = (iso, n) => { const d = toUtc(iso); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const isoDow = iso => ((toUtc(iso).getUTCDay() + 6) % 7) + 1;
// "Thu 18 Dec"
export const fmtDate = iso => { const d = toUtc(iso); return `${DAY_SHORT[isoDow(iso) - 1]} ${d.getUTCDate()} ${d.toLocaleString("en-AU", { month: "short", timeZone: "UTC" })}`; };

const noticeOf = k => (Number.isInteger(k?.notice_days) ? k.notice_days : 1);
const bakeDaysOf = k => (Array.isArray(k?.bake_days) && k.bake_days.length ? k.bake_days : ALL_DAYS);

// Windows still open on a date: all of them, except today's that have ended.
export function windowsFor(kitchen, date, now = new Date()) {
  const tz = stateTimezone(kitchen?.state);
  if (date !== todayIn(tz, now)) return WINDOWS;
  const h = hourIn(tz, now);
  return WINDOWS.filter(w => h < w.end);
}

// Dates a buyer can pick for a kitchen: inside the next 21 days, after the notice period,
// on a baking day, and (for today) with a window still open.
export function validDates(kitchen, now = new Date()) {
  const today = todayIn(stateTimezone(kitchen?.state), now);
  const days = bakeDaysOf(kitchen);
  const out = [];
  for (let i = noticeOf(kitchen); i <= MAX_AHEAD_DAYS; i++) {
    const d = addDays(today, i);
    if (days.includes(isoDow(d)) && windowsFor(kitchen, d, now).length) out.push(d);
  }
  return out;
}

export function noticeText(kitchen) {
  const n = noticeOf(kitchen);
  return n === 0 ? "Same-day orders" : n === 7 ? "Needs 1 week's notice" : n === 1 ? "Needs 1 day's notice" : `Needs ${n} days' notice`;
}

// "Bakes every day", "Bakes Tue–Sat", "Bakes Mon, Wed, Fri".
export function bakeDaysText(kitchen) {
  const days = [...new Set(bakeDaysOf(kitchen))].sort((a, b) => a - b);
  if (days.length === 7) return "Bakes every day";
  const run = days.length > 2 && days.every((d, i) => i === 0 || d === days[i - 1] + 1);
  return "Bakes " + (run ? `${DAY_SHORT[days[0] - 1]}–${DAY_SHORT[days[days.length - 1] - 1]}` : days.map(d => DAY_SHORT[d - 1]).join(", "));
}

// Shop page line: "Needs 2 days' notice · Bakes Tue–Sat".
export const shopTimingLine = kitchen => `${noticeText(kitchen)} · ${bakeDaysText(kitchen)}`;

// "Pickup Thu 18 Dec, Morning (8–12)", or "" for orders placed before timing existed.
export function fulfilLine(order) {
  if (!order?.fulfil_date) return "";
  return `${order.method === "delivery" ? "Delivery" : "Pickup"} ${fmtDate(order.fulfil_date)}, ${WINDOW_LABEL[order.fulfil_window] || order.fulfil_window}`;
}

// "Due today" / "Due tomorrow" for a seller's open order, in their timezone.
export function dueBadge(order, sellerState, now = new Date()) {
  if (!order?.fulfil_date || !["pending", "confirmed", "ready"].includes(order.status)) return "";
  const today = todayIn(stateTimezone(sellerState), now);
  return order.fulfil_date === today ? "Due today" : order.fulfil_date === addDays(today, 1) ? "Due tomorrow" : "";
}

// Seller's order list: open orders soonest first (undated last), then the rest newest first.
export function sortSellerOrders(orders) {
  const open = o => ["pending", "confirmed", "ready", "disputed"].includes(o.status);
  return [...orders].sort((a, b) => {
    if (open(a) !== open(b)) return open(a) ? -1 : 1;
    if (open(a)) {
      const ka = (a.fulfil_date || "9999-12-31") + (WINDOWS.findIndex(w => w.key === a.fulfil_window) + 1);
      const kb = (b.fulfil_date || "9999-12-31") + (WINDOWS.findIndex(w => w.key === b.fulfil_window) + 1);
      if (ka !== kb) return ka < kb ? -1 : 1;
    }
    return String(b.created_at).localeCompare(String(a.created_at));
  });
}
