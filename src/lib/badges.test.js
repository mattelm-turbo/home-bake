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
  test("Gold and Platinum keep a solid 2px border", () => {
    expect(tierCardStyle(tierFor(100))).toEqual({ border: "2px solid #d4a017" });
    expect(tierCardStyle(tierFor(1000))).toEqual({ border: "2px solid #7c6cf0" });
  });
});
