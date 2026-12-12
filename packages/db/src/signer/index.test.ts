/**
 * `@mango/db/signer`, the entry apps import: the four signing functions and
 * the kid, from the site's MW_JWT_PRIVATE_KEY, and nothing that signs
 * arbitrary claims. A key that is missing or does not parse is refused with
 * a message that never repeats any of the variable's value.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

function privateJwkText(kid: string) {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid });
}

async function freshEntry() {
  vi.resetModules();
  return import("./index");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("@mango/db/signer", () => {
  it("exports the four functions, the fresh anon token and the kid, nothing else", async () => {
    const entry = await freshEntry();
    expect(Object.keys(entry).sort()).toEqual(
      [
        "anonToken",
        "freshAnonToken",
        "platformServerToken",
        "serviceRoleToken",
        "signingKid",
        "userToken",
      ].sort(),
    );
  });

  it("signs with the key in MW_JWT_PRIVATE_KEY, under its kid", async () => {
    vi.stubEnv("MW_JWT_PRIVATE_KEY", privateJwkText("local-2026-12-entry"));
    const entry = await freshEntry();
    expect(entry.signingKid()).toBe("local-2026-12-entry");
    const header = JSON.parse(
      Buffer.from(
        entry.serviceRoleToken().split(".")[0],
        "base64url",
      ).toString(),
    );
    expect(header.kid).toBe("local-2026-12-entry");
    // After resetModules the entry has its own copy of src/auth/checked: a
    // session marked by another copy is (rightly) not checked for it.
    const { checkedSession } = await import("../auth/checked");
    const user = entry.userToken(
      checkedSession({
        id: "7579f090-d377-45d0-9ccf-a5a30d15980b",
        email: null,
      }),
    );
    expect(user.split(".")).toHaveLength(3);
  });

  it("freshAnonToken() takes no argument and makes a new anon token for 10 minutes", async () => {
    vi.stubEnv("MW_JWT_PRIVATE_KEY", privateJwkText("local-2026-12-entry"));
    const entry = await freshEntry();
    expect(entry.freshAnonToken.length).toBe(0);
    // @ts-expect-error: no role, life or claims can be given.
    const token: string = entry.freshAnonToken("service_role");
    const kept = entry.anonToken();
    expect(kept).toBe(token);
    const claims = JSON.parse(
      Buffer.from(token.split(".")[1], "base64url").toString(),
    );
    expect(claims.role).toBe("anon");
    expect(claims.exp - claims.iat).toBe(600);
  });

  it("refuses when the variable is not set", async () => {
    vi.stubEnv("MW_JWT_PRIVATE_KEY", undefined);
    const entry = await freshEntry();
    expect(() => entry.serviceRoleToken()).toThrow(
      /MW_JWT_PRIVATE_KEY is not set/,
    );
  });

  it.each([
    ["not JSON", "SECRET-MARKER-not-json{"],
    ["no kid", JSON.stringify({ kty: "EC", crv: "P-256", d: "SECRET-MARKER" })],
    [
      "a public key only",
      (() => {
        const t = JSON.parse(privateJwkText("k"));
        delete t.d;
        return JSON.stringify({ ...t, x: t.x, note: "SECRET-MARKER" });
      })(),
    ],
  ])(
    "refuses a value that does not parse (%s), never repeating it",
    async (_, value) => {
      vi.stubEnv("MW_JWT_PRIVATE_KEY", value);
      const entry = await freshEntry();
      let message = "";
      try {
        entry.anonToken();
      } catch (error) {
        message = String((error as Error).message);
      }
      expect(message).toMatch(/MW_JWT_PRIVATE_KEY is not a valid/);
      expect(message.includes("SECRET-MARKER")).toBe(false);
      expect(message.includes(value)).toBe(false);
    },
  );
});
