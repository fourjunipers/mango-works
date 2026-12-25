/** Team and shop settings rules, enforced by the database (SPEC › Team, settings and platform). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { atMostOne } from "@mango/db/rows";

let t: TestTenant;

beforeAll(async () => {
  t = await createTenant("team");
});

afterAll(async () => {
  await deleteTenant(t);
});

/** Puts every member back in their original role between tests. */
beforeEach(async () => {
  const service = serviceClient();
  for (const [role, member] of Object.entries(t.members)) {
    await service.from("memberships").upsert(
      {
        id: member.membershipId,
        tenant_id: t.id,
        user_id: member.id,
        role: role as keyof TestTenant["members"],
      },
      { onConflict: "id" },
    );
  }
});

async function roleOf(membershipId: string) {
  const { data } = await atMostOne(
    serviceClient().from("memberships").select("role").eq("id", membershipId),
  );
  return data?.role ?? null;
}

describe("team list", () => {
  const list = async (role: keyof TestTenant["members"]) => {
    const { data, error } = await t.members[role].db.rpc("tenant_members", {
      p_tenant_id: t.id,
    });
    expect(error).toBeNull();
    expect(data).toHaveLength(5);
    return data!;
  };

  it.each(["owner", "manager", "staff"] as const)(
    "shows every member's role, name and email to %s",
    async (role) => {
      const team = await list(role);
      expect(team.map((m) => m.role)).toEqual([
        "owner",
        "manager",
        "staff",
        "mechanic",
        "driver",
      ]);
      for (const m of team) {
        expect(m.email).toBe(t.members[m.role].email);
        expect(m.name).toBe(`Test team-${m.role}`);
      }
    },
  );

  it.each(["mechanic", "driver"] as const)(
    "shows every member's role and name, and nobody's email, to %s",
    async (role) => {
      const team = await list(role);
      for (const m of team) {
        expect(m.email).toBeNull();
        expect(m.name).toBe(`Test team-${m.role}`);
        expect(m.user_id).toBe(t.members[m.role].id);
      }
    },
  );

  it("people with no name come in an order that says nothing of their address", async () => {
    // Two with one role and no name, the later address on the lower id.
    const [low, high] = [t.members.mechanic, t.members.driver].sort((a, b) =>
      a.membershipId < b.membershipId ? -1 : 1,
    );
    const service = serviceClient();
    const set = (profiles: { id: string; name: string | null; email: string }[]) =>
      sqlValue(
        profiles
          .map(
            (p) =>
              // The account's address too: the list is sorted by it.
              `update platform.users set email = '${p.email}' where id = '${p.id}';
               update public.profiles set name = ${p.name ? `'${p.name}'` : "null"}, email = '${p.email}' where id = '${p.id}' returning id;`,
          )
          .join("\n"),
      );
    await service
      .from("memberships")
      .update({ role: "mechanic" })
      .in("id", [low.membershipId, high.membershipId]);
    set([
      { id: low.id, name: null, email: `z-${low.email}` },
      { id: high.id, name: null, email: `a-${high.email}` },
    ]);
    try {
      const last = async (role: "mechanic" | "staff") =>
        (await list(role)).slice(-2).map((m) => m.membership_id);
      expect(await last("mechanic")).toEqual([low.membershipId, high.membershipId]);
      expect(await last("staff")).toEqual([high.membershipId, low.membershipId]);
    } finally {
      set([
        { id: t.members.mechanic.id, name: "Test team-mechanic", email: t.members.mechanic.email },
        { id: t.members.driver.id, name: "Test team-driver", email: t.members.driver.email },
      ]);
    }
  });
});

describe("owners", () => {
  it("can promote staff to manager and owner", async () => {
    const db = t.members.owner.db;
    const target = t.members.staff.membershipId;
    expect(
      (
        await db.rpc("set_member_role", {
          p_membership_id: target,
          p_role: "manager",
        })
      ).error,
    ).toBeNull();
    expect(await roleOf(target)).toBe("manager");
    expect(
      (
        await db.rpc("set_member_role", {
          p_membership_id: target,
          p_role: "owner",
        })
      ).error,
    ).toBeNull();
    expect(await roleOf(target)).toBe("owner");
  });

  it("can remove a member", async () => {
    const target = t.members.driver.membershipId;
    const { error } = await t.members.owner.db.rpc("remove_member", {
      p_membership_id: target,
    });
    expect(error).toBeNull();
    expect(await roleOf(target)).toBeNull();
  });

  it("can't leave the shop without an owner", async () => {
    const db = t.members.owner.db;
    const self = t.members.owner.membershipId;
    const demote = await db.rpc("set_member_role", {
      p_membership_id: self,
      p_role: "manager",
    });
    expect(demote.error?.message).toBe("A shop needs at least one owner");
    const remove = await db.rpc("remove_member", { p_membership_id: self });
    expect(remove.error?.message).toBe("A shop needs at least one owner");
    expect(await roleOf(self)).toBe("owner");
  });

  it("can step down once there's another owner", async () => {
    const db = t.members.owner.db;
    await db.rpc("set_member_role", {
      p_membership_id: t.members.manager.membershipId,
      p_role: "owner",
    });
    const { error } = await db.rpc("set_member_role", {
      p_membership_id: t.members.owner.membershipId,
      p_role: "manager",
    });
    expect(error).toBeNull();
  });
});

describe("managers", () => {
  it("can move staff, mechanics and drivers between those roles", async () => {
    const target = t.members.staff.membershipId;
    const { error } = await t.members.manager.db.rpc("set_member_role", {
      p_membership_id: target,
      p_role: "mechanic",
    });
    expect(error).toBeNull();
    expect(await roleOf(target)).toBe("mechanic");
  });

  it("can't grant manager or owner, or touch an owner", async () => {
    const db = t.members.manager.db;
    for (const [target, role] of [
      [t.members.staff.membershipId, "manager"],
      [t.members.staff.membershipId, "owner"],
      [t.members.owner.membershipId, "staff"],
    ] as const) {
      const { error } = await db.rpc("set_member_role", {
        p_membership_id: target,
        p_role: role,
      });
      expect(error?.code).toBe("42501");
    }
    const remove = await db.rpc("remove_member", {
      p_membership_id: t.members.owner.membershipId,
    });
    expect(remove.error?.code).toBe("42501");
  });

  it("can edit shop settings", async () => {
    const { data, error } = await t.members.manager.db
      .from("tenants")
      .update({ name: "Renamed by manager", distance_unit: "mi" })
      .eq("id", t.id)
      .select("name, distance_unit");
    expect(error).toBeNull();
    expect(data).toEqual([{ name: "Renamed by manager", distance_unit: "mi" }]);
  });
});

describe("staff, mechanics and drivers", () => {
  it("can't change the team", async () => {
    for (const actor of ["staff", "mechanic", "driver"] as const) {
      const { error } = await t.members[actor].db.rpc("set_member_role", {
        p_membership_id: t.members.driver.membershipId,
        p_role: "staff",
      });
      expect(error?.code, actor).toBe("42501");
    }
  });

  it("can't edit shop settings", async () => {
    for (const actor of ["staff", "mechanic", "driver"] as const) {
      const { data } = await t.members[actor].db
        .from("tenants")
        .update({ name: `Renamed by ${actor}` })
        .eq("id", t.id)
        .select("id");
      expect(data, actor).toEqual([]);
    }
  });
});

describe("tenant rows", () => {
  it("can't be changed outside the settings columns", async () => {
    const { error } = await t.members.owner.db
      .from("tenants")
      .update({ slug: "new-slug" })
      .eq("id", t.id);
    expect(error?.code).toBe("42501");
  });

  it("reject unknown time zones and malformed codes", async () => {
    const service = serviceClient();
    // Time zones belong to locations since Phase 1a.
    const zone = await service
      .from("locations")
      .update({ timezone: "Mars/Olympus" })
      .eq("id", t.locationId);
    expect(zone.error?.message).toBe("Unknown time zone: Mars/Olympus");
    const currency = await service
      .from("tenants")
      .update({ currency: "baht" })
      .eq("id", t.id);
    expect(currency.error?.code).toBe("23514");
  });
});
