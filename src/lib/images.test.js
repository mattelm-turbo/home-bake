import { describe, expect, test } from "vitest";
import { UNSUPPORTED_PHOTO, cleanPhoto, storagePath } from "./images.js";

describe("photo uploads (Security U-1, U-3, U-4)", () => {
  test("refuses anything that isn't an image", async () => {
    await expect(cleanPhoto(new File(["x"], "notes.txt", { type: "text/plain" }))).rejects.toThrow(UNSUPPORTED_PHOTO);
    await expect(cleanPhoto(null)).rejects.toThrow(UNSUPPORTED_PHOTO);
  });
  test("finds our own storage path in a public URL, ignoring cache-busting", () => {
    const u = "https://x.supabase.co/storage/v1/object/public/menu-images/abc/123.jpg?t=9";
    expect(storagePath(u, "menu-images")).toBe("abc/123.jpg");
    expect(storagePath(u, "gallery")).toBeNull();
    expect(storagePath("https://elsewhere.test/a.jpg", "menu-images")).toBeNull();
    expect(storagePath(null, "menu-images")).toBeNull();
  });
});
