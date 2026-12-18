import { describe, expect, test } from "vitest";
import { foodIcon, foodLabel } from "./food.js";
import { existsSync } from "node:fs";

describe("food icons", () => {
  test("maps stored emoji to an SVG, with a fallback for anything else", () => {
    expect(foodIcon("🍰")).toBe("/food/cake-slice.svg");
    expect(foodLabel("🧁")).toBe("Cupcake");
    expect(foodIcon("🥧")).toBe("/food/baked-treat.svg");
    expect(foodIcon(undefined)).toBe("/food/baked-treat.svg");
  });
  test("every picker emoji has a file", async () => {
    const { EMOJIS } = await import("../theme.js");
    for (const e of [...EMOJIS, "🥧"]) expect(existsSync(`public${foodIcon(e)}`)).toBe(true);
  });
});
