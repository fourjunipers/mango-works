/**
 * Team invites 1: one-time links into a shop's team
 * (supabase/migrations/*_platform_team_invitations.sql).
 *
 * Every refusal here is a rule of its own: who may give which role, what a
 * link says and to whom, when it stops, who it stops for, and that its
 * secret is nowhere but in the answer that made it. The races are in
 * team-invites-races.test.ts, the times in team-invites-speed.test.ts.
 *
 * No token in an expect(): see team-invites.ts.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@/lib/roles";
import {
  anonClient,
  createTenant,
  createUser,
  deleteAccount,
  deleteTenant,
  deleteUser,
  GATE_TIMEOUTS,
  closedGate,
  holding,
  NEW_STACK,
  sql,
  sqlBackground,
  sqlValue,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  accept,
  age,
  answers,
  check,
  holds,
  invite,
  join,
  linkFrom,
  list,
  membershipOf,
  remove,
  roleIn,
  rowOf,
  setRole,
  stateOf,
  withdraw,
  type Link,
} from "./team-invites";

vi.setConfig(GATE_TIMEOUTS);

const tag = randomBytes(4).toString("hex");
let shop: TestTenant;
/** Its default place is in Auckland. */
let other: TestTenant;
const people: TestUser[] = [];
const ROLES: Role[] = ["owner", "manager", "staff", "mechanic", "driver"];

/** A person on no team. */
async function person(label: string): Promise<TestUser> {
  const user = await createUser(`inv-${label}`);
  people.push(user);
  return user;
}

/** The three ways an account ends, none of them remove_member(). */
const byFunction = (name: string) => (id: string) =>
  void sqlValue(`select platform_private.${name}('${id}');`);
const AWAY: [string, (id: string) => void | Promise<void>][] = [
  ["disabled", byFunction("disable_user")],
  ["wiped", byFunction("wipe_user")],
  [
    "their account deleted",
    async (id) => {
      const { error } = await deleteAccount(id);
      expect(error).toBeNull();
    },
  ],
];

/** Settles every link of a shop, so a test starts with none open. */
const settle = (shopId: string) =>
  sqlValue(
    `update platform.team_invitations set withdrawn_at = clock_timestamp(), withdrawn_by = created_by, note = null
     where tenant_id = '${shopId}' and accepted_at is null and withdrawn_at is null;`,
  );
const linksOf = (shopId: string) =>
  sqlValue(`select count(*) from platform.team_invitations where tenant_id = '${shopId}';`);

beforeAll(async () => {
  [shop, other] = await Promise.all([
    createTenant(`inv-a-${tag}`, {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    createTenant(`inv-b-${tag}`, {
      country: "NZ",
      currency: "NZD",
      locale: "en-NZ",
      timezone: "Pacific/Auckland",
    }),
  ]);
}, 180_000);

afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(other);
  for (const user of people) await deleteUser(user);
}, 180_000);

// So that a test that fails half-way leaves the next one its 20 places.
beforeEach(() => {
  settle(shop.id);
  settle(other.id);
});

describe("who may give which role", () => {
  const MAY: Record<Role, Role[]> = {
    owner: ["manager", "staff", "mechanic", "driver"],
    manager: ["staff", "mechanic", "driver"],
    staff: [],
    mechanic: [],
    driver: [],
  };

  it("every pair: owners give all but owner, managers staff, mechanics and drivers, the others nothing; a refusal makes no row", async () => {
    for (const giver of ROLES)
      for (const role of ROLES) {
        const before = Number(linksOf(shop.id));
        const { answer } = await invite(shop.members[giver], shop.id, role);
        const may = MAY[giver].includes(role);
        expect(answer.ok, `${giver} gives ${role}`).toBe(may);
        if (!may)
          expect(answer.reason, `${giver} gives ${role}`).toBe(
            MAY[giver].length ? "role_not_allowed" : "not_allowed",
          );
        expect(Number(linksOf(shop.id)) - before, `${giver} gives ${role}`).toBe(may ? 1 : 0);
      }
    settle(shop.id);
  });

  it("can_give_role() says the same, and no for nobody, for no role and for both", () => {
    const pairs = sqlValue(`
      select string_agg(g || '>' || r, ' ' order by g, r)
      from unnest(enum_range(null::platform.platform_role)) g, unnest(enum_range(null::platform.platform_role)) r
      where platform_private.can_give_role(g, r);`);
    expect(pairs).toBe(
      "owner>manager owner>staff owner>mechanic owner>driver manager>staff manager>mechanic manager>driver",
    );
    expect(
      sqlValue(`
        select platform_private.can_give_role(null, 'staff') || ' '
          || platform_private.can_give_role('owner', null) || ' '
          || platform_private.can_give_role(null, null);`),
    ).toBe("false false false");
  });

  it("no role: refused", async () => {
    const { answer } = await invite(shop.members.owner, shop.id, null);
    expect(answer).toEqual({ ok: false, reason: "role_not_allowed" });
  });

  it("the table itself holds no owner's link, whoever writes", () => {
    const { failed } = sql(`
      insert into platform.team_invitations
        (tenant_id, role, token_hash, created_by, created_membership_id, created_at, last_day, expires_at)
      values ('${shop.id}', 'owner', decode(repeat('00', 32), 'hex'), '${shop.members.owner.id}',
        '${shop.members.owner.membershipId}', now(), current_date, now() + interval '1 day');`);
    expect(failed).toContain("team_invitations_role_check");
  });

  it("the owner of another shop, somebody on no team and a visitor who is not signed in make, see and withdraw nothing here", async () => {
    const link = await linkFrom(shop.members.owner, shop.id);
    const stranger = await person("stranger");
    for (const who of [other.members.owner, stranger]) {
      expect((await invite(who, shop.id, "staff")).answer).toEqual({
        ok: false,
        reason: "not_allowed",
      });
      expect(await list(who, shop.id)).toEqual({ ok: false, reason: "not_allowed" });
      expect(await withdraw(who, link.id)).toEqual({ ok: false, reason: "not_found" });
    }
    const anon = { db: anonClient() };
    for (const tried of [
      () => invite(anon, shop.id, "staff"),
      () => list(anon, shop.id),
      () => withdraw(anon, link.id),
      () => check(anon, "0".repeat(64)),
    ]) {
      const code = await tried().then(
        () => "answered",
        (e: { code?: string }) => e.code,
      );
      expect(code).toBe("42501");
    }
    expect(rowOf(link.id)).toBe("staff|false|false|-");
    settle(shop.id);
  });

  it("a signed-in token with no person in it: each of the five says no, and gives nothing", async () => {
    const link = await linkFrom(shop.members.owner, shop.id);
    const { out, failed } = sql(`
      begin;
      do $$ begin perform set_config('request.jwt.claims', '{"role": "authenticated"}', true);
        perform set_config('mw.link', '${link.token}', true); end $$;
      set local role authenticated;
      select platform.create_team_invitation('${shop.id}', 'staff') - 'token';
      select platform.withdraw_team_invitation('${link.id}');
      select platform.list_team_invitations('${shop.id}');
      select platform.check_team_invitation(current_setting('mw.link'));
      select platform.accept_team_invitation(current_setting('mw.link'), '${link.id}', null);
      commit;`);
    expect(failed).toBe("");
    expect(answers(out)).toEqual([
      { ok: false, reason: "not_allowed" },
      { ok: false, reason: "not_found" },
      { ok: false, reason: "not_allowed" },
      { state: "not_allowed" },
      { state: "not_allowed" },
    ]);
    settle(shop.id);
  });

  it("staff, mechanics and drivers see no link and withdraw none", async () => {
    const link = await linkFrom(shop.members.owner, shop.id);
    for (const role of ["staff", "mechanic", "driver"] as const) {
      expect(await list(shop.members[role], shop.id), role).toEqual({
        ok: false,
        reason: "not_allowed",
      });
      expect(await withdraw(shop.members[role], link.id), role).toEqual({
        ok: false,
        reason: "not_found",
      });
    }
    settle(shop.id);
  });
});

describe("the secret", () => {
  it("64 hex characters, another each time; the row keeps its SHA-256 alone", async () => {
    const one = await linkFrom(shop.members.owner, shop.id, "staff", { note: "Som" });
    const two = await linkFrom(shop.members.owner, shop.id);
    expect(/^[0-9a-f]{64}$/.test(one.token)).toBe(true);
    expect(one.token === two.token).toBe(false);
    // The whole row as text, but for the hash: no secret. The hash is the token's.
    const row = sqlValue(
      `select (to_jsonb(i) - 'token_hash')::text from platform.team_invitations i where id = '${one.id}';`,
    );
    expect(row.includes(one.token)).toBe(false);
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(one.token).digest("hex");
    expect(
      sqlValue(
        `select (encode(token_hash, 'hex') = '${hash}')::text from platform.team_invitations where id = '${one.id}';`,
      ),
    ).toBe("true");
    settle(shop.id);
  });

  it("no other answer and no audit line holds the secret, its hash or the note", async () => {
    const note = `Note-${tag}`;
    const link = await linkFrom(shop.members.owner, shop.id, "driver", { note });
    const gone = await linkFrom(shop.members.owner, shop.id, "driver", { note });
    const joiner = await person("secret");
    const seen = [
      JSON.stringify(await list(shop.members.owner, shop.id)),
      JSON.stringify(await check(joiner, link.token)),
      JSON.stringify(await withdraw(shop.members.owner, gone.id)),
      JSON.stringify(await accept(joiner, link)),
      JSON.stringify(await list(shop.members.manager, shop.id)),
    ];
    const audit = sqlValue(
      `select string_agg(to_jsonb(a)::text, ' ') from platform.audit_events a where tenant_id = '${shop.id}';`,
    );
    for (const [i, text] of [...seen, audit].entries())
      for (const l of [link, gone]) expect(holds(text, l), `text ${i}`).toBe(false);
    expect(audit.includes(note)).toBe(false);
    // Who holds the link learns nothing of what was written about them.
    expect(seen[1].includes(note)).toBe(false);
  });

  it("the audit log gets one line for each thing done, with the role and the id alone, and who did it", async () => {
    const joiner = await person("audit");
    const used = await linkFrom(shop.members.owner, shop.id, "mechanic");
    const back = await linkFrom(shop.members.manager, shop.id, "driver");
    await withdraw(shop.members.owner, back.id);
    await withdraw(shop.members.owner, back.id);
    await accept(joiner, used);
    await accept(joiner, used);
    const lines = (id: string) =>
      sqlValue(`
        select string_agg(action || ' ' || coalesce(before::text, '-') || ' ' || after::text || ' ' ||
          case actor when '${shop.members.owner.id}' then 'owner' when '${shop.members.manager.id}' then 'manager'
            when '${joiner.id}' then 'joiner' end, ', ' order by id)
        from platform.audit_events where tenant_id = '${shop.id}' and entity = 'team_invitations' and entity_id = '${id}';`);
    expect(lines(used.id)).toBe(
      'created - {"role": "mechanic"} owner, accepted - {"role": "mechanic"} joiner',
    );
    expect(lines(back.id)).toBe(
      'created - {"role": "driver"} manager, withdrawn - {"role": "driver"} owner',
    );
  });

  it("check refuses a GET and a HEAD, where the token would stand in the address: 405, no answer; the same by POST is answered", async () => {
    const who = await person("get");
    const link = await linkFrom(shop.members.owner, shop.id);
    const ask = async (token: string, how: { get?: boolean; head?: boolean }) => {
      const { data, error, status } = await who.db.rpc(
        "check_team_invitation" as never,
        { p_token: token } as never,
        how as never,
      );
      return { nothing: data === null, status, code: error?.code };
    };
    for (const token of [link.token, "none"]) {
      expect(await ask(token, { get: true })).toEqual({ nothing: true, status: 405, code: "25006" });
      expect((await ask(token, { head: true })).status).toBe(405);
      expect(await ask(token, {})).toEqual({ nothing: false, status: 200, code: undefined });
    }
  });

  it("a token that is not one, none, or in capitals: not_found, and nothing joined", async () => {
    const who = await person("wrong");
    const link = await linkFrom(shop.members.owner, shop.id);
    for (const token of [null, "", "zz", "0".repeat(64), link.token.toUpperCase() + " "]) {
      expect((await check(who, token)).state).toBe("not_found");
      expect(await accept(who, { id: link.id, token })).toEqual({ state: "not_found" });
    }
    expect(roleIn(shop.id, who.id)).toBe("none");
    settle(shop.id);
  });
});

describe("the last day", () => {
  /** team_invitation_expiry() for a local time in a zone: `last day | the end, in UTC | hours after`. */
  const expiry = (local: string, zone: string) =>
    sqlValue(`
      select e.last_day || ' | ' || to_char(e.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') || ' | '
        || (extract(epoch from e.expires_at - t.at) / 3600)::numeric(6, 2)
      from (select timestamp '${local}' at time zone '${zone}' as at) t,
        platform_private.team_invitation_expiry(t.at, '${zone}') e;`);

  it("made on a Friday at 08:00 or at 22:00, in Bangkok: Monday is the last day, and it ends as Tuesday begins there", () => {
    expect(expiry("2027-01-08 08:00", "Asia/Bangkok")).toBe("2027-01-11 | 2027-01-11T17:00:00Z | 88.00");
    expect(expiry("2027-01-08 22:00", "Asia/Bangkok")).toBe("2027-01-11 | 2027-01-11T17:00:00Z | 74.00");
  });

  it("the day is the shop's: 22:00 on Friday in New York is Saturday in UTC, and Monday is still the last day", () => {
    expect(expiry("2027-01-08 22:00", "America/New_York")).toBe(
      "2027-01-11 | 2027-01-12T05:00:00Z | 74.00",
    );
  });

  it("over a clock change the end is still midnight there: an hour less in March, an hour more in November", () => {
    expect(expiry("2027-03-12 00:00", "America/New_York")).toBe(
      "2027-03-15 | 2027-03-16T04:00:00Z | 95.00",
    );
    expect(expiry("2027-11-05 00:00", "America/New_York")).toBe(
      "2027-11-08 | 2027-11-09T05:00:00Z | 97.00",
    );
  });

  it("where midnight is skipped (Cairo, 30 April 2027), it ends at the first instant of that day", () => {
    expect(expiry("2027-04-26 12:00", "Africa/Cairo")).toBe(
      "2027-04-29 | 2027-04-29T22:00:00Z | 84.00",
    );
  });

  // 70 and 98: Antarctica/Troll, whose clocks move two hours; elsewhere 71 and 97.
  it("in every zone a shop may choose, on every day of two years, a link lives at least 70 hours and at most the 98 the table allows, made as the day begins or ends", () => {
    expect(
      sqlValue(`
        select count(*) > 400000, bool_and(e.expires_at - t.at >= interval '70 hours'),
          bool_and(e.expires_at - t.at <= interval '98 hours')
        from pg_timezone_names z
        cross join generate_series(timestamp '2026-01-01', timestamp '2027-12-31', interval '1 day') d
        cross join (values (interval '0'), (interval '23 hours 59 minutes')) h(into_day)
        cross join lateral (select (d + h.into_day) at time zone z.name as at) t
        cross join lateral platform_private.team_invitation_expiry(t.at, z.name) e
        where z.name collate "C" ~ '^(UTC|[A-Z][A-Za-z]+(/[A-Z][A-Za-z_-]+)+)$';`),
    ).toBe("t|t|t");
  }, 120_000);

  it("a link is made with the zone of the shop's default place, not of another of its places, nor Bangkok's", async () => {
    sqlValue(
      `insert into platform.locations (tenant_id, name, timezone) values ('${other.id}', 'Kiosk', 'America/New_York');`,
    );
    const link = await linkFrom(other.members.owner, other.id);
    const [made, ends] = sqlValue(
      `select extract(epoch from created_at) || ' ' || extract(epoch from expires_at) from platform.team_invitations where id = '${link.id}';`,
    )
      .split(" ")
      .map((s) => new Date(Number(s) * 1000));
    const inAuckland = (d: Date) =>
      new Intl.DateTimeFormat("sv-SE", {
        timeZone: "Pacific/Auckland",
        dateStyle: "short",
        timeStyle: "medium",
      }).format(d);
    const plus = (day: string, n: number) => {
      const d = new Date(`${day}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    const day = inAuckland(made).slice(0, 10);
    expect(link.lastDay).toBe(plus(day, 3));
    expect(inAuckland(ends)).toBe(`${plus(day, 4)} 00:00:00`);
    settle(other.id);
  });

  it("no default place: no link", async () => {
    const flag = (on: boolean) =>
      sqlValue(
        `begin; set local session_replication_role = replica;
         update platform.locations set is_default = ${on} where id = '${other.locationId}'; commit;`,
      );
    flag(false);
    try {
      expect((await invite(other.members.owner, other.id, "staff")).answer).toEqual({
        ok: false,
        reason: "no_default_location",
      });
    } finally {
      flag(true);
    }
  });

  it("the state is open at 23:59 on the last day and expired at 00:00", async () => {
    const link = await linkFrom(shop.members.owner, shop.id);
    const next = sqlValue(`select (date '${link.lastDay}' + 1)::text;`);
    expect(stateOf(link.id, undefined, `${link.lastDay} 23:59:59.999 Asia/Bangkok`)).toBe("open");
    expect(stateOf(link.id, undefined, `${next} 00:00 Asia/Bangkok`)).toBe("expired");
    settle(shop.id);
  });

  it("run out: check and accept say expired and give no shop name, the list drops it, nothing is joined", async () => {
    const who = await person("late");
    const link = await linkFrom(shop.members.owner, shop.id);
    age(link.id, "5 days");
    const answer = await check(who, link.token);
    expect(Object.keys(answer).sort()).toEqual(["state", "user_id", "you"]);
    expect(answer.state).toBe("expired");
    expect(await accept(who, link)).toEqual({ state: "expired" });
    expect((await list(shop.members.owner, shop.id)).open).toEqual([]);
    expect(roleIn(shop.id, who.id)).toBe("none");
  });
});

describe("joining", () => {
  it("check shows the shop, the role, the last day and whose account it is; accept joins with that role; then it is used", async () => {
    const who = await person("joins");
    const next = await person("after");
    const link = await linkFrom(shop.members.manager, shop.id, "mechanic", { note: "Lek" });
    expect(await check(who, link.token)).toEqual({
      state: "open",
      you: "Test inv-joins",
      user_id: who.id,
      invitation_id: link.id,
      shop: `Test inv-a-${tag}`,
      role: "mechanic",
      last_day: link.lastDay,
    });
    // Asking changes nothing.
    expect(rowOf(link.id)).toBe("mechanic|false|false|Lek");
    expect(await accept(who, link)).toEqual({
      state: "joined",
      shop: `Test inv-a-${tag}`,
      slug: shop.slug,
      role: "mechanic",
    });
    expect(roleIn(shop.id, who.id)).toBe("mechanic");
    // Once: the next person learns only that it was used.
    expect(await check(next, link.token)).toEqual({
      state: "used",
      you: "Test inv-after",
      user_id: next.id,
    });
    expect(await accept(next, link)).toEqual({ state: "used" });
    expect(roleIn(shop.id, next.id)).toBe("none");
    // The person themself is on the team now.
    expect(await accept(who, link)).toMatchObject({ state: "already_member", slug: shop.slug });
  });

  it("no name on the profile: the account is shown by its email; neither: by nothing", async () => {
    const who = await person("noname");
    const link = await linkFrom(shop.members.owner, shop.id);
    sqlValue(`update public.profiles set name = '  ' where id = '${who.id}';`);
    expect((await check(who, link.token)).you).toBe(who.email);
    expect(
      sqlValue(`select platform_private.team_person_label(gen_random_uuid()) is null;`),
    ).toBe("t");
    settle(shop.id);
  });

  it("another account's id, no id, another link's id or none: changed, nothing joined, the link still open", async () => {
    const who = await person("switched");
    const link = await linkFrom(shop.members.owner, shop.id);
    const second = await linkFrom(shop.members.owner, shop.id);
    expect(await accept(who, link, shop.members.staff.id)).toEqual({ state: "changed" });
    expect(await accept(who, link, null)).toEqual({ state: "changed" });
    expect(await accept(who, { id: second.id, token: link.token })).toEqual({ state: "changed" });
    expect(await accept(who, { id: null, token: link.token })).toEqual({ state: "changed" });
    expect(roleIn(shop.id, who.id)).toBe("none");
    expect([stateOf(link.id), stateOf(second.id)]).toEqual(["open", "open"]);
    settle(shop.id);
  });

  it("a member who opens a link to a higher role keeps their role, and the link stays open", async () => {
    const link = await linkFrom(shop.members.owner, shop.id, "manager");
    expect(await check(shop.members.driver, link.token)).toEqual({
      state: "already_member",
      you: "Test inv-a-" + tag + "-driver",
      user_id: shop.members.driver.id,
      shop: `Test inv-a-${tag}`,
      slug: shop.slug,
    });
    expect(await accept(shop.members.driver, link)).toMatchObject({ state: "already_member" });
    expect(roleIn(shop.id, shop.members.driver.id)).toBe("driver");
    expect(stateOf(link.id)).toBe("open");
    settle(shop.id);
  });

  it("a disabled person is refused with user_disabled, and the link stays open", async () => {
    const who = await person("disabled");
    const link = await linkFrom(shop.members.owner, shop.id);
    sqlValue(`update platform.users set disabled_at = now() where id = '${who.id}';`);
    const { error } = await who.db.rpc("accept_team_invitation" as never, {
      p_token: link.token,
      p_invitation_id: link.id,
      p_user_id: who.id,
    } as never);
    expect([error?.code, error?.message]).toEqual(["42501", "user_disabled"]);
    expect(roleIn(shop.id, who.id)).toBe("none");
    expect(stateOf(link.id)).toBe("open");
    sqlValue(`update platform.users set disabled_at = null where id = '${who.id}';`);
    settle(shop.id);
  });

  it("a person of another shop's team joins this one too, and stays on theirs", async () => {
    const link = await linkFrom(shop.members.owner, shop.id, "driver");
    const theirs = other.members.staff;
    expect(await accept(theirs, link)).toMatchObject({ state: "joined" });
    expect([roleIn(shop.id, theirs.id), roleIn(other.id, theirs.id)]).toEqual(["driver", "staff"]);
    await remove(shop.members.owner, membershipOf(shop.id, theirs.id));
  });
});

describe("the inviter", () => {
  /** What the five places that ask about a link say of it: list, the count, replace, check, accept. */
  async function five(link: Link, asker: TestUser) {
    const listed = (await list(shop.members.owner, shop.id)).open.some((o) => o.id === link.id);
    // Counted: with 19 others open, one more is refused only if it is.
    const others: Link[] = [];
    const open = (await list(shop.members.owner, shop.id)).open.length;
    for (let i = open - (listed ? 1 : 0); i < 19; i++)
      others.push(await linkFrom(shop.members.owner, shop.id, "driver"));
    const { answer } = await invite(shop.members.owner, shop.id, "driver");
    const counted = answer.reason === "limit_reached";
    if (answer.ok) await withdraw(shop.members.owner, String(answer.invitation_id));
    for (const l of others) await withdraw(shop.members.owner, l.id);
    const checked = (await check(asker, link.token)).state;
    const replaced = (
      await invite(shop.members.owner, shop.id, "driver", { replaces: link.id })
    ).answer;
    const accepted = replaced.ok ? "(replaced)" : (await accept(asker, link)).state;
    return { listed, counted, replaced: replaced.ok || replaced.state, checked, accepted };
  }
  const DEAD = { listed: false, counted: false, replaced: "dead", checked: "dead", accepted: "dead" };

  it("demoted, then promoted again: the link stays dead in the list, the count, a replacement, check and accept", async () => {
    settle(shop.id);
    const manager = await person("demoted");
    const asker = await person("asks1");
    const id = await join(shop, manager, "manager");
    const link = await linkFrom(manager, shop.id, "staff");
    await setRole(shop.members.owner, id, "staff");
    expect(stateOf(link.id)).toBe("dead");
    await setRole(shop.members.owner, id, "manager");
    expect(await five(link, asker)).toEqual(DEAD);
    expect(roleIn(shop.id, asker.id)).toBe("none");
    // One made since the promotion works.
    const fresh = await linkFrom(manager, shop.id, "staff");
    expect(stateOf(fresh.id)).toBe("open");
    settle(shop.id);
  });

  it("only promoted: the link is alive in all five", async () => {
    const manager = await person("promoted");
    const asker = await person("asks2");
    const id = await join(shop, manager, "manager");
    const link = await linkFrom(manager, shop.id, "staff");
    await setRole(shop.members.owner, id, "owner");
    expect(await five(link, asker)).toEqual({
      listed: true,
      counted: true,
      replaced: true,
      checked: "open",
      accepted: "(replaced)",
    });
    const second = await linkFrom(manager, shop.id, "staff");
    expect(await accept(asker, second)).toMatchObject({ state: "joined" });
    settle(shop.id);
  });

  it("an owner made a manager: their links for managers are dead, those for staff alive", async () => {
    const owner = await person("stepsdown");
    const id = await join(shop, owner, "owner");
    const high = await linkFrom(owner, shop.id, "manager");
    const low = await linkFrom(owner, shop.id, "staff");
    await setRole(shop.members.owner, id, "manager");
    expect([stateOf(high.id), stateOf(low.id)]).toEqual(["dead", "open"]);
    await setRole(shop.members.owner, id, "owner");
    expect([stateOf(high.id), stateOf(low.id)]).toEqual(["dead", "open"]);
    settle(shop.id);
  });

  it("removed, and added again: the link is dead in all five", async () => {
    const manager = await person("removed");
    const asker = await person("asks3");
    const id = await join(shop, manager, "manager");
    const link = await linkFrom(manager, shop.id, "staff");
    await remove(shop.members.owner, id);
    expect(stateOf(link.id)).toBe("dead");
    await join(shop, manager, "manager");
    expect(await five(link, asker)).toEqual(DEAD);
    settle(shop.id);
  });

  it.each(AWAY)("%s, not removed: the link is dead in all five", async (_, away) => {
    const manager = await person("gone1");
    const asker = await person("asks5");
    await join(shop, manager, "manager");
    const link = await linkFrom(manager, shop.id, "staff");
    expect(stateOf(link.id)).toBe("open");
    await away(manager.id);
    expect(await five(link, asker)).toEqual(DEAD);
    expect(roleIn(shop.id, asker.id)).toBe("none");
  });

  it("a link with no 'created' line in the audit log is dead", async () => {
    const link = await linkFrom(shop.members.owner, shop.id);
    sqlValue(`begin; set local session_replication_role = replica;
      delete from platform.audit_events where entity = 'team_invitations' and entity_id = '${link.id}'; commit;`);
    expect(stateOf(link.id)).toBe("dead");
    settle(shop.id);
  });
});

describe("somebody who made, used and withdrew links leaves for good", () => {
  it.each(AWAY)("%s: it works, and no answer of the five functions has their name or email", async (_, away) => {
    const { owner } = shop.members;
    const label = `gone2-${randomBytes(3).toString("hex")}`;
    const gone = await person(label);
    const asker = await person("asks6");
    const joined = await linkFrom(owner, shop.id, "manager");
    await accept(gone, joined);
    const open = await linkFrom(gone, shop.id, "staff");
    const back = await linkFrom(gone, shop.id, "staff");
    await withdraw(gone, back.id);
    const given = await linkFrom(gone, shop.id, "driver");
    await accept(await person("theirs"), given);
    const all = async () => {
      const said = [
        await list(owner, shop.id),
        await withdraw(owner, joined.id),
        await withdraw(owner, given.id),
        await withdraw(owner, back.id),
        (await invite(owner, shop.id, "staff", { replaces: open.id })).answer,
        (await invite(owner, shop.id, "staff", { replaces: joined.id })).answer,
      ];
      for (const link of [open, back, joined, given])
        said.push(await check(asker, link.token), await accept(asker, link));
      return { said, named: JSON.stringify(said).includes(label) };
    };
    // While they are here the list names them: the label is what to look for.
    expect(JSON.stringify(await list(owner, shop.id)).includes(label)).toBe(true);

    await away(gone.id);

    const { said, named } = await all();
    expect(named).toBe(false);
    const listed = said[0] as Awaited<ReturnType<typeof list>>;
    expect(listed.used.find((l) => l.id === joined.id)).toMatchObject({ role: "manager", used_by: null });
    expect(said[1]).toMatchObject({ ok: false, reason: "used", used_by: null });
    // Their rows stay, and still say by id who it was.
    expect(
      sqlValue(
        `select count(*) from platform.team_invitations
         where '${gone.id}' in (created_by, accepted_by, withdrawn_by) and tenant_id = '${shop.id}';`,
      ),
    ).toBe("4");
    expect(roleIn(shop.id, gone.id)).toBe("none");
  });
});

describe("somebody removed from the team", () => {
  it("can't come back by a link made before, a second account can; by a link made after, they can", async () => {
    settle(shop.id);
    const who = await person("spare");
    const second = await person("account2");
    const first = await linkFrom(shop.members.owner, shop.id);
    const spare = await linkFrom(shop.members.owner, shop.id);
    expect(await accept(who, first)).toMatchObject({ state: "joined" });
    await remove(shop.members.owner, membershipOf(shop.id, who.id));
    expect((await check(who, spare.token)).state).toBe("dead");
    expect(await accept(who, spare)).toEqual({ state: "dead" });
    expect(roleIn(shop.id, who.id)).toBe("none");
    // Still open for anyone else, and still in the list: what the reminder
    // on a removal is for.
    expect((await list(shop.members.owner, shop.id)).open.map((o) => o.id)).toEqual([spare.id]);
    expect(await accept(second, spare)).toMatchObject({ state: "joined" });
    const later = await linkFrom(shop.members.owner, shop.id);
    expect(await accept(who, later)).toMatchObject({ state: "joined" });
  });

  it("removed from another shop's team: it means nothing here", async () => {
    const who = await person("elsewhere");
    const link = await linkFrom(shop.members.owner, shop.id);
    await join(other, who, "staff");
    await remove(other.members.owner, membershipOf(other.id, who.id));
    expect((await check(who, link.token)).state).toBe("open");
    settle(shop.id);
  });
});

describe("withdrawing", () => {
  it("the link stops, the note is gone at once, nobody learns the shop's name; twice is once", async () => {
    const who = await person("tooLate");
    const link = await linkFrom(shop.members.manager, shop.id, "staff", { note: "Nok" });
    expect(await withdraw(shop.members.manager, link.id)).toEqual({ ok: true });
    const settled = sqlValue(
      `select withdrawn_at || ' ' || withdrawn_by from platform.team_invitations where id = '${link.id}';`,
    );
    expect(await withdraw(shop.members.owner, link.id)).toEqual({ ok: true });
    expect(
      sqlValue(
        `select withdrawn_at || ' ' || withdrawn_by from platform.team_invitations where id = '${link.id}';`,
      ),
    ).toBe(settled);
    expect(rowOf(link.id)).toBe("staff|false|true|-");
    expect(await check(who, link.token)).toEqual({
      state: "withdrawn",
      you: "Test inv-tooLate",
      user_id: who.id,
    });
    expect(await accept(who, link)).toEqual({ state: "withdrawn" });
  });

  it("used already: says so, and by whom; the member stays", async () => {
    const who = await person("quick");
    const link = await linkFrom(shop.members.owner, shop.id, "staff", { note: "Quick" });
    await accept(who, link);
    expect(await withdraw(shop.members.owner, link.id)).toEqual({
      ok: false,
      reason: "used",
      used_by: "Test inv-quick",
    });
    expect(rowOf(link.id)).toBe("staff|true|false|Quick");
    expect(roleIn(shop.id, who.id)).toBe("staff");
  });

  it("a manager can't withdraw a link for a manager, and the list says so beforehand", async () => {
    settle(shop.id);
    const high = await linkFrom(shop.members.owner, shop.id, "manager");
    const low = await linkFrom(shop.members.owner, shop.id, "staff");
    const can = async (role: "owner" | "manager") =>
      Object.fromEntries(
        (await list(shop.members[role], shop.id)).open.map((o) => [o.id, o.can_withdraw]),
      );
    expect(await can("owner")).toEqual({ [high.id]: true, [low.id]: true });
    expect(await can("manager")).toEqual({ [high.id]: false, [low.id]: true });
    expect(await withdraw(shop.members.manager, high.id)).toEqual({
      ok: false,
      reason: "role_not_allowed",
    });
    expect(stateOf(high.id)).toBe("open");
    settle(shop.id);
  });

  it("an id that is no link's: not_found, the answer another shop's link gets", async () => {
    const theirs = await linkFrom(other.members.owner, other.id);
    for (const id of ["00000000-0000-4000-8000-000000000000", theirs.id])
      expect(await withdraw(shop.members.owner, id)).toEqual({ ok: false, reason: "not_found" });
    expect(stateOf(theirs.id)).toBe("open");
    settle(other.id);
  });
});

describe("replacing a link", () => {
  it("the old one is withdrawn and the new one made, in one go", async () => {
    settle(shop.id);
    const old = await linkFrom(shop.members.owner, shop.id, "staff", { note: "Old" });
    const fresh = await linkFrom(shop.members.manager, shop.id, "driver", {
      note: "New",
      replaces: old.id,
    });
    expect(rowOf(old.id)).toBe("staff|false|true|-");
    expect(rowOf(fresh.id)).toBe("driver|false|false|New");
    expect(
      sqlValue(
        `select string_agg(action, ' ' order by id) from platform.audit_events where entity_id = '${old.id}';`,
      ),
    ).toBe("created withdrawn");
    settle(shop.id);
  });

  it("another shop's, an unknown, a used, a withdrawn, a run-out one, and a manager replacing a manager's link: nothing made, and why", async () => {
    settle(shop.id);
    const theirs = await linkFrom(other.members.owner, other.id);
    const used = await linkFrom(shop.members.owner, shop.id);
    await accept(await person("replaced"), used);
    const back = await linkFrom(shop.members.owner, shop.id);
    await withdraw(shop.members.owner, back.id);
    const late = await linkFrom(shop.members.owner, shop.id);
    age(late.id, "5 days");
    const high = await linkFrom(shop.members.owner, shop.id, "manager");
    const before = linksOf(shop.id);
    const tried = async (by: "owner" | "manager", replaces: string) =>
      (await invite(shop.members[by], shop.id, "staff", { replaces })).answer;
    const unknown = "00000000-0000-4000-8000-000000000000";
    expect(await tried("owner", theirs.id)).toEqual({ ok: false, reason: "replaced_not_found" });
    expect(await tried("owner", unknown)).toEqual({ ok: false, reason: "replaced_not_found" });
    expect(await tried("owner", used.id)).toEqual({ ok: false, reason: "replaced_not_open", state: "used" });
    expect(await tried("owner", back.id)).toEqual({ ok: false, reason: "replaced_not_open", state: "withdrawn" });
    expect(await tried("owner", late.id)).toEqual({ ok: false, reason: "replaced_not_open", state: "expired" });
    expect(await tried("manager", high.id)).toEqual({ ok: false, reason: "replaced_role_not_allowed" });
    expect(linksOf(shop.id)).toBe(before);
    expect([stateOf(theirs.id), stateOf(high.id)]).toEqual(["open", "open"]);
    settle(shop.id);
    settle(other.id);
  });
});

describe("20 open links", () => {
  it("the 20th is made, the 21st refused; replacing works at 20; a run-out, a dead and a used one don't count; another shop's don't", async () => {
    settle(shop.id);
    const manager = await person("counted");
    const id = await join(shop, manager, "manager");
    const links: Link[] = [];
    for (let i = 0; i < 20; i++)
      links.push(
        await linkFrom(i === 0 ? manager : shop.members.owner, shop.id, "driver", { note: `n${i}` }),
      );
    const refused = async () => (await invite(shop.members.owner, shop.id, "staff")).answer;
    expect(await refused()).toEqual({ ok: false, reason: "limit_reached" });
    await linkFrom(other.members.owner, other.id);
    // At 20, one can still be replaced; that is still 20.
    links[19] = await linkFrom(shop.members.owner, shop.id, "driver", { replaces: links[19].id });
    expect((await list(shop.members.owner, shop.id)).open).toHaveLength(20);
    // A refusal at the limit withdraws nothing.
    expect(await refused()).toEqual({ ok: false, reason: "limit_reached" });
    // Each of the three gives one place back, and only one.
    await remove(shop.members.owner, id); // links[0] is dead now
    const one = await linkFrom(shop.members.owner, shop.id);
    expect(await refused()).toEqual({ ok: false, reason: "limit_reached" });
    age(links[1].id, "5 days");
    await linkFrom(shop.members.owner, shop.id);
    expect(await refused()).toEqual({ ok: false, reason: "limit_reached" });
    await accept(await person("frees"), one);
    await linkFrom(shop.members.owner, shop.id);
    expect(await refused()).toEqual({ ok: false, reason: "limit_reached" });
    settle(shop.id);
    settle(other.id);
  }, 120_000);
});

describe("the note and the list", () => {
  it("80 characters are kept, 81 refused; spaces alone are no note", async () => {
    settle(shop.id);
    const long = "ก".repeat(80);
    const kept = await linkFrom(shop.members.owner, shop.id, "staff", { note: `  ${long}  ` });
    expect(rowOf(kept.id)).toBe(`staff|false|false|${long}`);
    expect((await invite(shop.members.owner, shop.id, "staff", { note: long + "ก" })).answer).toEqual({
      ok: false,
      reason: "note_too_long",
    });
    const none = await linkFrom(shop.members.owner, shop.id, "staff", { note: "   " });
    expect(rowOf(none.id)).toBe("staff|false|false|-");
    settle(shop.id);
  });

  it("the list: open links newest first with who made them, used ones for 7 days with who joined; another shop's never", async () => {
    const lister = await createTenant(`inv-list-${tag}`);
    try {
      const who = await person("listed");
      const a = await linkFrom(lister.members.manager, lister.id, "staff", { note: "A" });
      const b = await linkFrom(lister.members.owner, lister.id, "manager");
      const c = await linkFrom(lister.members.owner, lister.id, "driver", { note: "C" });
      await linkFrom(shop.members.owner, shop.id);
      await accept(who, c);
      const got = await list(lister.members.manager, lister.id);
      expect(got.open.map(({ created_at, expires_at, ...rest }) => [typeof created_at, typeof expires_at, rest])).toEqual([
        ["string", "string", { id: b.id, role: "manager", note: null, created_by: `Test inv-list-${tag}-owner`, last_day: b.lastDay, can_withdraw: false }],
        ["string", "string", { id: a.id, role: "staff", note: "A", created_by: `Test inv-list-${tag}-manager`, last_day: a.lastDay, can_withdraw: true }],
      ]);
      expect(got.used.map(({ used_at, ...rest }) => [typeof used_at, rest])).toEqual([
        ["string", { id: c.id, role: "driver", note: "C", used_by: "Test inv-listed" }],
      ]);
      age(c.id, "6 days 23 hours");
      expect((await list(lister.members.owner, lister.id)).used.map((u) => u.id)).toEqual([c.id]);
      age(c.id, "1 hour");
      expect((await list(lister.members.owner, lister.id)).used).toEqual([]);
    } finally {
      await deleteTenant(lister);
      settle(shop.id);
    }
  }, 120_000);
});

describe("the notes' job", () => {
  const notes = (links: Link[]) =>
    links.map((l) => rowOf(l.id).split("|")[3]).join(" ");
  // Judged by the test's own rows: the job clears the whole database, so how
  // many it says it cleared is other tests' business too.
  const run = () =>
    void sqlValue("select platform_private.clear_team_invitation_notes(clock_timestamp());");
  /** Which version of each row this is: another one when it was written. */
  const versions = (links: Link[]) =>
    links.map((l) => sqlValue(`select xmin from platform.team_invitations where id = '${l.id}';`)).join(" ");

  it("clears the notes of links that ran out, were withdrawn, or were used over 7 days ago; keeps the others; a second run writes none of them", async () => {
    const make = (note: string) => linkFrom(shop.members.owner, shop.id, "driver", { note });
    const open = await make("open");
    const late = await make("late");
    const back = await make("back");
    const old = await make("old");
    const lately = await make("lately");
    age(late.id, "5 days");
    await accept(await person("old"), old);
    age(old.id, "7 days");
    await accept(await person("lately"), lately);
    age(lately.id, "6 days");
    // Withdrawn by hand with its note left: withdraw_team_invitation() clears it itself.
    sqlValue(
      `update platform.team_invitations set withdrawn_at = clock_timestamp(), withdrawn_by = created_by where id = '${back.id}';`,
    );
    expect(notes([open, late, back, old, lately])).toBe("open late back old lately");
    run();
    expect(notes([open, late, back, old, lately])).toBe("open - - - lately");
    const before = versions([open, late, back, old, lately]);
    run();
    expect(versions([open, late, back, old, lately])).toBe(before);
    settle(shop.id);
  });

  it("leaves a row somebody holds, without waiting, and clears it the next time", async () => {
    const held = await linkFrom(shop.members.owner, shop.id, "driver", { note: "held" });
    const free = await linkFrom(shop.members.owner, shop.id, "driver", { note: "free" });
    age(held.id, "5 days");
    age(free.id, "5 days");
    const gate = await closedGate();
    const marker = `inv-notes-${tag}`;
    const holder = sqlBackground(
      [
        "begin;",
        `select 1 from platform.team_invitations where id = '${held.id}' for no key update;`,
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, holder);
    run();
    expect(notes([held, free])).toBe("held -");
    await gate.open();
    expect((await holder).failed).toBe("");
    run();
    expect(notes([held, free])).toBe("- -");
  });

  it("is scheduled at 03:23 UTC where pg_cron is installed (Supabase), and nowhere else", () => {
    const installed = sqlValue("select count(*) from pg_extension where extname = 'pg_cron';");
    if (NEW_STACK) {
      // The baseline installs no scheduler and this migration must not.
      expect(installed).toBe("0");
      return;
    }
    expect(installed).toBe("1");
    expect(
      sqlValue(
        "select schedule || ' ' || active || ' ' || command from cron.job where jobname = 'platform-clear-invitation-notes';",
      ),
    ).toBe(
      "23 3 * * * true select platform_private.clear_team_invitation_notes(clock_timestamp())",
    );
  });
});
