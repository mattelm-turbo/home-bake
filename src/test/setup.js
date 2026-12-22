import { afterEach, beforeEach, vi } from "vitest";
import { _resetSuburbCache } from "../lib/suburbs.js";
import { SUBURBS_FIXTURE } from "./suburbsFixture.js";
import { cleanup } from "@testing-library/react";

afterEach(() => { cleanup(); vi.clearAllMocks(); });
window.scrollTo = () => {};
Element.prototype.scrollIntoView = () => {};

// The suburb list is a static file in the app; tests serve a small fixture instead, and each
// test starts with nothing remembered on the "device".
beforeEach(() => {
  try { localStorage.clear(); } catch { /* jsdom always has it */ }
  window.history.replaceState(null, "", "/");
  _resetSuburbCache();
  vi.stubGlobal("fetch", vi.fn(async url => (String(url).endsWith("/data/suburbs-au.json")
    ? { ok: true, status: 200, json: async () => SUBURBS_FIXTURE }
    : { ok: false, status: 404, json: async () => ({}) })));
});
