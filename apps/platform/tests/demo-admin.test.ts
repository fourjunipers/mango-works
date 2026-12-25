// The demo's platform admin (scripts/demo/admin.ts): a password of its own, or
// no admin at all.
import { describe, expect, it } from "vitest";
import { adminPassword, seedPlatformAdmin } from "../scripts/demo/admin.ts";

const DEMO = "the-shared-password";
const OWN = "sixteen-or-more!";

describe("adminPassword", () => {
  it("is DEMO_ADMIN_PASSWORD, 16 characters at least and not the shared one", () => {
    expect(adminPassword(OWN, DEMO)).toEqual({ password: OWN });
    expect(OWN).toHaveLength(16);
    expect(adminPassword(OWN.slice(1), DEMO)).toHaveProperty("problem");
    expect(adminPassword(DEMO, DEMO)).toHaveProperty("problem");
  });

  it("not set, or set to nothing: no admin", () => {
    expect(adminPassword(undefined, DEMO)).toEqual({ password: null });
    expect(adminPassword("", DEMO)).toEqual({ password: null });
  });
});

describe("seedPlatformAdmin", () => {
  /** A sign-in server and platform_admins, and what the seed did to them. */
  function world(existing: string | undefined) {
    const did: unknown[] = [];
    return {
      did,
      using: {
        existing,
        putUser: async (password: string, id: string | undefined) => {
          did.push(["user", password, id]);
          return id ?? "new-id";
        },
        allow: async (id: string) => void did.push(["admin", id]),
        remove: async (id: string) => void did.push(["no admin", id]),
      },
    };
  }

  it("makes the account with its own password", async () => {
    const { did, using } = world(undefined);
    expect(await seedPlatformAdmin(OWN, using)).toBe(true);
    expect(did).toEqual([["user", OWN, undefined], ["admin", "new-id"]]);
  });

  it("sets that password on an account that is there already", async () => {
    const { did, using } = world("old-id");
    expect(await seedPlatformAdmin(OWN, using)).toBe(true);
    expect(did).toEqual([["user", OWN, "old-id"], ["admin", "old-id"]]);
  });

  it("without a password makes none, and takes an old one off the admins", async () => {
    const none = world(undefined);
    expect(await seedPlatformAdmin(null, none.using)).toBe(false);
    expect(none.did).toEqual([]);
    const old = world("old-id");
    expect(await seedPlatformAdmin(null, old.using)).toBe(false);
    expect(old.did).toEqual([["no admin", "old-id"]]);
  });
});
