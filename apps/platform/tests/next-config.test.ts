/**
 * The sign-in switch is checked when next.config.ts loads (step 4.4, carried
 * fix d), so a wrong value of NEXT_PUBLIC_MW_SIGN_IN fails the build rather
 * than the first request. Unset, "supabase" and "better-auth" load.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const load = async () => {
  vi.resetModules();
  return (await import("../next.config")).default;
};

afterEach(() => vi.unstubAllEnvs());

describe("next.config.ts and the sign-in switch (fix d)", () => {
  it.each(["", "supabase", "better-auth"])("loads with %j", async (value) => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", value);
    await expect(load()).resolves.toBeTruthy();
  });

  it("a development server doesn't print what a form sent: a passport number may be in it", async () => {
    expect((await load()).logging).toMatchObject({ serverFunctions: false });
  });

  it.each(["betterauth", "Better-Auth", "on", "true"])("refuses %j", async (value) => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", value);
    await expect(load()).rejects.toThrow(/NEXT_PUBLIC_MW_SIGN_IN/);
  });
});
