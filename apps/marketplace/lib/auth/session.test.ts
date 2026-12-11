import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * requireAdmin: the role stored on the profile was the only thing read, and
 * it is written at sign-in. Someone taken off ADMIN_EMAILS stayed an admin
 * for as long as their session lasted.
 */

const state = vi.hoisted(() => ({
  claims: null as null | { sub: string; email?: string },
  role: "customer" as string,
  demoted: [] as string[],
  removalFails: null as null | Error,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  // No request to remember things for in a unit test.
  cache: <T>(fn: T) => fn,
}));
vi.mock("@mango/db/auth/server", () => ({
  getSessionUser: async () =>
    state.claims
      ? { id: state.claims.sub, email: state.claims.email ?? null }
      : null,
}));
vi.mock("@mango/db/server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({
        // Rows, as the query answers before exactlyOne() counts them.
        eq: async () => ({
          data: state.claims
            ? [{ id: state.claims.sub, role: state.role }]
            : [],
          error: null,
        }),
      }),
    }),
  }),
}));
vi.mock("./sync-role", () => ({
  removeAdminRole: async (id: string) => {
    state.demoted.push(id);
    if (state.removalFails) throw state.removalFails;
  },
}));

const { requireAdmin } = await import("./session");

beforeEach(() => {
  state.claims = { sub: "u1", email: "boss@example.com" };
  state.role = "admin";
  state.demoted = [];
  state.removalFails = null;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.stubEnv("ADMIN_EMAILS", "boss@example.com, second@example.com");
});

describe("requireAdmin", () => {
  it("lets in an admin whose email is still on the list", async () => {
    await expect(requireAdmin()).resolves.toMatchObject({ role: "admin" });
    expect(state.demoted).toEqual([]);
  });

  it("is a 404 for an admin taken off the list since they signed in, and the role is removed", async () => {
    vi.stubEnv("ADMIN_EMAILS", "second@example.com");
    await expect(requireAdmin()).rejects.toThrow("NOT_FOUND");
    expect(state.demoted).toEqual(["u1"]);
  });

  it("is a 404 when the list is empty or unset", async () => {
    vi.stubEnv("ADMIN_EMAILS", "");
    await expect(requireAdmin()).rejects.toThrow("NOT_FOUND");
  });

  it("is a 404 for someone on the list whose profile is not an admin", async () => {
    state.role = "customer";
    await expect(requireAdmin()).rejects.toThrow("NOT_FOUND");
    expect(state.demoted).toEqual([]);
  });

  it("sends a signed-out visitor to sign in", async () => {
    state.claims = null;
    await expect(requireAdmin()).rejects.toThrow("REDIRECT /login");
  });
});

// Step 4.4: with Better Auth the role is set at sign-in by the session hook,
// whose failure never fails the sign-in; a removal that did not happen must
// still leave a delisted admin with a 404 on every admin request.
describe("requireAdmin when the removal fails", () => {
  const failure = () => Object.assign(new Error("boss@example.com: lock timeout"), { code: "55P03" });

  it("switch off: the removal's error goes up, exactly as today", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    vi.stubEnv("ADMIN_EMAILS", "second@example.com");
    state.removalFails = failure();
    await expect(requireAdmin()).rejects.toThrow("lock timeout");
    expect(state.demoted).toEqual(["u1"]);
  });

  it("switch on: still a 404, the failure logged with its code only (never the email)", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    vi.stubEnv("ADMIN_EMAILS", "second@example.com");
    state.removalFails = failure();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(requireAdmin()).rejects.toThrow("NOT_FOUND");
    expect(state.demoted).toEqual(["u1"]);
    expect(log).toHaveBeenCalledTimes(1);
    const line = log.mock.calls[0].map(String).join(" ");
    expect(line).toContain("55P03");
    expect(line).not.toContain("boss@example.com");
  });

  it("switch on: a delisted admin's role is removed and the answer is a 404", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    vi.stubEnv("ADMIN_EMAILS", "second@example.com");
    await expect(requireAdmin()).rejects.toThrow("NOT_FOUND");
    expect(state.demoted).toEqual(["u1"]);
  });
});
