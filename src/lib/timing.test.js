import { describe, test, expect } from "vitest";
import { bakeDaysText, dueBadge, fmtDate, fulfilLine, shopTimingLine, sortSellerOrders, stateTimezone, todayIn, validDates, windowsFor } from "./timing.js";

// Sat 12 Dec 2026, 10:00 in Perth (02:00 UTC).
const NOW = new Date("2026-12-12T02:00:00Z");
const perth = extra => ({ state: "WA", notice_days: 1, bake_days: [1, 2, 3, 4, 5, 6, 7], ...extra });

describe("order timing rules", () => {
  test("today and dates are in the kitchen's state timezone", () => {
    expect(stateTimezone("WA")).toBe("Australia/Perth");
    expect(stateTimezone("ACT")).toBe("Australia/Sydney");
    expect(stateTimezone(null)).toBe("Australia/Perth");
    // 23:30 UTC on the 12th is already the 13th in Sydney; 15:30 UTC is still the 12th in Perth.
    expect(todayIn("Australia/Sydney", new Date("2026-12-12T23:30:00Z"))).toBe("2026-12-13");
    expect(todayIn("Australia/Perth", new Date("2026-12-12T15:30:00Z"))).toBe("2026-12-12");
    expect(fmtDate("2026-12-18")).toBe("Fri 18 Dec");
  });

  test("valid dates start after the notice period, skip non-baking days and stop at 21 days", () => {
    const k = perth({ notice_days: 2, bake_days: [2, 3, 4, 5, 6] }); // Tue–Sat
    const d = validDates(k, NOW);
    expect(d[0]).toBe("2026-12-15"); // +2 days is Mon 14, not a baking day → Tue 15
    expect(d.every(x => x >= "2026-12-14" && x <= "2027-01-02")).toBe(true);
    expect(d.some(x => ["2026-12-14", "2026-12-21", "2026-12-28"].includes(x))).toBe(false); // Mondays are off
  });

  test("same-day orders only offer windows that haven't ended", () => {
    const k = perth({ notice_days: 0 });
    expect(windowsFor(k, "2026-12-12", new Date("2026-12-12T05:00:00Z")).map(w => w.key)).toEqual(["afternoon", "evening"]); // 13:00 Perth
    expect(validDates(k, new Date("2026-12-12T12:30:00Z"))[0]).toBe("2026-12-13"); // 20:30 Perth: today is over
  });

  test("shop line and order line wording", () => {
    expect(shopTimingLine(perth({ notice_days: 2, bake_days: [2, 3, 4, 5, 6] }))).toBe("Needs 2 days' notice · Bakes Tue–Sat");
    expect(shopTimingLine(perth())).toBe("Needs 1 day's notice · Bakes every day");
    expect(shopTimingLine(perth({ notice_days: 0 }))).toBe("Same-day orders · Bakes every day");
    expect(shopTimingLine(perth({ notice_days: 7 }))).toBe("Needs 1 week's notice · Bakes every day");
    expect(bakeDaysText({ bake_days: [1, 3, 5] })).toBe("Bakes Mon, Wed, Fri");
    expect(fulfilLine({ method: "pickup", fulfil_date: "2026-12-18", fulfil_window: "morning" })).toBe("Pickup Fri 18 Dec, Morning (8–12)");
    expect(fulfilLine({ method: "delivery", fulfil_date: "2026-12-18", fulfil_window: "evening" })).toBe("Delivery Fri 18 Dec, Evening (5–8)");
    expect(fulfilLine({ method: "pickup", fulfil_date: null })).toBe("");
  });

  test("seller orders: due badges and soonest first", () => {
    expect(dueBadge({ status: "confirmed", fulfil_date: "2026-12-12" }, "WA", NOW)).toBe("Due today");
    expect(dueBadge({ status: "pending", fulfil_date: "2026-12-13" }, "WA", NOW)).toBe("Due tomorrow");
    expect(dueBadge({ status: "cancelled", fulfil_date: "2026-12-12" }, "WA", NOW)).toBe("");
    const sorted = sortSellerOrders([
      { id: "old", status: "cancelled", created_at: "2026-12-01" },
      { id: "undated", status: "pending", created_at: "2026-12-10" },
      { id: "late", status: "pending", fulfil_date: "2026-12-20", fulfil_window: "morning", created_at: "2026-12-11" },
      { id: "eve", status: "confirmed", fulfil_date: "2026-12-14", fulfil_window: "evening", created_at: "2026-12-11" },
      { id: "morn", status: "ready", fulfil_date: "2026-12-14", fulfil_window: "morning", created_at: "2026-12-09" },
    ]);
    expect(sorted.map(o => o.id)).toEqual(["morn", "eve", "late", "undated", "old"]);
  });
});
