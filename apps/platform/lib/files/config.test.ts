/**
 * The settings of file storage (lib/files/config.ts). "With a FILES_ setting
 * missing, nothing of file storage shows anywhere": filesConfig() is null,
 * and everything of file storage asks it first.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CALLBACK_PATH, filesConfig, timerPassword } from "./config";

const full = () => ({
  FILES_GOOGLE_CLIENT_ID: "client-id.apps.example.test",
  FILES_GOOGLE_CLIENT_SECRET: "made-up-client-secret",
  FILES_KEYS: `k1:${randomBytes(32).toString("base64")}`,
  FILES_DB_SECRET: randomBytes(32).toString("hex"),
  MW_SITE_URL: "http://localhost:3200",
});

describe("filesConfig()", () => {
  it("with all five settings: the client, the keys, the secret and the return address from our own setting", () => {
    const env = full();
    const config = filesConfig(env);
    expect(config).toMatchObject({
      clientId: env.FILES_GOOGLE_CLIENT_ID,
      clientSecret: env.FILES_GOOGLE_CLIENT_SECRET,
      dbSecret: env.FILES_DB_SECRET,
      siteUrl: "http://localhost:3200",
      redirectUri: "http://localhost:3200/api/storage/google/callback",
    });
    expect(config?.keys.map((k) => k.id)).toEqual(["k1"]);
    expect(CALLBACK_PATH).toBe("/api/storage/google/callback");
  });

  it.each(["FILES_GOOGLE_CLIENT_ID", "FILES_GOOGLE_CLIENT_SECRET", "FILES_KEYS", "FILES_DB_SECRET", "MW_SITE_URL"] as const)(
    "without %s, or with it empty: null",
    (name) => {
      const rest: Record<string, string> = { ...full() };
      delete rest[name];
      expect(filesConfig(rest)).toBeNull();
      expect(filesConfig({ ...rest, [name]: "" })).toBeNull();
      expect(filesConfig({ ...rest, [name]: "   " })).toBeNull();
    },
  );

  it.each([
    ["a key set that is none", { FILES_KEYS: "k1:short" }],
    ["a secret that is not 64 hex characters", { FILES_DB_SECRET: "abc" }],
    ["a secret in capitals", { FILES_DB_SECRET: "AB".repeat(32) }],
    ["a site address with a path", { MW_SITE_URL: "http://localhost:3200/app" }],
  ])("%s: null", (_what, change) => expect(filesConfig({ ...full(), ...change })).toBeNull());

  it("nothing set at all: null", () => expect(filesConfig({})).toBeNull());
});

describe("the timer's password", () => {
  it("is derived from the secret: 64 hex characters, the same each time, another for another secret, and never the secret", () => {
    const a = filesConfig(full())!;
    const b = filesConfig(full())!;
    expect(timerPassword(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(timerPassword(a)).toBe(timerPassword(a));
    expect(timerPassword(a)).not.toBe(timerPassword(b));
    expect(timerPassword(a)).not.toBe(a.dbSecret);
  });
});
