/**
 * Locking and unlocking a person
 * (supabase/migrations/20270101003670_platform_rights_and_sign_in.sql):
 * platform_private.disable_user() and enable_user().
 *
 * A lock always holds, a shop's only owner included: their membership is
 * then kept, and shows them nothing. The sweep below takes its functions and
 * tables from the catalog, so a new one is asked without being listed here.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  GATE_TIMEOUTS,
  holding,
  NEW_STACK,
  seenWaitingForLock,
  serviceClient,
  sql,
  sqlBackground,
  sqlValue,
  sqlWithWarnings,
  type TestTenant,
  type TestUser,
} from "./helpers";
import { bookWithDeposit } from "./order-reads";
import { minutes, vehicle } from "./order-status";
import {
  accept,
  acceptSql,
  actingAs,
  age,
  answers,
  check,
  invite,
  join,
  linkFrom,
  membershipOf,
  roleIn,
  rowOf,
  stateOf,
  withdraw,
} from "./team-invites";

vi.setConfig(GATE_TIMEOUTS);

const tag = randomBytes(4).toString("hex");
const shops: TestTenant[] = [];
const people: TestUser[] = [];

async function newShop(label: string): Promise<TestTenant> {
  const shop = await createTenant(`lock-${label}-${tag}`);
  shops.push(shop);
  return shop;
}
async function person(label: string): Promise<TestUser> {
  const user = await createUser(`lock-${label}`);
  people.push(user);
  return user;
}

type LockAnswer = {
  ok: boolean;
  last_owner: string[];
  kept: string[];
  market_shops: string[];
};
const lock = (id: string) =>
  JSON.parse(sqlValue(`select platform_private.disable_user('${id}');`)) as LockAnswer;
const unlock = (id: string) =>
  JSON.parse(sqlValue(`select platform_private.enable_user('${id}');`)) as {
    ok: boolean;
    withdrawn: string[];
  };
const locked = (id: string) =>
  sqlValue(`select disabled_at is not null from platform.users where id = '${id}';`) === "t";
const sessionsOf = (id: string) =>
  Number(sqlValue(`select count(*) from better_auth."session" where "userId" = '${id}';`));

afterAll(async () => {
  // Their memberships go with the shops.
  for (const shop of shops) await deleteTenant(shop);
  for (const user of people) await deleteUser(user);
}, 180_000);

// ---------------------------------------------------------------- the sweep

/**
 * What every function a signed-in person may call answers `userId`, and how
 * many rows of every table they may read they see, each as one line. A
 * function gets the shop's own ids by the names of its arguments; each call
 * is undone. On the new stack the functions only the platform's server may
 * call are asked as `platform_server` for the person.
 */
function sweep(ids: Record<string, string>, userId: string): Record<string, string> {
  const value = (name: string, type: string) => {
    const id = ids[name];
    if (type === "uuid") return `'${id ?? randomIds}'::uuid`;
    if (type === "uuid[]") return `array['${ids[name.replace(/s$/, "")] ?? randomIds}']::uuid[]`;
    return undefined;
  };
  const list = JSON.parse(
    sqlValue(`
      select coalesce(jsonb_agg(jsonb_build_object(
        'name', n.nspname || '.' || p.proname, 'server', not has_function_privilege('authenticated', p.oid, 'execute'),
        'args', (select coalesce(jsonb_agg(jsonb_build_array(coalesce(p.proargnames[i], ''), format_type(p.proargtypes[i - 1], null)) order by i), '[]')
          from generate_series(1, p.pronargs) i)) order by p.oid::regprocedure::text), '[]')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private') and p.prokind = 'f'
        and p.prorettype <> 'trigger'::regtype
        and (has_function_privilege('authenticated', p.oid, 'execute')
          or exists (select from pg_roles r where r.rolname = 'platform_server'
            and has_function_privilege(r.oid, p.oid, 'execute')));`),
  ) as { name: string; server: boolean; args: [string, string][] }[];
  const plain: Record<string, string> = {
    jsonb: `'{}'::jsonb`,
    text: `'x'::text`,
    integer: `1`,
    bigint: `1`,
    "integer[]": `array[1]`,
    numeric: `1`,
    boolean: `false`,
    date: `current_date`,
    "timestamp with time zone": `now()`,
    tstzrange: `tstzrange(now(), now() + interval '1 day')`,
    "platform.platform_role": `'staff'::platform.platform_role`,
    "platform.platform_role[]": `array['owner','manager','staff']::platform.platform_role[]`,
    "text[]": `array['x']`,
    bike_type: `null::public.bike_type`,
    "public.bike_type": `null::public.bike_type`,
    transmission: `null::public.transmission`,
    "public.transmission": `null::public.transmission`,
  };
  const calls = list.map((f) => {
    const args = f.args.map(([name, type]) => {
      const v = value(name, type) ?? plain[type];
      if (v === undefined) throw new Error(`${f.name}: the sweep has no value for ${name} ${type}`);
      return v;
    });
    // Everything a row of it holds, so an answer with a shop's row differs.
    return { name: f.name, server: f.server, text: `select string_agg(x::text, ' ') from ${f.name}(${args.join(", ")}) x` };
  });
  const tables = JSON.parse(
    sqlValue(`
      select jsonb_agg(c.oid::regclass::text order by 1)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('platform', 'public') and c.relkind = 'r'
        and has_table_privilege('authenticated', c.oid, 'select')
        and c.oid <> 'public.profiles'::regclass;`),
  ) as string[];
  const asked = [
    ...calls,
    ...tables.map((t) => ({ name: `table ${t}`, server: false, text: `select count(*)::text from ${t}` })),
  ];
  // The calls go in as one text, and each runs in a block of its own.
  const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;
  const run = (role: string, part: typeof asked) =>
    part.length === 0
      ? ""
      : `
    begin;
    set local lock_timeout = '3s';
    select length(set_config('mw.sweep', ${quoted(JSON.stringify(part.map((c) => [c.name, c.text])))}, true));
    select length(set_config('request.jwt.claims', '${JSON.stringify({ sub: userId, role })}', true));
    set local role ${role};
    do $sweep$
    declare
      c jsonb;
      v text;
    begin
      for c in select * from jsonb_array_elements(current_setting('mw.sweep')::jsonb) loop
        begin
          execute c ->> 1 into v;
          raise exception using errcode = 'MW001';
        exception
          when sqlstate 'MW001' then raise notice 'swept %', jsonb_build_array(c -> 0, coalesce(v, 'nothing'));
          when others then raise notice 'swept %', jsonb_build_array(c -> 0, sqlstate);
        end;
      end loop;
    end $sweep$;
    rollback;`;
  const parts = [
    run("authenticated", asked.filter((c) => !c.server)),
    run("platform_server", asked.filter((c) => c.server)),
  ];
  const { failed, stderr } = sqlWithWarnings(parts.join("\n"));
  if (failed) throw new Error(failed);
  const found: Record<string, string> = {};
  for (const line of stderr.split("\n")) {
    const at = line.indexOf("swept [");
    if (at < 0) continue;
    const [name, answer] = JSON.parse(line.slice(at + 6)) as [string, string];
    // The caller's own id and name are theirs to see, and differ between two people.
    found[name] = answer.replaceAll(userId, "<me>").replace(/"you": (null|"[^"]*")/, '"you": "<me>"');
  }
  expect(Object.keys(found)).toHaveLength(asked.length);
  return found;
}
/** An id nothing has: the same for everybody asked. */
const randomIds = randomUUID();

let shop: TestTenant;
let ids: Record<string, string>;
let stranger: TestUser;

beforeAll(async () => {
  shop = await newShop("only");
  stranger = await person("stranger");
  const bike = await vehicle(shop, 2);
  const s = await bookWithDeposit(shop, bike.id, minutes(60), minutes(60 * 24), 70_000, 20_000);
  sqlValue(`update platform.tenants set track_maintenance_costs = true where id = '${shop.id}';`);
  const one = (what: string) => sqlValue(`select ${what};`);
  ids = {
    p_tenant_id: shop.id,
    p_order_id: s.orderId,
    p_location_id: shop.locationId,
    p_product_id: bike.id,
    p_unit_id: one(`id from platform.units where product_id = '${bike.id}' limit 1`),
    p_rental_id: one(`id from platform.rentals where order_id = '${s.orderId}' limit 1`),
    p_customer_id: one(`customer_id from platform.orders where id = '${s.orderId}'`),
    p_membership_id: shop.members.staff.membershipId,
  };
}, 180_000);

describe("a shop's only owner", () => {
  it("is locked: no session, the membership kept, and the answer names the shop", async () => {
    const mine = await newShop("alone");
    const owner = mine.members.owner;
    if (NEW_STACK) expect(sessionsOf(owner.id)).toBeGreaterThan(0);
    expect(lock(owner.id)).toEqual({ ok: true, last_owner: [mine.id], kept: [], market_shops: [] });
    expect(locked(owner.id)).toBe(true);
    expect(sessionsOf(owner.id)).toBe(0);
    expect(roleIn(mine.id, owner.id)).toBe("owner");
    // Sent again: the same, and the first moment is kept.
    const at = sqlValue(`select disabled_at from platform.users where id = '${owner.id}';`);
    expect(lock(owner.id).last_owner).toEqual([mine.id]);
    expect(sqlValue(`select disabled_at from platform.users where id = '${owner.id}';`)).toBe(at);
  });

  it("every function and every table answers them as it answers a stranger", () => {
    const owner = shop.members.owner;
    const nobody = sweep(ids, stranger.id);
    const before = sweep(ids, owner.id);
    // The sweep can tell the two apart: the working owner sees the shop.
    const differs = Object.keys(before).filter((name) => before[name] !== nobody[name]);
    expect(differs).toEqual(
      expect.arrayContaining([
        "platform.order_view",
        "platform.customer_view",
        "platform.tenant_members",
        "platform.list_team_invitations",
        "platform.create_team_invitation",
        "platform.set_member_role",
        "platform.remove_member",
        "platform_private.is_member",
        "platform_private.has_role",
        "platform_private.my_role",
        "platform_private.my_tenant_ids",
        "platform_private.job_cost_tenant_ids",
        "table platform.orders",
        "table platform.memberships",
        "table platform.tenants",
      ]),
    );
    expect(differs.length).toBeGreaterThan(60);

    expect(lock(owner.id).last_owner).toEqual([shop.id]);
    try {
      expect(sweep(ids, owner.id)).toEqual(nobody);
    } finally {
      unlock(owner.id);
    }
    expect(sweep(ids, owner.id)["table platform.orders"]).toBe(before["table platform.orders"]);
  });

  it("while they are locked a link they made is dead, and nobody joins by it", async () => {
    const mine = await newShop("links");
    const joiner = await person("joiner");
    const link = await linkFrom(mine.members.owner, mine.id, "manager");
    lock(mine.members.owner.id);
    expect(stateOf(link.id)).toBe("dead");
    expect(await check(joiner, link.token)).toMatchObject({ state: "dead" });
    expect(await accept(joiner, link)).toEqual({ state: "dead" });
    expect(roleIn(mine.id, joiner.id)).toBe("none");
    expect((await invite(mine.members.owner, mine.id, "staff")).answer).toEqual({
      ok: false,
      reason: "not_allowed",
    });
  });

  it("does not count as the other owner: the last working one is neither removed nor demoted; the locked one can be removed", async () => {
    const mine = await newShop("second");
    const first = mine.members.owner;
    lock(first.id);
    const second = await person("second");
    const membership = await join(mine, second, "owner");
    const refused = async (call: PromiseLike<{ error: { message: string } | null }>) =>
      expect((await call).error?.message).toContain("A shop needs at least one owner");
    await refused(second.db.rpc("remove_member", { p_membership_id: membership }));
    await refused(second.db.rpc("set_member_role", { p_membership_id: membership, p_role: "manager" }));
    await refused(serviceClient().from("memberships").delete().eq("id", membership));
    expect(roleIn(mine.id, second.id)).toBe("owner");
    const { error } = await second.db.rpc("remove_member", { p_membership_id: first.membershipId });
    expect(error).toBeNull();
    expect([roleIn(mine.id, first.id), roleIn(mine.id, second.id)]).toEqual(["none", "owner"]);
  });

  it("gets none of the shop's mail; the shop's other managers still do", async () => {
    const mine = await newShop("mail");
    const { owner, manager } = mine.members;
    const addresses = () =>
      JSON.parse(sqlValue(`select platform_private.outbox_addresses('${mine.id}', 'shop', null);`)) as string[];
    expect(addresses()).toEqual([owner.email, manager.email].sort());
    lock(owner.id);
    expect(addresses()).toEqual([manager.email]);
    unlock(owner.id);
    expect(addresses()).toHaveLength(2);
  });
});

describe("others", () => {
  it("of two owners, one is locked: their membership goes and nothing is kept", async () => {
    const mine = await newShop("two");
    const other = await person("owner2");
    await join(mine, other, "owner");
    expect(lock(other.id)).toEqual({ ok: true, last_owner: [], kept: [], market_shops: [] });
    expect([roleIn(mine.id, other.id), roleIn(mine.id, mine.members.owner.id)]).toEqual(["none", "owner"]);
  });

  it("a shop another session holds is kept, the lock holds all the same, and sent again it goes", async () => {
    const mine = await newShop("busy");
    const free = await newShop("free");
    const other = await person("busy-owner");
    await join(mine, other, "owner");
    await join(free, other, "staff");
    const gate = await closedGate();
    const marker = `lock-busy-${tag}`;
    const holder = sqlBackground(
      ["begin;", `select 1 from platform.tenants where id = '${mine.id}' for no key update;`, gate.wait(marker), "commit;"].join("\n"),
    );
    await holding(marker, holder);
    try {
      expect(lock(other.id)).toEqual({ ok: true, last_owner: [], kept: [mine.id], market_shops: [] });
    } finally {
      await gate.open();
    }
    await holder;
    expect(locked(other.id)).toBe(true);
    expect([roleIn(mine.id, other.id), roleIn(free.id, other.id)]).toEqual(["owner", "none"]);
    expect(lock(other.id)).toEqual({ ok: true, last_owner: [], kept: [], market_shops: [] });
    expect(membershipOf(mine.id, other.id)).toBe("");
  });

  it("the only owner of a Moto Mangos shop is locked too: that membership goes, and the answer names the shop", async () => {
    const vendor = await person("vendor");
    const market = sqlValue(`
      insert into public.shops (name, slug) values ('Lock ${tag}', 'lock-${tag}') returning id;`).split("\n")[0]!;
    try {
      sqlValue(`insert into public.shop_members (shop_id, user_id, role) values ('${market}', '${vendor.id}', 'owner');`);
      // Not locked: the rule of the last owner stands.
      expect(sql(`delete from public.shop_members where user_id = '${vendor.id}';`).failed).toContain(
        "a shop must keep at least one owner",
      );
      expect(lock(vendor.id)).toEqual({ ok: true, last_owner: [], kept: [], market_shops: [market] });
      expect(sqlValue(`select count(*) from public.shop_members where shop_id = '${market}';`)).toBe("0");
    } finally {
      sqlValue(`delete from public.shops where id = '${market}';`);
    }
  });

  it("a platform admin and a Moto Mangos admin lose both", async () => {
    const admin = await person("admin");
    sqlValue(`
      insert into platform.platform_admins (user_id) values ('${admin.id}');
      update public.profiles set role = 'admin' where id = '${admin.id}';`);
    lock(admin.id);
    expect(
      sqlValue(`
        select (select count(*) from platform.platform_admins where user_id = '${admin.id}') || ' '
          || (select role from public.profiles where id = '${admin.id}');`),
    ).toBe("0 customer");
  });

  it("an id that is no user is refused by both (P0002)", () => {
    for (const name of ["disable_user", "enable_user"])
      expect(sql(`select platform_private.${name}('${randomUUID()}');`).failed, name).toContain("user_not_found");
  });
});

describe("unlocking", () => {
  it("the membership works again; every open link they made is withdrawn in their own name, marked as the unlock's; settled links stay as they were", async () => {
    const mine = await newShop("back");
    const { owner } = mine.members;
    const joiner = await person("used");
    const used = await linkFrom(owner, mine.id, "driver");
    expect(await accept(joiner, used)).toMatchObject({ state: "joined" });
    const withdrawn = await linkFrom(owner, mine.id, "staff", { note: "Withdrawn" });
    await withdraw(owner, withdrawn.id);
    const ranOut = await linkFrom(owner, mine.id, "staff", { note: "Ran out" });
    age(ranOut.id, "4 days");
    const managers = await linkFrom(mine.members.manager, mine.id, "staff");
    const open = await linkFrom(owner, mine.id, "manager", { note: "For a friend" });
    const settled = [used, withdrawn, ranOut, managers].map((l) => rowOf(l.id));

    lock(owner.id);
    // As in the SQL editor: nobody is signed in.
    expect(unlock(owner.id)).toEqual({ ok: true, withdrawn: [open.id] });
    expect(locked(owner.id)).toBe(false);
    expect(rowOf(open.id)).toBe("manager|false|true|-");
    expect(stateOf(open.id)).toBe("withdrawn");
    expect(sqlValue(`select withdrawn_by from platform.team_invitations where id = '${open.id}';`)).toBe(owner.id);
    expect(
      sqlValue(`
        select coalesce(actor::text, 'nobody') || ' ' || after::text from platform.audit_events
        where tenant_id = '${mine.id}' and entity_id = '${open.id}' and action = 'withdrawn';`),
    ).toBe('nobody {"by": "unlock", "role": "manager"}');
    expect([used, withdrawn, ranOut, managers].map((l) => rowOf(l.id))).toEqual(settled);
    expect(stateOf(managers.id)).toBe("open");

    const { data } = await owner.db.from("memberships").select("id").eq("tenant_id", mine.id);
    expect(data?.length).toBe(6);
    expect((await invite(owner, mine.id, "staff")).answer.ok).toBe(true);
  });

  it("somebody who is not locked: nothing changes, their links stay open", async () => {
    const mine = await newShop("never");
    const link = await linkFrom(mine.members.owner, mine.id);
    expect(unlock(mine.members.owner.id)).toEqual({ ok: true, withdrawn: [] });
    expect(stateOf(link.id)).toBe("open");
  });

  for (const first of ["unlock", "join"] as const)
    it(`the unlock and a join by that link at one moment, the ${first} first: one waits, no deadlock, nobody joins`, async () => {
      const mine = await newShop(`race-${first}`);
      const joiner = await person(`race-${first}`);
      const link = await linkFrom(mine.members.owner, mine.id);
      lock(mine.members.owner.id);
      const gate = await closedGate();
      const [at, waits] = [`lock-gate-${first}-${tag}`, `lock-waits-${first}-${tag}`];
      const script = {
        unlock: (m: string) => `select platform_private.enable_user('${mine.members.owner.id}') /* ${m} */;`,
        join: (m: string) => `${actingAs(joiner.id)}\n${acceptSql(link, joiner.id, m)}\nreset role;`,
      };
      const second = first === "unlock" ? "join" : "unlock";
      const a = sqlBackground(["begin;", script[first](`${at}-run`), gate.wait(at), "commit;"].join("\n"));
      await holding(at, a);
      const b = sqlBackground(["begin;", script[second](waits), "commit;"].join("\n"));
      try {
        await seenWaitingForLock(waits);
      } finally {
        await gate.open();
      }
      const [one, two] = await Promise.all([a, b]);
      expect([one.failed, two.failed]).toEqual(["", ""]);
      const joined = answers((first === "join" ? one : two).out)[0];
      expect(joined).toEqual({ state: first === "join" ? "dead" : "withdrawn" });
      expect(roleIn(mine.id, joiner.id)).toBe("none");
      expect(stateOf(link.id)).toBe("withdrawn");
    });
});

describe("how often a list asks who is locked", () => {
  it("once for a whole statement, whatever its rows", async () => {
    const mine = await newShop("scans");
    sqlValue(`
      insert into platform.customers (tenant_id, full_name)
      select '${mine.id}', 'Customer ' || g from generate_series(1, 1000) g;`);
    // Scans of platform.users in this transaction, before and after one list.
    const out = sqlValue(`
      begin;
      ${actingAs(mine.members.owner.id)}
      create temp table seen (n bigint) on commit drop;
      insert into seen select seq_scan + coalesce(idx_scan, 0) from pg_stat_xact_user_tables
        where relid = 'platform.users'::regclass;
      select 'rows ' || count(*) from platform.customers;
      select 'lookups ' || (seq_scan + coalesce(idx_scan, 0) - (select n from seen)) from pg_stat_xact_user_tables
        where relid = 'platform.users'::regclass;
      commit;`);
    expect(out).toContain("rows 1000");
    expect(out).toContain("lookups 1");
  });
});
