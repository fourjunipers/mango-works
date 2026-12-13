// stackUrl() (Neon step 5.7; 5.6 review point 2): the stack tests create
// and delete shops and users, and smoke.stack.test.mts gives the Neon-branch
// checks a gate of its own, so the address they reach must be the local
// stack: the same loopback refusal as testing/stack.mts's assertLocal().
import { afterEach, describe, expect, it, vi } from "vitest";
import { stackUrl } from "./helpers.mts";

afterEach(() => vi.unstubAllEnvs());

describe("stackUrl()", () => {
  it("answers a loopback address", () => {
    for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
      const url = `postgresql://postgres:postgres@${host}:56330/postgres`;
      vi.stubEnv("MW_STACK_DB_URL", url);
      expect(stackUrl()).toBe(url);
    }
  });

  it("refuses an address that is not loopback, naming the host and no password", () => {
    for (const host of [
      "ep-quiet-sun-a1b2c3d4-pooler.c-2.ap-southeast-1.aws.neon.tech",
      "db.mfaqydyoweerlqsgwnay.supabase.co",
      "10.0.0.5",
      "127.0.0.1.example.com",
    ]) {
      vi.stubEnv(
        "MW_STACK_DB_URL",
        `postgresql://owner:secret-pw@${host}:5432/postgres`,
      );
      expect(() => stackUrl()).toThrow(
        /DB tests only run against a local stack/,
      );
      try {
        stackUrl();
      } catch (e) {
        expect(String(e)).not.toContain("secret-pw");
      }
    }
  });

  it("refuses when unset", () => {
    vi.stubEnv("MW_STACK_DB_URL", undefined);
    expect(() => stackUrl()).toThrow(/MW_STACK_DB_URL/);
  });
});
