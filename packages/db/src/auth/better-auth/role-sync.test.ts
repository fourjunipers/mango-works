/**
 * Moto Mangos' admin role at sign-in (step 4.4; role-sync.ts): the
 * session-create after-hook asks the app whether the user's email is listed
 * (ADMIN_EMAILS, isAdminEmail() in the app) and hands that to
 * platform_private.sync_admin_role(), which decides with Better Auth's own
 * verified flag. It never fails a sign-in: a failure is logged with the
 * error's code only, never the email.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { adminRoleSyncHook, syncAdminRoleNow } from "./role-sync";

type Call = { text: string; values: unknown[] };

/** A pool that answers the email read and records the sync call. */
function fakePool(options: { email?: string | null; syncError?: unknown; readError?: unknown } = {}) {
  const calls: Call[] = [];
  const pool = {
    query: vi.fn(async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      if (text.includes("better_auth")) {
        if (options.readError) throw options.readError;
        return { rows: options.email === undefined ? [] : [{ email: options.email }] };
      }
      if (options.syncError) throw options.syncError;
      return { rows: [] };
    }),
  };
  return { pool, calls };
}

const syncCalls = (calls: Call[]) =>
  calls.filter((c) => c.text.includes("sync_admin_role")).map((c) => c.values);

afterEach(() => vi.restoreAllMocks());

describe("the after-hook", () => {
  it("a listed email: sync_admin_role(id, true)", async () => {
    const { pool, calls } = fakePool({ email: "boss@moto.test" });
    const isListed = vi.fn((email: string | null) => email === "boss@moto.test");
    await adminRoleSyncHook(pool as never, isListed)({ userId: "u-1" });
    expect(isListed).toHaveBeenCalledWith("boss@moto.test");
    expect(syncCalls(calls)).toEqual([["u-1", true]]);
  });

  it("an email not listed: sync_admin_role(id, false)", async () => {
    const { pool, calls } = fakePool({ email: "rider@moto.test" });
    await adminRoleSyncHook(pool as never, () => false)({ userId: "u-2" });
    expect(syncCalls(calls)).toEqual([["u-2", false]]);
  });

  it("the email is read from Better Auth's user row by id, through the same pool", async () => {
    const { pool, calls } = fakePool({ email: "a@moto.test" });
    await adminRoleSyncHook(pool as never, () => false)({ userId: "u-3" });
    expect(calls[0].text).toMatch(/from better_auth\."user"/);
    expect(calls[0].values).toEqual(["u-3"]);
  });

  it("never fails the sign-in when the function throws: one log line with the code, never the email", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = Object.assign(new Error("lock timeout on boss@moto.test's profile"), { code: "55P03" });
    const { pool } = fakePool({ email: "boss@moto.test", syncError: error });
    await expect(
      adminRoleSyncHook(pool as never, () => true)({ userId: "u-4" }),
    ).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    const line = log.mock.calls[0].map(String).join(" ");
    expect(line).toContain("55P03");
    expect(line).not.toContain("boss@moto.test");
    expect(line).not.toContain("lock timeout");
  });

  it("never fails the sign-in when the read or the app's check throws, nor for an error with no code", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { pool: readFails } = fakePool({ readError: new Error("boss@moto.test") });
    await expect(adminRoleSyncHook(readFails as never, () => true)({ userId: "u-5" })).resolves.toBeUndefined();
    const { pool } = fakePool({ email: "boss@moto.test" });
    await expect(
      adminRoleSyncHook(pool as never, () => {
        throw new Error("boss@moto.test");
      })({ userId: "u-6" }),
    ).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(2);
    for (const call of log.mock.calls) {
      const line = call.map(String).join(" ");
      expect(line).toContain("unknown");
      expect(line).not.toContain("boss@moto.test");
    }
  });

  it("no Better Auth row (the user is gone): asks the app about a null email", async () => {
    const { pool, calls } = fakePool();
    const isListed = vi.fn(() => false);
    await adminRoleSyncHook(pool as never, isListed)({ userId: "u-7" });
    expect(isListed).toHaveBeenCalledWith(null);
    expect(syncCalls(calls)).toEqual([["u-7", false]]);
  });
});

describe("syncAdminRoleNow (requireAdmin's removal, the switch on)", () => {
  it("calls sync_admin_role(id, listed) and throws what the database throws", async () => {
    const { pool, calls } = fakePool();
    await syncAdminRoleNow(pool as never, "u-8", false);
    expect(syncCalls(calls)).toEqual([["u-8", false]]);
    const failing = fakePool({ syncError: Object.assign(new Error("x"), { code: "42501" }) });
    await expect(syncAdminRoleNow(failing.pool as never, "u-9", false)).rejects.toMatchObject({ code: "42501" });
  });
});
