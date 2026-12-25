import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, deleteUser, seed, userIdOf } from "./helpers";
import { psql, q } from "./psql";

/**
 * Who may write and who may read whose contacts, from the catalog and from
 * the rule itself (20270101003670).
 *
 * A visitor (anon) writes nothing in public: every form a signed-out person
 * can send goes through the server. A shop's member reads a customer's
 * profile while the vehicle is out, and for 14 days after a booking the shop
 * had agreed to; the booking's own row stays readable as before.
 */
describe("a visitor's rights in public", () => {
  it("no table and no column can be written, emptied or pointed at by anon", async () => {
    const { out, failed } = await psql(`
      select c.relname || ' ' || r.privilege
      from pg_class c, unnest(array['insert', 'update', 'delete', 'truncate', 'references', 'trigger']) as r(privilege)
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and (has_table_privilege('anon', c.oid, r.privilege)
          or (r.privilege in ('insert', 'update', 'references')
              and has_any_column_privilege('anon', c.oid, r.privilege)))
      order by 1;`);
    expect(failed).toBe("");
    expect(out).toBe("");
  });

  it("no rule lets a visitor write either", async () => {
    const { out } = await psql(`
      select tablename || ' ' || policyname from pg_policies
      where schemaname = 'public' and cmd <> 'SELECT'
        and roles && array['anon', 'public']::name[];`);
    expect(out).toBe("");
  });

  it("reading is as it was: shops, models and prices", async () => {
    const { out } = await psql(`
      select count(*) from unnest(array['shops', 'bike_models', 'price_days', 'shop_hours', 'stations', 'vehicle_types', 'reviews']) t
      where has_table_privilege('anon', ('public.' || t)::regclass, 'select');`);
    expect(out).toBe("7");
  });
});

/** Until when a shop's member reads the customer's profile, by the booking's status. */
const RULE: Record<string, "always" | "14 days" | "never"> = {
  pending_vendor: "never",
  declined: "never",
  expired: "never",
  confirmed_unpaid: "14 days",
  paid: "14 days",
  picked_up: "always",
  returned: "14 days",
  cancelled_customer: "never",
  cancelled_vendor: "never",
  cancelled_unpaid: "never",
  no_show: "never",
};

describe("a shop's member and a customer's profile", () => {
  let customer: { id: string; email: string };
  let staff: string;
  let stranger: string;

  beforeAll(async () => {
    customer = await createUser("rights-customer");
    staff = await userIdOf(seed.users.bsrStaff);
    stranger = await userIdOf(seed.users.draftOwner);
  });
  afterAll(async () => {
    await deleteUser(customer.id);
  });

  /**
   * How many of the customer's profile rows `reader` gets with these
   * bookings at BSR, and how many of the bookings. Rolled back; the triggers
   * are off, so a booking can stand in any status and time.
   */
  async function reads(
    reader: string,
    bookings: { status: string; endedDaysAgo: number }[],
  ): Promise<string> {
    const rows = bookings
      .map(
        (b) => `
        insert into public.bookings (
          id, code, customer_id, shop_id, bike_model_id, qty, start_at, end_at, mode,
          rental_total, discount, rental_after_promo, fee, due_at_shop, status, payment_method, payment_due_at)
        select ${q(randomUUID())}, translate(substr(md5(random()::text), 1, 6), '0123456789abcdef', 'GHJKMNPQRSTUVWXY'), ${q(customer.id)}, shop_id, bike_model_id, 1,
          now() - interval '${b.endedDaysAgo + 5} days', now() - interval '${b.endedDaysAgo} days', mode,
          rental_total, discount, rental_after_promo, fee, due_at_shop, ${q(b.status)}, payment_method, payment_due_at
        from public.bookings where id = ${q(seed.booking)};`,
      )
      .join("\n");
    const { out, failed } = await psql(`
      begin;
      set local session_replication_role = replica;
      ${rows}
      set local session_replication_role = origin;
      select set_config('request.jwt.claims', ${q(JSON.stringify({ sub: reader, role: "authenticated" }))}, true) is null;
      set local role authenticated;
      select 'got ' || (select count(*) from public.profiles where id = ${q(customer.id)})
        || ' ' || (select count(*) from public.bookings where customer_id = ${q(customer.id)});
      rollback;`);
    expect(failed).toBe("");
    return /^got (.*)$/m.exec(out)![1];
  }

  it("the table names every status there is", async () => {
    const { out } = await psql(
      `select string_agg(v::text, ',' order by v::text) from unnest(enum_range(null::public.booking_status)) v;`,
    );
    expect(out).toBe(Object.keys(RULE).sort().join(","));
  });

  it.each(Object.entries(RULE))(
    "%s: %s after the booked end; the booking itself always",
    async (status, rule) => {
      const at = (endedDaysAgo: number) => reads(staff, [{ status, endedDaysAgo }]);
      expect(await at(-3)).toBe(rule === "never" ? "0 1" : "1 1");
      expect(await at(13)).toBe(rule === "never" ? "0 1" : "1 1");
      expect(await at(15)).toBe(rule === "always" ? "1 1" : "0 1");
      expect(await at(30)).toBe(rule === "always" ? "1 1" : "0 1");
    },
    30_000,
  );

  it("an old booking and a new one: the new one counts", async () => {
    const old = { status: "returned", endedDaysAgo: 90 };
    expect(await reads(staff, [old])).toBe("0 1");
    expect(await reads(staff, [old, { status: "paid", endedDaysAgo: -3 }])).toBe("1 2");
    expect(await reads(staff, [old, { status: "declined", endedDaysAgo: -3 }])).toBe("0 2");
  });

  it("another shop's member gets neither", async () => {
    expect(await reads(stranger, [{ status: "picked_up", endedDaysAgo: 0 }])).toBe("0 0");
  });
});
