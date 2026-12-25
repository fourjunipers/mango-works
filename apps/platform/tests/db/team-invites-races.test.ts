/**
 * Team invites 1: the races (supabase/migrations/*_platform_team_invitations.sql).
 * Each outcome is FORCED: one session is held at a gate with its work done
 * and not committed, the other is seen waiting for its lock, then the gate
 * opens. No pg_sleep, and nothing judged from a random run.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sql,
  sqlBackground,
  sqlValue,
  stillHolding,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  accept,
  acceptSql,
  actingAs,
  answers,
  join,
  linkFrom,
  membershipOf,
  roleIn,
  rowOf,
  stateOf,
} from "./team-invites";

vi.setConfig(GATE_TIMEOUTS);

const tag = randomBytes(4).toString("hex");
let shop: TestTenant;
const people: TestUser[] = [];
let count = 0;

async function person(label: string): Promise<TestUser> {
  const user = await createUser(`invr-${label}`);
  people.push(user);
  return user;
}

beforeAll(async () => {
  shop = await createTenant(`inv-race-${tag}`);
}, 180_000);

afterAll(async () => {
  await deleteTenant(shop);
  for (const user of people) await deleteUser(user);
}, 180_000);

type Script = { as?: string; run: (marker: string) => string };

/**
 * `first` does its work and stops at a gate, its locks held; `second` is
 * seen waiting for a lock; the gate opens (after `meanwhile`, if any) and
 * both finish. `after` runs in the first session between gate and commit.
 */
async function forced(first: Script & { after?: string }, second: Script) {
  const n = ++count;
  const gate = await closedGate();
  const at = `inv-gate-${tag}-${n}`;
  const waits = `inv-second-${tag}-${n}`;
  const a = sqlBackground(
    [
      "begin;",
      first.as ? actingAs(first.as) : "",
      first.run(`inv-first-${tag}-${n}`),
      "reset role;",
      gate.wait(at),
      first.after ?? "",
      "commit;",
    ].join("\n"),
  );
  await holding(at, a);
  const b = sqlBackground(
    ["begin;", second.as ? actingAs(second.as) : "", second.run(waits), "commit;"].join("\n"),
  );
  try {
    await seenWaitingForLock(waits);
  } finally {
    await gate.open();
  }
  const [one, two] = await Promise.all([a, b]);
  return {
    first: { failed: one.failed, answer: answers(one.out)[0] },
    second: { failed: two.failed, answer: answers(two.out)[0] },
  };
}

const make = (role = "staff", replaces?: string) => (marker: string) =>
  // The answer without its token: it is printed.
  `select platform.create_team_invitation('${shop.id}', '${role}', null, ${replaces ? `'${replaces}'` : "null"}) - 'token' /* ${marker} */;`;
const withdrawing = (id: string) => (marker: string) =>
  `select platform.withdraw_team_invitation('${id}') /* ${marker} */;`;
const members = () =>
  Number(sqlValue(`select count(*) from platform.memberships where tenant_id = '${shop.id}';`));
const settle = () =>
  sqlValue(
    `update platform.team_invitations set withdrawn_at = clock_timestamp(), withdrawn_by = created_by, note = null
     where tenant_id = '${shop.id}' and accepted_at is null and withdrawn_at is null;`,
  );

// So that a test that fails half-way leaves the next one its 20 places.
beforeEach(() => {
  settle();
});

describe("two at one link", () => {
  it("two people at the same moment: exactly one joins, the other is told it was used", async () => {
    const [a, b] = [await person("a"), await person("b")];
    const link = await linkFrom(shop.members.owner, shop.id, "driver");
    const before = members();
    const { first, second } = await forced(
      { as: a.id, run: (m) => acceptSql(link, a.id, m) },
      { as: b.id, run: (m) => acceptSql(link, b.id, m) },
    );
    expect([first.failed, second.failed]).toEqual(["", ""]);
    expect(first.answer).toMatchObject({ state: "joined", role: "driver" });
    expect(second.answer).toEqual({ state: "used" });
    expect(members() - before).toBe(1);
    expect([roleIn(shop.id, a.id), roleIn(shop.id, b.id)]).toEqual(["driver", "none"]);
  });

  it("the first gives up: the second, who waited, joins", async () => {
    const [a, b] = [await person("c"), await person("d")];
    const link = await linkFrom(shop.members.owner, shop.id);
    const { second } = await forced(
      { as: a.id, run: (m) => acceptSql(link, a.id, m), after: "rollback; begin;" },
      { as: b.id, run: (m) => acceptSql(link, b.id, m) },
    );
    expect(second.failed).toBe("");
    expect(second.answer).toMatchObject({ state: "joined" });
    expect([roleIn(shop.id, a.id), roleIn(shop.id, b.id)]).toEqual(["none", "staff"]);
  });

  it("one person twice: joined once, and the second tap answers already_member", async () => {
    const a = await person("twice");
    const link = await linkFrom(shop.members.owner, shop.id);
    const { first, second } = await forced(
      { as: a.id, run: (m) => acceptSql(link, a.id, m) },
      { as: a.id, run: (m) => acceptSql(link, a.id, m) },
    );
    expect([first.failed, second.failed]).toEqual(["", ""]);
    expect(first.answer).toMatchObject({ state: "joined" });
    expect(second.answer).toMatchObject({ state: "already_member", slug: shop.slug });
    expect(roleIn(shop.id, a.id)).toBe("staff");
  });

  it("one person with two links: the first is used, the second stays open", async () => {
    const a = await person("both");
    const one = await linkFrom(shop.members.owner, shop.id, "driver");
    const two = await linkFrom(shop.members.owner, shop.id, "manager");
    const { second } = await forced(
      { as: a.id, run: (m) => acceptSql(one, a.id, m) },
      { as: a.id, run: (m) => acceptSql(two, a.id, m) },
    );
    expect(second.answer).toMatchObject({ state: "already_member" });
    expect([roleIn(shop.id, a.id), stateOf(two.id)]).toEqual(["driver", "open"]);
    settle();
  });
});

describe("the 20th link", () => {
  it("two people make it at once: one gets it, the other limit_reached", async () => {
    settle();
    for (let i = 0; i < 19; i++) await linkFrom(shop.members.owner, shop.id, "driver");
    const { first, second } = await forced(
      { as: shop.members.owner.id, run: make() },
      { as: shop.members.manager.id, run: make() },
    );
    expect(first.answer).toMatchObject({ ok: true });
    expect(second.answer).toEqual({ ok: false, reason: "limit_reached" });
    expect(
      sqlValue(
        `select count(*) from platform.team_invitations where tenant_id = '${shop.id}' and accepted_at is null and withdrawn_at is null;`,
      ),
    ).toBe("20");
    settle();
  }, 120_000);
});

describe("withdrawing or replacing against joining", () => {
  it("withdrawn first: the person who waited joins nothing", async () => {
    const a = await person("wfirst");
    const link = await linkFrom(shop.members.owner, shop.id);
    const { first, second } = await forced(
      { as: shop.members.owner.id, run: withdrawing(link.id) },
      { as: a.id, run: (m) => acceptSql(link, a.id, m) },
    );
    expect(first.answer).toEqual({ ok: true });
    expect(second.answer).toEqual({ state: "withdrawn" });
    expect(roleIn(shop.id, a.id)).toBe("none");
  });

  it("joined first: the withdrawal that waited says it was used, and by whom", async () => {
    const a = await person("jfirst");
    const link = await linkFrom(shop.members.owner, shop.id);
    const { second } = await forced(
      { as: a.id, run: (m) => acceptSql(link, a.id, m) },
      { as: shop.members.owner.id, run: withdrawing(link.id) },
    );
    expect(second.answer).toEqual({ ok: false, reason: "used", used_by: "Test invr-jfirst" });
    expect(rowOf(link.id)).toBe("staff|true|false|-");
  });

  it("joined first: the replacement that waited makes no new link", async () => {
    const a = await person("rfirst");
    const link = await linkFrom(shop.members.owner, shop.id);
    const made = () =>
      sqlValue(`select count(*) from platform.team_invitations where tenant_id = '${shop.id}';`);
    const before = made();
    const { second } = await forced(
      { as: a.id, run: (m) => acceptSql(link, a.id, m) },
      { as: shop.members.owner.id, run: make("staff", link.id) },
    );
    expect(second.answer).toEqual({ ok: false, reason: "replaced_not_open", state: "used" });
    expect(made()).toBe(before);
  });

  it("replaced first: the person who waited joins nothing by the old link", async () => {
    const a = await person("rsecond");
    const link = await linkFrom(shop.members.owner, shop.id);
    const { second } = await forced(
      { as: shop.members.owner.id, run: make("staff", link.id) },
      { as: a.id, run: (m) => acceptSql(link, a.id, m) },
    );
    expect(second.answer).toEqual({ state: "withdrawn" });
    expect(roleIn(shop.id, a.id)).toBe("none");
    settle();
  });
});

describe("the caller's own role changes while they wait", () => {
  for (const [what, change] of [
    ["demoted", (id: string) => `select platform.set_member_role('${id}', 'staff');`],
    ["removed", (id: string) => `select platform.remove_member('${id}');`],
  ] as const)
    it(`a manager ${what} while their new link and their withdrawal wait: neither happens`, async () => {
      const manager = await person(`w${what}`);
      const id = await join(shop, manager, "manager");
      const { second } = await forced(
        { as: shop.members.owner.id, run: () => change(id) },
        { as: manager.id, run: make() },
      );
      expect(second.answer).toEqual({ ok: false, reason: "not_allowed" });

      const again = await person(`x${what}`);
      const againId = await join(shop, again, "manager");
      const link = await linkFrom(shop.members.owner, shop.id);
      const withdrawal = await forced(
        { as: shop.members.owner.id, run: () => change(againId) },
        { as: again.id, run: withdrawing(link.id) },
      );
      expect(withdrawal.second.answer).toEqual({ ok: false, reason: "not_found" });
      expect(stateOf(link.id)).toBe("open");
      settle();
    });

  it("an owner made a manager while their link for a manager waits: role_not_allowed", async () => {
    const owner = await person("stepsdown");
    const id = await join(shop, owner, "owner");
    const { second } = await forced(
      {
        as: shop.members.owner.id,
        run: () => `select platform.set_member_role('${id}', 'manager');`,
      },
      { as: owner.id, run: make("manager") },
    );
    expect(second.answer).toEqual({ ok: false, reason: "role_not_allowed" });
  });
});

describe("the inviter changes while somebody joins", () => {
  for (const [what, change] of [
    ["demoted", (id: string) => `select platform.set_member_role('${id}', 'staff');`],
    ["removed", (id: string) => `select platform.remove_member('${id}');`],
  ] as const) {
    it(`${what} first: the link is dead for the person who waited`, async () => {
      const manager = await person(`m${what}`);
      const a = await person(`j${what}`);
      const id = await join(shop, manager, "manager");
      const link = await linkFrom(manager, shop.id);
      const { second } = await forced(
        { as: shop.members.owner.id, run: () => change(id) },
        { as: a.id, run: (m) => acceptSql(link, a.id, m) },
      );
      expect(second.failed).toBe("");
      expect(second.answer).toEqual({ state: "dead" });
      expect(roleIn(shop.id, a.id)).toBe("none");
    });

    it(`${what} second: the person joined, and the change waited for them`, async () => {
      const manager = await person(`n${what}`);
      const a = await person(`k${what}`);
      const id = await join(shop, manager, "manager");
      const link = await linkFrom(manager, shop.id);
      const { first, second } = await forced(
        { as: a.id, run: (m) => acceptSql(link, a.id, m) },
        { as: shop.members.owner.id, run: (m) => change(id).replace(";", ` /* ${m} */;`) },
      );
      expect([first.failed, second.failed]).toEqual(["", ""]);
      expect(first.answer).toMatchObject({ state: "joined" });
      expect(roleIn(shop.id, manager.id)).toBe(what === "demoted" ? "staff" : "none");
    });
  }
});

describe("a removal that began first and came second", () => {
  it("is still 'since' the link: the removed person can't come back by it, though the removal's time is earlier", async () => {
    const who = await person("began");
    const id = await join(shop, who, "staff");
    const gate = await closedGate();
    const marker = `inv-began-${tag}`;
    // Its transaction, and so its audit line's time, begins now; its lock
    // is asked for only after the link is made and committed.
    const removal = sqlBackground(
      [
        "begin;",
        "select now();",
        gate.wait(marker),
        actingAs(shop.members.owner.id),
        `select platform.remove_member('${id}');`,
        "commit;",
      ].join("\n"),
    );
    await holding(marker, removal);
    const link = await linkFrom(shop.members.owner, shop.id);
    await gate.open();
    expect((await removal).failed).toBe("");
    // The trap is really there: the times say "before", the ids "after".
    expect(
      sqlValue(`
        select (d.at < c.at)::text || ' ' || (d.id > c.id)::text
        from platform.audit_events d, platform.audit_events c
        where d.entity = 'memberships' and d.action = 'delete' and d.entity_id = '${id}'
          and c.entity = 'team_invitations' and c.action = 'created' and c.entity_id = '${link.id}';`),
    ).toBe("true true");
    expect(await accept(who, link)).toEqual({ state: "dead" });
    expect(roleIn(shop.id, who.id)).toBe("none");
    settle();
  });
});

describe("who is refused is refused before any lock", () => {
  it("with the shop's row held by somebody else, each of these answers at once", async () => {
    const stranger = await person("nolock");
    const high = await linkFrom(shop.members.owner, shop.id, "manager");
    const gate = await closedGate();
    const marker = `inv-nolock-${tag}`;
    const holder = sqlBackground(
      [
        "begin;",
        `select 1 from platform.tenants where id = '${shop.id}' for no key update;`,
        `select 1 from platform.team_invitations where id = '${high.id}' for no key update;`,
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, holder);
    const { owner, manager, staff } = shop.members;
    const link = { id: "00000000-0000-4000-8000-000000000000", token: high.token };
    for (const [what, who, statement, answer] of [
      ["a stranger's link", stranger.id, make()("n1"), { ok: false, reason: "not_allowed" }],
      ["a staff member's link", staff.id, make()("n2"), { ok: false, reason: "not_allowed" }],
      ["a manager's link for a manager", manager.id, make("manager")("n3"), { ok: false, reason: "role_not_allowed" }],
      ["an owner's link for an owner", owner.id, make("owner")("n4"), { ok: false, reason: "role_not_allowed" }],
      ["a stranger withdrawing", stranger.id, withdrawing(high.id)("n5"), { ok: false, reason: "not_found" }],
      ["a manager withdrawing a manager's", manager.id, withdrawing(high.id)("n6"), { ok: false, reason: "role_not_allowed" }],
      ["another link's id", stranger.id, acceptSql({ ...high, ...link }, stranger.id, "n7"), { state: "changed" }],
      ["another account's id", stranger.id, acceptSql(high, staff.id, "n8"), { state: "changed" }],
    ] as const) {
      const { out, failed } = await sqlBackground(
        ["begin;", "set local lock_timeout = '1s';", actingAs(who), statement, "commit;"].join("\n"),
      );
      expect(failed, what).toBe("");
      expect(answers(out)[0], what).toEqual(answer);
      await stillHolding(marker);
    }
    await gate.open();
    expect((await holder).failed).toBe("");
    settle();
  });
});

describe("somebody puts the person on the team meanwhile, without the shop's row", () => {
  it("the join waits for that, then answers already_member; their role is the one given, the link is not spent", async () => {
    const a = await person("direct");
    const link = await linkFrom(shop.members.owner, shop.id, "manager");
    const { first, second } = await forced(
      {
        run: () =>
          `insert into platform.memberships (tenant_id, user_id, role) values ('${shop.id}', '${a.id}', 'driver');`,
      },
      { as: a.id, run: (m) => acceptSql(link, a.id, m) },
    );
    expect([first.failed, second.failed]).toEqual(["", ""]);
    expect(second.answer).toMatchObject({ state: "already_member", slug: shop.slug });
    expect([roleIn(shop.id, a.id), stateOf(link.id)]).toEqual(["driver", "open"]);
    settle();
  });
});

describe("a person disabled while they join", () => {
  it("the disable holds their rows: the join waits, is refused with user_disabled, and the link stays open", async () => {
    const a = await person("off");
    const link = await linkFrom(shop.members.owner, shop.id);
    const { first, second } = await forced(
      { run: () => `select platform_private.disable_user('${a.id}');` },
      { as: a.id, run: (m) => acceptSql(link, a.id, m) },
    );
    expect(first.failed).toBe("");
    expect(second.failed).toContain("user_disabled");
    expect(second.failed.includes(link.token)).toBe(false);
    expect([roleIn(shop.id, a.id), stateOf(link.id)]).toEqual(["none", "open"]);
    settle();
  });

  it("an owner disabled while somebody joins: the lock does not wait at the shop's row and holds at once, the shop is kept; the join is done; sent again, the membership goes", async () => {
    const owner = await person("goes");
    await join(shop, owner, "owner");
    const a = await person("stays");
    const link = await linkFrom(shop.members.owner, shop.id);
    const gate = await closedGate();
    const marker = `inv-owner-${tag}`;
    const joining = sqlBackground(
      [
        "begin;",
        actingAs(a.id),
        acceptSql(link, a.id, `inv-joins-${tag}`),
        "reset role;",
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, joining);
    const disable = await sqlBackground(`select platform_private.disable_user('${owner.id}');`);
    expect(disable.failed).toBe("");
    expect(answers(disable.out)[0]).toEqual({ ok: true, last_owner: [], kept: [shop.id], market_shops: [] });
    await gate.open();
    expect((await joining).failed).toBe("");
    expect([roleIn(shop.id, a.id), roleIn(shop.id, owner.id)]).toEqual(["staff", "owner"]);
    // Sent again, it goes through.
    expect(sql(`select platform_private.disable_user('${owner.id}');`).failed).toBe("");
    expect(membershipOf(shop.id, owner.id)).toBe("");
  });
});

describe("time passes while a call waits", () => {
  it("a link that runs out during the wait is expired: the clock is read once the locks are held", async () => {
    const a = await person("clock");
    const link = await linkFrom(shop.members.owner, shop.id);
    const { first, second } = await forced(
      {
        run: () => `select 1 from platform.tenants where id = '${shop.id}' for no key update;`,
        // The end is this instant: after the waiting call began, before it goes on.
        after: `update platform.team_invitations
          set created_at = created_at - interval '1 day', expires_at = clock_timestamp()
          where id = '${link.id}';`,
      },
      { as: a.id, run: (m) => acceptSql(link, a.id, m) },
    );
    expect(first.failed).toBe("");
    expect(second.answer).toEqual({ state: "expired" });
    expect(roleIn(shop.id, a.id)).toBe("none");
  });

  it("a link made after a wait begins its days when the wait is over, not when the call came", async () => {
    const { first, second } = await forced(
      {
        run: () => `select 1 from platform.tenants where id = '${shop.id}' for no key update;`,
        after: "select json_build_object('let_go', clock_timestamp());",
      },
      { as: shop.members.owner.id, run: make() },
    );
    expect(
      sqlValue(
        `select (created_at >= timestamptz '${first.answer.let_go}')::text from platform.team_invitations
         where id = '${second.answer.invitation_id}';`,
      ),
    ).toBe("true");
    settle();
  });

  it("each of the three writers gives up after 6 seconds with 55P03, nothing changed and no secret in the error", async () => {
    const a = await person("sixsec");
    const link = await linkFrom(shop.members.owner, shop.id);
    const gate = await closedGate();
    const marker = `inv-six-${tag}`;
    const holder = sqlBackground(
      [
        "begin;",
        `select 1 from platform.tenants where id = '${shop.id}' for no key update;`,
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, holder);
    const began = Date.now();
    const tried = await Promise.all(
      (
        [
          [a.id, acceptSql(link, a.id, "six-a")],
          [shop.members.owner.id, make()("six-b")],
          [shop.members.owner.id, withdrawing(link.id)("six-c")],
        ] as const
      ).map(([who, statement]) =>
        sqlBackground(
          ["\\set VERBOSITY verbose", "begin;", actingAs(who), statement, "commit;"].join("\n"),
        ),
      ),
    );
    const took = Date.now() - began;
    await gate.open();
    expect((await holder).failed).toBe("");
    for (const { failed } of tried) {
      expect(failed.includes("55P03")).toBe(true);
      expect(failed.includes(link.token)).toBe(false);
    }
    expect(took).toBeGreaterThan(5_900);
    expect([roleIn(shop.id, a.id), stateOf(link.id)]).toEqual(["none", "open"]);
    settle();
  });
});
