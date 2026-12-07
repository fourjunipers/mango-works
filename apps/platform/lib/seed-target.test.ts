import { describe, expect, it } from "vitest";
import { checkSeedTarget } from "./seed-target.ts";

const STAGING = "https://qafhmdxsodeqkeznafaq.supabase.co";
const LIVE = "https://mfaqydyoweerlqsgwnay.supabase.co";

describe("checkSeedTarget", () => {
  it("accepts the staging project with --staging", () => {
    expect(checkSeedTarget(STAGING, true)).toEqual({ ok: true });
    expect(checkSeedTarget(`${STAGING}/`, true)).toEqual({ ok: true });
  });

  it("refuses the live project with its own message", () => {
    const r = checkSeedTarget(LIVE, true);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/live project/);
  });

  it("refuses another Supabase project", () => {
    expect(checkSeedTarget("https://abcdefghijklmnopqrst.supabase.co", true).ok).toBe(false);
  });

  it("refuses a look-alike host", () => {
    expect(checkSeedTarget("https://qafhmdxsodeqkeznafaq.supabase.co.example.com", true).ok).toBe(false);
    expect(checkSeedTarget("https://example.com/qafhmdxsodeqkeznafaq.supabase.co", true).ok).toBe(false);
    expect(checkSeedTarget("https://x.qafhmdxsodeqkeznafaq.supabase.co", true).ok).toBe(false);
    expect(checkSeedTarget("https://qafhmdxsodeqkeznafaq.supabase.co@evil.example.com", true).ok).toBe(false);
  });

  it("refuses a local address with --staging", () => {
    expect(checkSeedTarget("http://127.0.0.1:54321", true).ok).toBe(false);
    expect(checkSeedTarget("http://localhost:54321", true).ok).toBe(false);
  });

  it("accepts a local address without --staging", () => {
    expect(checkSeedTarget("http://127.0.0.1:54321", false)).toEqual({ ok: true });
    expect(checkSeedTarget("http://localhost:54321", false)).toEqual({ ok: true });
  });

  it("refuses a hosted address without --staging", () => {
    expect(checkSeedTarget(STAGING, false).ok).toBe(false);
    expect(checkSeedTarget(LIVE, false).ok).toBe(false);
    expect(checkSeedTarget("http://localhost.example.com", false).ok).toBe(false);
  });

  it("refuses a malformed address", () => {
    for (const staging of [true, false]) {
      expect(checkSeedTarget("not a url", staging).ok).toBe(false);
      expect(checkSeedTarget("", staging).ok).toBe(false);
    }
  });
});
