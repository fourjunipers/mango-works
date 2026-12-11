/**
 * Passwords (step 4.3; Mark, 11 Dec 2026): a hash of bcrypt's shape is
 * checked by bcryptjs (passwords copied from Supabase), anything else by
 * Better Auth's scrypt; a malformed `$2` hash is refused, never thrown; new
 * passwords are always scrypt.
 */
import { hashPassword } from "better-auth/crypto";
import { describe, expect, it, vi } from "vitest";
import { GOTRUE_HASH, GOTRUE_PASSWORD } from "./gotrue-hash.fixture";
import { BCRYPT_HASH, passwordOptions, verifyStoredPassword } from "./password";

describe("a bcrypt hash made by Supabase's GoTrue (a password copied from Supabase)", () => {
  it("has bcrypt's shape", () => {
    expect(GOTRUE_HASH).toMatch(BCRYPT_HASH);
  });

  it("checks with the right password, and not with a wrong one", async () => {
    expect(await verifyStoredPassword({ hash: GOTRUE_HASH, password: GOTRUE_PASSWORD })).toBe(true);
    expect(await verifyStoredPassword({ hash: GOTRUE_HASH, password: `${GOTRUE_PASSWORD}!` })).toBe(false);
    expect(await verifyStoredPassword({ hash: GOTRUE_HASH, password: "" })).toBe(false);
  });
});

describe("Better Auth's own scrypt", () => {
  it("a hash Better Auth made still checks, and a wrong password does not", async () => {
    const hash = await hashPassword("a scrypt password");
    expect(hash.startsWith("$2")).toBe(false);
    expect(await verifyStoredPassword({ hash, password: "a scrypt password" })).toBe(true);
    expect(await verifyStoredPassword({ hash, password: "another" })).toBe(false);
  });

  it("new and changed passwords are hashed with scrypt, never bcrypt", async () => {
    const hash = await passwordOptions.hash("new password");
    expect(BCRYPT_HASH.test(hash)).toBe(false);
    expect(hash.startsWith("$2")).toBe(false);
  });
});

describe("a malformed $2 hash", () => {
  const malformed = [
    "$2a$10$",
    "$2a$10$tooshort",
    "$2x$10$" + "a".repeat(53),
    "$2a$1$" + "a".repeat(54),
    "$2a$10$" + "a".repeat(54),
    // bcrypt's shape, but not its alphabet: bcryptjs refuses it.
    "$2a$10$" + "!".repeat(53),
    "$2",
  ];

  it("is refused (false), never thrown, and nothing is logged", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    for (const hash of malformed)
      await expect(verifyStoredPassword({ hash, password: "anything" }), hash).resolves.toBe(false);
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});
