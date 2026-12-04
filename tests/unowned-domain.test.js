// HomeBaked hasn't bought a domain yet. Nothing shown to users may name an address or link
// at a domain we don't own (someone else could register it and receive the mail).
import { describe, test, expect, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const files = dir => readdirSync(dir).flatMap(f => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : /\.(jsx?|tsx?)$/.test(f) && !/\.test\./.test(f) ? [p] : [];
});

describe("unowned domain (placeholder until one is bought)", () => {
  test("the app's source never mentions homebaked.com.au", () => {
    const hits = files("src").filter(p => readFileSync(p, "utf8").includes("homebaked.com.au"));
    expect(hits).toEqual([]);
  });

  test("the delete-account message names no address when no support email is configured", async () => {
    vi.stubEnv("VITE_SUPPORT_EMAIL", "");
    vi.resetModules();
    const { deleteAccountMessage } = await import("../src/theme.js");
    expect(deleteAccountMessage()).not.toMatch(/@/);
    vi.unstubAllEnvs();
  });

  test("the delete-account message uses VITE_SUPPORT_EMAIL once it is set", async () => {
    vi.stubEnv("VITE_SUPPORT_EMAIL", "help@example.test");
    vi.resetModules();
    const { deleteAccountMessage } = await import("../src/theme.js");
    expect(deleteAccountMessage()).toContain("help@example.test");
    vi.unstubAllEnvs();
  });
});
