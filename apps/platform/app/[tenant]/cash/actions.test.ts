import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CloseRequest } from "@/lib/cash-close";
import type { Role } from "@/lib/roles";

/**
 * Who the Cash page's server actions let through, whatever the browser
 * sent: the role is checked before the database is asked anything about the
 * drawer (the cash functions check it again). The session module is the real
 * one; only the signed-in user and the database client are stand-ins.
 */
const state = vi.hoisted(() => ({
  role: "staff" as string,
  /** The shop the signed-in user is a member of. */
  slug: "bsr",
  asked: [] as string[],
}));

vi.mock("@mango/db/auth/server", () => ({
  getSessionUser: async () => ({ id: "u1", email: "u1@example.com" }),
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      if (table !== "memberships") state.asked.push(table);
      const rows = [
        {
          id: "m1",
          role: state.role,
          tenant: {
            id: `t-${state.slug}`,
            name: "Shop",
            slug: state.slug,
            distance_unit: "km",
            locations: [{ timezone: "Asia/Bangkok", is_default: true }],
          },
        },
      ];
      return {
        select: () => ({ eq: async () => ({ data: rows, error: null }) }),
      };
    },
    rpc: async (fn: string) => {
      state.asked.push(fn);
      return { data: { ok: false, reason: "from_the_database" }, error: null };
    },
  }),
}));

const { closeDay, recordCashEntry, reopenDay, voidCashEntry } =
  await import("./actions");

const actions: Record<
  string,
  { roles: Role[]; run: () => Promise<{ ok: boolean }> }
> = {
  "cash paid out": {
    roles: ["owner", "manager", "staff"],
    run: () =>
      recordCashEntry("bsr", {
        kind: "expense",
        request: { location_id: "l" },
      }),
  },
  "collect cash": {
    roles: ["owner", "manager", "staff"],
    run: () =>
      recordCashEntry("bsr", {
        kind: "collection",
        request: { location_id: "l" },
        asked: false,
        shown: [],
      }),
  },
  "close the day": {
    roles: ["owner", "manager", "staff"],
    run: () =>
      closeDay("bsr", { location_id: "l", note: null } as CloseRequest),
  },
  "void cash paid out": {
    roles: ["owner", "manager"],
    run: () => voidCashEntry("bsr", "expense", "e", "Wrong"),
  },
  "void cash collected": {
    roles: ["owner", "manager"],
    run: () => voidCashEntry("bsr", "collection", "k", "Wrong"),
  },
  "reopen the day": {
    roles: ["owner", "manager"],
    run: () => reopenDay("bsr", "c", "Recount"),
  },
};

beforeEach(() => {
  state.role = "staff";
  state.slug = "bsr";
  state.asked = [];
});

describe.each(Object.entries(actions))("%s", (_, { roles, run }) => {
  it.each(["mechanic", "driver"])(
    "a %s is refused before anything is read",
    async (role) => {
      state.role = role;
      expect(await run()).toEqual({ ok: false, reason: "not_allowed" });
      expect(state.asked).toEqual([]);
    },
  );

  it("another shop's owner finds no such shop, and nothing is read", async () => {
    state.role = "owner";
    state.slug = "other";
    await expect(run()).rejects.toMatchObject({
      digest: expect.stringContaining("404"),
    });
    expect(state.asked).toEqual([]);
  });

  it("owner, manager and staff: as the database has it", async () => {
    for (const role of ["owner", "manager", "staff"] as const) {
      state.role = role;
      state.asked = [];
      const answer = await run();
      if (roles.includes(role)) {
        expect(state.asked, role).not.toEqual([]);
      } else {
        expect(answer, role).toEqual({ ok: false, reason: "not_allowed" });
        expect(state.asked, role).toEqual([]);
      }
    }
  });
});
