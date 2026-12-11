/**
 * removeAdminRole() (requireAdmin's removal, step 4.4): with the switch off
 * it is today's service-client path exactly; with it on, it goes through the
 * helper's syncAdminRole(id, false), i.e. platform_private.sync_admin_role()
 * as Better Auth's login role (the service client has no Neon side until
 * stage 5), and the service client is not touched.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  updates: [] as { role: string; id: string }[],
  members: 0,
  synced: [] as [string, boolean][],
  adminClients: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("@mango/db/auth/server", () => ({
  syncAdminRole: async (id: string, listed: boolean) => {
    state.synced.push([id, listed]);
  },
}));
vi.mock("@mango/db/admin", () => ({
  createAdminClient: () => {
    state.adminClients++;
    return {
      from: (table: string) =>
        table === "shop_members"
          ? { select: () => ({ eq: async () => ({ count: state.members }) }) }
          : {
              update: ({ role }: { role: string }) => ({
                eq: async (_: string, id: string) => {
                  state.updates.push({ role, id });
                  return { error: null };
                },
              }),
            },
    };
  },
}));

const { removeAdminRole } = await import("./sync-role");

beforeEach(() => {
  state.updates = [];
  state.members = 0;
  state.synced = [];
  state.adminClients = 0;
  vi.unstubAllEnvs();
});

describe("removeAdminRole", () => {
  it("switch off: the service client, to customer (no shop) or vendor_staff (a shop), as today", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    await removeAdminRole("u1");
    state.members = 1;
    await removeAdminRole("u2");
    expect(state.updates).toEqual([
      { role: "customer", id: "u1" },
      { role: "vendor_staff", id: "u2" },
    ]);
    expect(state.synced).toEqual([]);
  });

  it("switch on: sync_admin_role(id, false) through the helper; the service client is not used", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    await removeAdminRole("u3");
    expect(state.synced).toEqual([["u3", false]]);
    expect(state.adminClients).toBe(0);
    expect(state.updates).toEqual([]);
  });
});
