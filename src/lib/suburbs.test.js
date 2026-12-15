import { describe, expect, test, vi } from "vitest";
import { currentPosition, decodeSuburbs, matchSuburb, nearestSuburb, searchSuburbs, suburbLabel } from "./suburbs.js";
import { SUBURBS_FIXTURE } from "../test/suburbsFixture.js";

const list = decodeSuburbs(SUBURBS_FIXTURE);
const perth = { lat: -31.949, lng: 115.861 };

describe("built-in suburb list", () => {
  test("decodes ids, states and coordinates", () => {
    expect(list.find(s => s.id === 51416)).toMatchObject({ name: "Subiaco", state: "WA", lat: -31.949, lng: 115.827 });
  });
  test("'subi' finds Subiaco, WA first; nothing under 2 letters", () => {
    expect(suburbLabel(searchSuburbs(list, "subi", { state: "WA", near: perth })[0])).toBe("Subiaco, WA");
    expect(searchSuburbs(list, "s")).toEqual([]);
  });
  test("'richmond' lists several states, the current state first then nearest", () => {
    const r = searchSuburbs(list, "richmond", { state: "VIC", near: perth });
    expect(r.map(s => s.state)).toEqual(["VIC", "SA", "TAS", "NSW"]); // Richmond TAS is nearer Perth than Richmond NSW
  });
  test("starts-with ranks above contains; case and accents ignored", () => {
    expect(searchSuburbs(list, "ALB").map(s => s.name)).toEqual(["Albert Park", "Albion (Brisbane)"]);
    expect(searchSuburbs(list, "Fréman")[0].name).toBe("Fremantle");
    expect(searchSuburbs(list, "mantle")[0].name).toBe("Fremantle");
  });
  test("at most 8 results", () => { expect(searchSuburbs(list, "e").length).toBe(0); expect(searchSuburbs(list, "re").length).toBeLessThanOrEqual(8); });
  test("nearest suburb to a point, and matching a saved suburb", () => {
    expect(nearestSuburb(list, -31.95, 115.83).name).toBe("Subiaco");
    expect(matchSuburb(list, "subiaco", "wa")?.id).toBe(51416);
    expect(matchSuburb(list, "Subiacoo", "WA")).toBeNull();
  });
  test("location: denied or over 8 s gives null", async () => {
    expect(await currentPosition({ getCurrentPosition: (ok, no) => no(new Error("x")) })).toBeNull();
    vi.useFakeTimers();
    const p = currentPosition({ getCurrentPosition: () => {} });
    vi.advanceTimersByTime(8000);
    expect(await p).toBeNull();
    vi.useRealTimers();
    expect(await currentPosition({ getCurrentPosition: ok => ok({ coords: { latitude: -31.9, longitude: 115.8 } }) })).toEqual({ lat: -31.9, lng: 115.8 });
  });
});
