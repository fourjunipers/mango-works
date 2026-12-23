/**
 * Team invites 1: the two reads stay fast in a big shop among 60 small ones,
 * tables analyzed, after ten calls on one connection
 * (supabase/migrations/*_platform_team_invitations.sql).
 *
 * platform_private.team_invitation_state() is asked with no person (the
 * list) or with one (check), and reads the audit log, which grows for ever:
 * a plan kept from the first calls must not read all of it. The big shop has
 * 20 open links, 200 settled ones and 120,000 audit lines, 1,000 of them the
 * team's, half before its links were made and half after; each small shop has
 * 20 open links and 300 lines. check asks about one link, so 20 calls of it
 * are timed together: one read of the whole log would be lost in the limit.
 * (check reads all the team's own lines, about 1 ms for each 1,000.)
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { linkFrom, type Link } from "./team-invites";

const tag = randomBytes(4).toString("hex");
const SMALL_SHOPS = 60;
const CALLS_BEFORE = 10;
const LIMIT_MS = 100;
let shop: TestTenant;
let link: Link;
let others: string[] = [];
const report: string[] = [];

/** 32 bytes nobody holds the secret of, and links with their audit lines. */
const links = (shopId: string, member: string, user: string, n: number, settled: boolean) => `
  with made as (
    insert into platform.team_invitations
      (tenant_id, role, token_hash, created_by, created_membership_id, created_at, last_day, expires_at, withdrawn_at, withdrawn_by)
    select ${shopId}, 'staff', extensions.gen_random_bytes(32), ${user}, ${member}, now(), current_date + 3, now() + interval '3 days',
      ${settled ? "now()" : "null"}, ${settled ? user : "null"}
    from generate_series(1, ${n}) returning id, tenant_id)
  insert into platform.audit_events (tenant_id, entity, entity_id, action, after)
  select tenant_id, 'team_invitations', id::text, 'created', '{"role": "staff"}' from made;`;
const lines = (shopId: string, from: string, n: number, team: number) => `
  insert into platform.audit_events (tenant_id, entity, entity_id, action, before, after)
  select ${shopId}, case when k <= ${team} then 'memberships' else 'units' end, gen_random_uuid()::text,
    case when k % 2 = 0 then 'delete' else 'update' end,
    jsonb_build_object('user_id', gen_random_uuid(), 'role', 'staff'), '{"role": "driver"}'
  from ${from} generate_series(1, ${n}) k;`;

beforeAll(async () => {
  shop = await createTenant(`inv-speed-${tag}`);
  const owner = shop.members.owner;
  const small = sqlValue(`
    begin;
    create temporary table s on commit drop as
      select platform.create_tenant('Small ' || g, 'inv-small-${tag}-' || g, 'TH', 'THB', 'th-TH', 'Asia/Bangkok') as id
      from generate_series(1, ${SMALL_SHOPS}) g;
    insert into platform.memberships (tenant_id, user_id, role) select id, '${owner.id}', 'owner' from s;
    do $$ declare m record; begin
      for m in select mm.id, mm.tenant_id from platform.memberships mm join s on s.id = mm.tenant_id loop
        ${links("m.tenant_id", "m.id", `'${owner.id}'`, 20, false)}
      end loop;
    end $$;
    ${lines("s.id", "s,", 300, 60)}
    ${lines(`'${shop.id}'`, "", 60_000, 500)}
    ${links(`'${shop.id}'`, `'${owner.membershipId}'::uuid`, `'${owner.id}'::uuid`, 200, true)}
    ${links(`'${shop.id}'`, `'${owner.membershipId}'::uuid`, `'${owner.id}'::uuid`, 19, false)}
    select 'ids ' || string_agg(id::text, ',') from s;
    commit;`);
  others = /ids (\S+)/.exec(small)![1].split(",");
  link = await linkFrom(owner, shop.id);
  // The log goes on after the links: what "since" has to look through.
  sqlValue(`
    ${lines(`'${shop.id}'`, "", 60_000, 500)}
    analyze platform.tenants; analyze platform.memberships; analyze platform.audit_events;
    analyze platform.team_invitations; analyze platform.users;`);
}, 300_000);

afterAll(async () => {
  console.log(
    `team invitation reads among ${SMALL_SHOPS} small shops, median of 5 after ${CALLS_BEFORE} calls (ms, limit ${LIMIT_MS}):\n${report.join("\n")}`,
  );
  if (others.length) {
    const ids = `('${others.join("', '")}')`;
    const done = sql(`
      begin; set local session_replication_role = replica;
      delete from platform.audit_events where tenant_id in ${ids};
      set local session_replication_role = origin;
      delete from platform.tenants where id in ${ids}; commit;`);
    expect(done.failed).toBe("");
  }
  await deleteTenant(shop);
}, 300_000);

/** Ten calls of `before`, then five timed of `calls` times `call`, on one connection, as `userId`. */
function median(userId: string, before: string, call: string, calls: number): number {
  const run = sql(
    [
      "begin;",
      `do $$ begin perform set_config('request.jwt.claims', '${JSON.stringify({ sub: userId, role: "authenticated" })}', true);
         perform set_config('mw.link', '${link.token}', true); end $$;`,
      "set local role authenticated;",
      "set local statement_timeout = '8s';",
      ...Array.from({ length: CALLS_BEFORE }, () => `select length((${before})::text);`),
      "\\timing on",
      ...Array.from({ length: 5 }, () => `select sum(length((${call})::text)) from generate_series(1, ${calls});`),
      "\\timing off",
      // What was timed is the real answer: 20 links, or an open one.
      `select 'answers ' || (jsonb_array_length(case when jsonb_typeof(a -> 'open') = 'array' then a -> 'open' else '[]' end) = 20
         or a ->> 'state' = 'open')::text from (select ${call} as a) x;`,
      "commit;",
    ].join("\n"),
  );
  if (run.failed) throw new Error("a timed call failed");
  expect(run.out.includes("answers true")).toBe(true);
  const times = [...run.out.matchAll(/Time: ([\d.]+) ms/g)].map((m) => Number(m[1]));
  expect(times).toHaveLength(5);
  return times.sort((a, b) => a - b)[2];
}

describe("the reads among 60 small shops, after ten calls on one connection", () => {
  it("the list and check, whether the calls before were the same or another shop's", () => {
    const owner = shop.members.owner.id;
    // Somebody on no team of it: a member is answered before the state is asked.
    const outside = sqlValue(
      `select id from platform.users u where disabled_at is null and not exists
         (select 1 from platform.memberships m where m.user_id = u.id and m.tenant_id = '${shop.id}') limit 1;`,
    ) || "00000000-0000-4000-8000-000000000000";
    const big = `platform.list_team_invitations('${shop.id}')`;
    const small = `platform.list_team_invitations('${others[0]}')`;
    const asks = "platform.check_team_invitation(current_setting('mw.link'))";
    const none = "platform.check_team_invitation(null)";
    const open = (id: string) =>
      sqlValue(
        `begin; select set_config('request.jwt.claims', '{"sub": "${owner}", "role": "authenticated"}', true) is null;
         select 'open ' || jsonb_array_length(platform.list_team_invitations('${id}') -> 'open'); commit;`,
      );
    expect(open(shop.id)).toContain("open 20");
    expect(open(others[0])).toContain("open 20");
    const over: string[] = [];
    for (const [name, who, before, call, calls] of [
      ["the list", owner, big, big, 1],
      ["the list, after a small shop's", owner, small, big, 1],
      ["20 checks", outside, asks, asks, 20],
      ["20 checks, after no token", outside, none, asks, 20],
    ] as const) {
      const ms = median(who, before, call, calls);
      report.push(`  ${name}: ${ms}`);
      if (ms >= LIMIT_MS) over.push(`${name}: ${ms} ms`);
    }
    expect(over).toEqual([]);
  }, 120_000);
});
