// neon.proof.test.mts runs only with every one of its keys set: none set is
// a skip (CI, and any checkout without the proof's env file); some set is a
// mistake in the env file, and fails rather than skipping in silence (Fable,
// review of PR 169).
import { describe, expect, it } from "vitest";
import { NEON_PROOF_KEYS, neonProofEnv } from "./neon-proof-env.mts";

const all = Object.fromEntries(NEON_PROOF_KEYS.map((k) => [k, "set"]));

describe("the Neon proof's keys", () => {
  it("are the branch's four and the token's two", () => {
    expect([...NEON_PROOF_KEYS].sort()).toEqual([
      "NEON_PROOF_JWT_KID",
      "NEON_PROOF_JWT_PRIVATE_KEY",
      "NEON_STAGING_API_KEY",
      "NEON_STAGING_BRANCH_ID",
      "NEON_STAGING_DATABASE_URL",
      "NEON_STAGING_PROJECT_ID",
    ]);
  });

  it("none set: skip", () => {
    expect(neonProofEnv({})).toBe(false);
    expect(neonProofEnv({ OTHER: "x" })).toBe(false);
  });

  it("every one set: run", () => {
    expect(neonProofEnv(all)).toBe(true);
  });

  it("some set, or one empty: fails, naming what is missing and never a value", () => {
    for (const k of NEON_PROOF_KEYS) {
      for (const partial of [
        { ...all, [k]: undefined },
        { ...all, [k]: "" },
        { ...all, [k]: "   " },
      ]) {
        expect(() => neonProofEnv(partial)).toThrow(
          `the Neon proof's env is set in part: ${k} is missing or empty`,
        );
      }
    }
    try {
      neonProofEnv({ NEON_STAGING_DATABASE_URL: "postgresql://u:secret@h/db" });
    } catch (e) {
      expect(String(e)).not.toContain("secret");
    }
  });
});
