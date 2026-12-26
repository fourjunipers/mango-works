/**
 * The 16 price-writing functions (the first 14, and the two that type an
 * extra charge, 20270101002950) and `platform_server` (neon-move-plan.md
 * §8a point 7, trials; PR 2e). Runs on both stacks.
 *
 * On the new stack the Neon-only step (supabase/neon-only/
 * 20261220000100_platform_server_grants.sql, PR 2f) revokes the 14
 * from `authenticated` and grants them to `platform_server`, which the
 * platform's server will name in a token carrying the staff member's id.
 * Inside the functions that caller is judged as a member, exactly as
 * `authenticated` is on Supabase today. So, for each of the 14, a mechanic,
 * a member of another shop, a user with no membership and a call with no
 * `sub` get the same answer through `platform_server` on the new stack as
 * through their own token on Supabase (EXPECTED below, one table for both),
 * and nothing is written. On the new stack their own token is refused
 * (42501) on all 14, and `platform_server` can read or write no table and
 * call nothing in platform_private.
 *
 * Row 5.3 adds §8a point 7's cases this file lacked: an owner and a manager
 * are accepted on each of the 14 (through `platform_server` on the new
 * stack, through their own token on Supabase, where `authenticated` is
 * still accepted), and the price-change, waive and edit-time permissions
 * refuse through `platform_server` exactly as through `authenticated`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRICE_WRITERS, type PriceWriter } from "@mango/db/price-writers";
import {
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  NEW_STACK,
  orderWithRental,
  ownTokenClient,
  platformServerClient,
  sql,
  sqlValue,
  type Db,
  type TestTenant,
  type TestUser,
} from "./helpers";
import { vehicle } from "./order-status";

let shop: TestTenant;
let other: TestTenant;
let outsider: TestUser;
let orderId: string;
let rentalId: string;
let productId: string;

/** Each function's arguments: a real order and rental of `shop`. */
function args(fn: PriceWriter): Record<string, unknown> {
  const base = { p_tenant_id: shop.id };
  switch (fn) {
    case "create_order":
      return {
        ...base,
        p_order: {
          channel: "walk_in",
          mode: "staff",
          action: "reserve",
          lines: [
            {
              product_id: productId,
              quantity: 1,
              starts_at: "2036-03-01T03:00:00Z",
              ends_at: "2036-03-02T03:00:00Z",
            },
          ],
        },
      };
    case "hold_order":
    case "reserve_order":
    case "save_order":
    case "add_to_order":
    case "change_rental_dates":
    case "change_line_price":
    case "swap_order_coupon":
      return { ...base, p_order_id: orderId, p_request: {} };
    // An extra charge typed by staff (20270101002950): the request alone.
    case "add_staff_charge":
    case "add_unit_charge":
      return { ...base, p_request: {} };
    default:
      return {
        ...base,
        p_order_id: orderId,
        p_rental_id: rentalId,
        p_request: {},
      };
  }
}

/** The SQL text of the same call. */
function callSql(fn: PriceWriter): string {
  const a = args(fn);
  const lit = (v: unknown) =>
    typeof v === "string"
      ? `'${v}'::uuid`
      : `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
  return `platform.${fn}(${Object.entries(a)
    .map(([k, v]) => `${k} => ${lit(v)}`)
    .join(", ")})`;
}

/** An answer, as one comparable word: `refused:<reason>` or `error:<code>`. */
type Answer = string;

async function viaApi(
  client: Db,
  fn: PriceWriter,
  a: Record<string, unknown> = args(fn),
): Promise<Answer> {
  const { data, error } = await client.rpc(fn as never, a as never);
  if (error) return `error:${error.code}`;
  const d = data as { ok?: boolean; reason?: string } | null;
  return d?.ok === false ? `refused:${d.reason}` : `answered:${JSON.stringify(d)}`;
}

/** The call in SQL as `role` with `claims`, rolled back. */
function viaSql(role: string, claims: object, fn: PriceWriter): Answer {
  const { out, failed } = sql(`
    \\set VERBOSITY verbose
    begin;
    select set_config('request.jwt.claims', '${JSON.stringify(claims)}', true);
    set local role ${role};
    select (${callSql(fn)})::text;
    rollback;`);
  if (failed) return `error:${/ERROR:\s+([0-9A-Z]{5}):/.exec(failed)?.[1] ?? failed}`;
  // The answer is the one JSON line; psql's tags (BEGIN, SET, ROLLBACK) are not.
  const line = out.split("\n").filter((l) => l.startsWith("{")).pop();
  if (!line) return `no answer: ${out}`;
  const d = JSON.parse(line) as { ok?: boolean; reason?: string };
  return d.ok === false ? `refused:${d.reason}` : `answered:${JSON.stringify(d)}`;
}

/** Every row the calls could write, counted for both shops. */
const written = () =>
  sqlValue(`
    select string_agg(t || '=' || n, ' ' order by t) from (
      select 'orders' t, count(*) n from platform.orders where tenant_id in ('${shop.id}', '${other.id}')
      union all select 'rentals', count(*) from platform.rentals where tenant_id in ('${shop.id}', '${other.id}')
      union all select 'reservations', count(*) from platform.reservations where tenant_id in ('${shop.id}', '${other.id}')
      union all select 'unit_blocks', count(*) from platform.unit_blocks where tenant_id in ('${shop.id}', '${other.id}')
      union all select 'order_charges', count(*) from platform.order_charges where tenant_id in ('${shop.id}', '${other.id}')
      union all select 'order_lines', count(*) from platform.order_lines where tenant_id in ('${shop.id}', '${other.id}')
      union all select 'payments', count(*) from platform.payments where tenant_id in ('${shop.id}', '${other.id}')
      union all select 'audit_events', count(*) from platform.audit_events where tenant_id in ('${shop.id}', '${other.id}')
    ) x;`);

/**
 * What each caller gets, the same on both stacks: through its own token on
 * Supabase, through `platform_server` with its id on the new stack.
 */
const refusedAll = Object.fromEntries(
  PRICE_WRITERS.map((fn) => [fn, "refused:not_allowed"]),
) as Record<PriceWriter, Answer>;
const EXPECTED: Record<"mechanic" | "otherShop" | "noMembership" | "noSub", Record<PriceWriter, Answer>> = {
  // A mechanic may not book or change an order's money; the others are not
  // members of the shop at all.
  // One he may call: add_unit_charge(), a charge typed with the bike's id
  // (Mark, 23 Dec 2026). He gets past the role to the empty request's shape.
  mechanic: { ...refusedAll, add_unit_charge: "error:22023" },
  otherShop: refusedAll,
  noMembership: refusedAll,
  noSub: refusedAll,
};

beforeAll(async () => {
  shop = await createTenant("price-writers");
  other = await createTenant("price-writers-other");
  outsider = await createUser("price-writers-outsider");
  const bike = await vehicle(shop, 1);
  productId = bike.id;
  ({ orderId, rentalId } = await orderWithRental(shop.id, {
    product_id: bike.id,
    location_id: shop.locationId,
    starts_at: "2036-02-01T03:00:00Z",
    ends_at: "2036-02-02T03:00:00Z",
  }));
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(other);
  await deleteUser(outsider);
});

describe("the 16 price-writing functions refuse the same callers on both stacks", () => {
  it("there are 16, each security definer, and on the new stack only platform_server and service_role may call them", () => {
    // On Supabase platform_server does not exist (the new stack's bootstrap
    // makes it; PR 2f makes it on Neon): nobody can call anything as it.
    expect(
      sqlValue(`select count(*) from pg_roles where rolname = 'platform_server';`),
    ).toBe(NEW_STACK ? "1" : "0");
    const server = NEW_STACK
      ? `' platform_server:' || has_function_privilege('platform_server', p.oid, 'execute')`
      : `' platform_server:false'`;
    const out = sqlValue(`
      select string_agg(p.proname || ' ' || p.prosecdef
               || ' authenticated:' || has_function_privilege('authenticated', p.oid, 'execute')
               || ${server},
             E'\\n' order by p.proname collate "C")
      from pg_proc p
      where p.pronamespace = 'platform'::regnamespace
        and p.proname in (${PRICE_WRITERS.map((f) => `'${f}'`).join(", ")});`);
    expect(out.split("\n")).toEqual(
      [...PRICE_WRITERS]
        .sort()
        .map(
          (f) =>
            `${f} true authenticated:${!NEW_STACK} platform_server:${NEW_STACK}`,
        ),
    );
  });

  it("a mechanic, another shop's member, a user with no membership and a call with no sub: the same answer, nothing written", async () => {
    const before = written();
    const answers: typeof EXPECTED = {
      mechanic: {} as Record<PriceWriter, Answer>,
      otherShop: {} as Record<PriceWriter, Answer>,
      noMembership: {} as Record<PriceWriter, Answer>,
      noSub: {} as Record<PriceWriter, Answer>,
    };
    const people = {
      mechanic: shop.members.mechanic,
      otherShop: other.members.owner,
      noMembership: outsider,
    };
    for (const fn of PRICE_WRITERS) {
      for (const [who, user] of Object.entries(people) as [
        keyof typeof people,
        TestUser,
      ][])
        answers[who][fn] = await viaApi(
          NEW_STACK ? platformServerClient(user.id) : ownTokenClient(user),
          fn,
        );
      // No sub: the role a staff call takes, with no user in its claims.
      const role = NEW_STACK ? "platform_server" : "authenticated";
      answers.noSub[fn] = viaSql(role, { role }, fn);
      if (NEW_STACK)
        expect(
          await viaApi(platformServerClient(undefined), fn),
          `${fn}: a platform_server token with no sub, through the API`,
        ).toBe(answers.noSub[fn]);
    }
    expect(answers).toEqual(EXPECTED);
    expect(written()).toBe(before);
  });

  it.runIf(NEW_STACK)("on the new stack a member's own token is refused on all 16 (42501), the owner's too, and nothing is written", async () => {
    const before = written();
    for (const fn of PRICE_WRITERS)
      for (const role of ["owner", "manager", "mechanic"] as const)
        expect(
          await viaApi(ownTokenClient(shop.members[role]), fn),
          `${fn} as ${role}`,
        ).toBe("error:42501");
    expect(written()).toBe(before);
  });
});

describe.runIf(NEW_STACK)("platform_server can do nothing else", () => {
  it("no right on any table, view or sequence in public, platform or platform_private; no USAGE on platform_private or public's objects; EXECUTE on the 16 only, beyond what PUBLIC may execute", () => {
    expect(
      sqlValue(`
        select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public', 'platform', 'platform_private')
          and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
          and (case when c.relkind = 'S'
                 then has_sequence_privilege('platform_server', c.oid, 'usage, select, update')
                 else has_table_privilege('platform_server', c.oid, 'select, insert, update, delete, truncate, references, trigger')
                   -- A right on one column is no table right (Fable's L2 on PR 168).
                   or has_any_column_privilege('platform_server', c.oid, 'select, insert, update, references')
               end);`),
    ).toBe("0");
    expect(
      sqlValue(
        `select has_schema_privilege('platform_server', 'platform_private', 'usage')::text;`,
      ),
    ).toBe("false");
    expect(
      sqlValue(`
        select string_agg(n.nspname || '.' || p.proname, ' ' order by p.proname collate "C")
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'platform', 'platform_private')
          and has_function_privilege('platform_server', p.oid, 'execute')
          and has_schema_privilege('platform_server', n.oid, 'usage')
          -- What PUBLIC may execute (the marketplace's functions from before
          -- the switch, default-grants.test.ts) everyone may: not counted.
          and not coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null);`),
    ).toBe(
      [...PRICE_WRITERS]
        .sort()
        .map((f) => `platform.${f}`)
        .join(" "),
    );
  });

  it("through the API it reads and writes no table, as the owner of the shop it names", async () => {
    const db = platformServerClient(shop.members.owner.id);
    const read = await db.from("orders").select("id").eq("tenant_id", shop.id);
    expect(read.error?.code).toBe("42501");
    const wrote = await db
      .from("customers")
      .insert({ tenant_id: shop.id, full_name: "Never" });
    expect(wrote.error?.code).toBe("42501");
    const catalog = await db.schema("public").from("stations").select("id").limit(1);
    expect(catalog.error?.code).toBe("42501");
  });

  it("in SQL it calls nothing in platform_private, the two caller functions included", () => {
    for (const call of [
      "platform_private.app_uid()",
      "platform_private.app_role()",
      `platform_private.has_role('${shop.id}', array['owner'])`,
    ]) {
      const { failed } = sql(`
        \\set VERBOSITY verbose
        begin;
        set local role platform_server;
        select ${call};
        rollback;`);
      expect(failed, call).toMatch(/ERROR:\s+42501:/);
    }
  });
});

/** A staff call as the platform's server makes it on each stack. */
const asServer = (user: TestUser) =>
  NEW_STACK ? platformServerClient(user.id) : ownTokenClient(user);

describe("the staff permissions refuse through platform_server as through authenticated (row 5.3)", () => {
  const permissions = (p: { changePrice: boolean; waive: boolean; editTime: boolean }) =>
    sql(`update platform.tenants
         set staff_can_change_price = ${p.changePrice},
             staff_can_waive_late_charge = ${p.waive},
             staff_can_edit_return_time = ${p.editTime}
         where id = '${shop.id}';`);
  const call = (role: "staff" | "owner" | "manager", fn: PriceWriter, request: object) =>
    viaApi(asServer(shop.members[role]), fn, {
      p_tenant_id: shop.id,
      p_order_id: orderId,
      p_rental_id: rentalId,
      p_request: request,
    });
  const NOT_ALLOWED = "refused:not_allowed";
  const off = { changePrice: false, waive: false, editTime: false };

  afterAll(() => permissions({ changePrice: true, waive: true, editTime: true }));

  it("staff with all three off: the time (edit_return_time), the charge (change_late_charge) and a waiver are refused not_allowed, nothing written", async () => {
    permissions(off);
    const before = written();
    expect(await call("staff", "edit_return_time", {})).toBe(NOT_ALLOWED);
    expect(await call("staff", "change_late_charge", {})).toBe(NOT_ALLOWED);
    expect(await call("staff", "change_late_charge", { waive_reason: "Regular" })).toBe(NOT_ALLOWED);
    expect(written()).toBe(before);
  });

  it("each permission lets staff past its own check only", async () => {
    permissions({ ...off, editTime: true });
    expect(await call("staff", "edit_return_time", {})).not.toBe(NOT_ALLOWED);
    expect(await call("staff", "change_late_charge", {})).toBe(NOT_ALLOWED);

    permissions({ ...off, waive: true });
    expect(await call("staff", "edit_return_time", {})).toBe(NOT_ALLOWED);
    // A waiver, with its reason: the waive permission is enough.
    expect(await call("staff", "change_late_charge", { waive_reason: "Regular" })).not.toBe(NOT_ALLOWED);
    // A price of its own: it is not.
    expect(await call("staff", "change_late_charge", {})).toBe(NOT_ALLOWED);

    permissions({ ...off, changePrice: true });
    expect(await call("staff", "change_late_charge", {})).not.toBe(NOT_ALLOWED);
    expect(await call("staff", "edit_return_time", {})).toBe(NOT_ALLOWED);
  });

  it("owners and managers need none of them", async () => {
    permissions(off);
    for (const role of ["owner", "manager"] as const) {
      expect(await call(role, "edit_return_time", {}), role).not.toBe(NOT_ALLOWED);
      expect(await call(role, "change_late_charge", {}), role).not.toBe(NOT_ALLOWED);
    }
  });
});

describe("an owner and a manager are accepted on each of the 16 (row 5.3)", () => {
  it(`through ${NEW_STACK ? "platform_server" : "their own token (authenticated is still accepted on Supabase)"}: past the caller check, never not_allowed or 42501`, async () => {
    for (const fn of PRICE_WRITERS)
      for (const role of ["owner", "manager"] as const) {
        const answer = await viaApi(asServer(shop.members[role]), fn);
        expect(answer, `${fn} as ${role}`).not.toBe("refused:not_allowed");
        expect(answer, `${fn} as ${role}`).not.toBe("error:42501");
      }
  });

  it("create_order books for the owner: the order is the shop's, made by them", async () => {
    const answer = await viaApi(asServer(shop.members.owner), "create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        lines: [
          {
            product_id: productId,
            location_id: shop.locationId,
            quantity: 1,
            starts_at: "2036-05-01T03:00:00Z",
            ends_at: "2036-05-02T03:00:00Z",
          },
        ],
      },
    });
    expect(answer).toMatch(/^answered:\{"ok":true/);
    const id = (JSON.parse(answer.slice("answered:".length)) as { order_id: string }).order_id;
    expect(
      sqlValue(`select actor from platform.audit_events where entity_id = '${id}' order by id limit 1;`),
    ).toBe(shop.members.owner.id);
  });
});
