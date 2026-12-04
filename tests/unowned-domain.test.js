// HomeBaked hasn't bought a domain yet. Nothing shown to users may name an address or link
// at a domain we don't own (someone else could register it and receive the mail).
import { describe, test, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const files = dir => readdirSync(dir).flatMap(f => {
  const p = join(dir, f);
  if (statSync(p).isDirectory()) return f === "test" ? [] : files(p);
  return /\.(jsx?|tsx?)$/.test(f) && !/\.test\./.test(f) ? [p] : [];
});
const appFiles = files("src");
const fnFiles = files("supabase/functions");

describe("unowned domain (placeholder until one is bought)", () => {
  test("neither the app nor the email function mentions homebaked.com.au", () => {
    const hits = [...appFiles, ...fnFiles].filter(p => readFileSync(p, "utf8").includes("homebaked.com.au"));
    expect(hits).toEqual([]);
  });

  test("the app shows no email address except example.com placeholders", () => {
    const emails = appFiles.flatMap(p => readFileSync(p, "utf8").match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z.]{2,}/g) || []);
    expect(emails.filter(e => !e.endsWith("@example.com"))).toEqual([]);
  });
});
