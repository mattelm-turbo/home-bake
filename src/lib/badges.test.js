import { describe, expect, test } from "vitest";
import { tierCardStyle, tierFor } from "./badges.js";

describe("tier card borders (owner decision B)", () => {
  test("no tier and Bronze have no border", () => {
    expect(tierCardStyle(null)).toEqual({});
    expect(tierCardStyle(tierFor(5))).toEqual({});
  });
  test("Silver has a metallic gradient border", () => {
    const st = tierCardStyle(tierFor(10));
    expect(st.border).toBe("2px solid transparent");
    expect(st.background).toContain("linear-gradient(135deg,#cbd5e1,#64748b 50%,#cbd5e1) border-box");
  });
  test("Gold keeps a solid 2px border", () => {
    expect(tierCardStyle(tierFor(100))).toEqual({ border: "2px solid #d4a017" });
  });
  test("Diamond (1000+) has its own lighter, icy gradient border", () => {
    const d = tierFor(1000);
    expect(d.label).toBe("Diamond baker");
    const st = tierCardStyle(d);
    expect(st.border).toBe("2px solid transparent");
    expect(st.background).toContain("linear-gradient(135deg,#e0f2fe,#93c5fd 35%,#c4b5fd 65%,#e0f2fe) border-box");
    expect(st.background).not.toBe(tierCardStyle(tierFor(10)).background);
  });
});
