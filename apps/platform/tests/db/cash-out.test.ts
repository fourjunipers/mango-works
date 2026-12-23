/**
 * platform.cash_out_by_kind(): cash paid out of the drawer, by kind and by
 * day (migration 20270101003020_platform_money_owed; the plan's section 4).
 * Voided expenses are left out; the day is the location's own, as
 * cash_moves() has it, and a test holds the two together.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  deleteTenant,
  serviceClient,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { addLocation, byHand, report, salesShop, satang } from "./sales";

type CashOut = {
  ok: boolean;
  reason?: string;
  currency: string;
  filters: { from: string; to: string; location_id: string | null };
  total: number;
  count: number;
  by_kind: { kind: string; amount: number; count: number }[];
  by_day: { day: string; amount: number; count: number }[];
};

let shop: TestTenant;
let other: TestTenant;
let york: string;

/** An expense through the real function, then dated. */
async function spent(
  kind: string,
  baht: number,
  at: string,
  location = shop.locationId,
) {
  const { data, error } = await shop.members.staff.db.rpc(
    "record_cash_expense" as never,
    {
      p_tenant_id: shop.id,
      p_expense: {
        location_id: location,
        amount: satang(baht),
        category: kind,
        description: "Test",
        idempotency_key: randomUUID(),
      },
    } as never,
  );
  if (error) throw new Error((error as { message: string }).message);
  const answer = data as unknown as { ok: boolean; expense_id: string };
  expect(answer).toMatchObject({ ok: true });
  byHand(
    `update platform.cash_expenses set at = '${at}' where id = '${answer.expense_id}';`,
  );
  return answer.expense_id;
}
async function cashOut(
  from: string,
  to: string,
  more: Record<string, unknown> = {},
): Promise<CashOut> {
  const { data, error } = await report<CashOut>(
    shop.members.owner.db,
    "cash_out_by_kind",
    shop,
    { from, to, ...more },
  );
  if (error) throw new Error(`${error.code} ${error.message}`);
  expect(data).toMatchObject({ ok: true });
  return data!;
}

beforeAll(async () => {
  [shop, other] = await Promise.all([
    salesShop("cash-out"),
    salesShop("cash-out-b"),
  ]);
  york = addLocation(shop, "New York", "America/New_York");
}, 60_000);
afterAll(() => Promise.all([deleteTenant(shop), deleteTenant(other)]));

describe("the plan's example", () => {
  it("fuel 240.00, parts 1,150.50, other 99.50: 1,490.00; what was voided is left out, a kind with nothing stands at 0", async () => {
    await spent("fuel", 200, "2026-05-10T10:00:00+07:00");
    await spent("fuel", 40, "2026-05-11T10:00:00+07:00");
    await spent("parts", 1150.5, "2026-05-11T11:00:00+07:00");
    await spent("other", 99.5, "2026-05-12T10:00:00+07:00");
    const typedTwice = await spent("fuel", 40, "2026-05-11T10:01:00+07:00");
    const voided = await shop.members.owner.db.rpc(
      "void_cash_expense" as never,
      {
        p_tenant_id: shop.id,
        p_expense_id: typedTwice,
        p_reason: "Typed twice",
      } as never,
    );
    expect(voided.data).toMatchObject({ ok: true });
    const got = await cashOut("2026-05-10", "2026-05-12");
    expect(got).toEqual({
      ok: true,
      currency: "THB",
      filters: { from: "2026-05-10", to: "2026-05-12", location_id: null },
      total: satang(1490),
      count: 4,
      by_kind: [
        { kind: "fuel", amount: satang(240), count: 2 },
        { kind: "parts", amount: satang(1150.5), count: 1 },
        { kind: "supplies", amount: 0, count: 0 },
        { kind: "repair", amount: 0, count: 0 },
        { kind: "delivery", amount: 0, count: 0 },
        { kind: "other", amount: satang(99.5), count: 1 },
      ],
      by_day: [
        { day: "2026-05-10", amount: satang(200), count: 1 },
        { day: "2026-05-11", amount: satang(1190.5), count: 2 },
        { day: "2026-05-12", amount: satang(99.5), count: 1 },
      ],
    });
  });

  it("the kinds are exactly those an expense can have", async () => {
    const allowed = sqlValue(
      `select pg_get_constraintdef(oid) from pg_constraint where conname = 'cash_expenses_category_check';`,
    );
    const got = await cashOut("2024-01-01", "2024-01-01");
    expect(got.by_kind.map((k) => k.kind).sort()).toEqual(
      [...allowed.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort(),
    );
    expect(got).toMatchObject({ total: 0, count: 0, by_day: [] });
  });
});

describe("the day is the location's own", () => {
  it("23:59:30 and 00:00:30 in Bangkok are two days; 23:30 in New York is that day there, though it is the next in Bangkok", async () => {
    await spent("fuel", 1, "2026-06-10T23:59:30+07:00");
    await spent("fuel", 2, "2026-06-11T00:00:30+07:00");
    await spent("repair", 4, "2026-06-10T23:30:00-04:00", york);
    expect((await cashOut("2026-06-10", "2026-06-10")).total).toBe(satang(5));
    expect((await cashOut("2026-06-11", "2026-06-11")).total).toBe(satang(2));
    expect(
      (await cashOut("2026-06-10", "2026-06-11", { location_id: york })).total,
    ).toBe(satang(4));
    expect(
      (
        await cashOut("2026-06-10", "2026-06-11", {
          location_id: shop.locationId,
        })
      ).total,
    ).toBe(satang(3));
  });

  it("the widest zones: 00:10 at +14 and 23:50 at -11 of the same date are both on it", async () => {
    const east = addLocation(shop, "East", "Pacific/Kiritimati");
    const west = addLocation(shop, "West", "Pacific/Pago_Pago");
    await spent("fuel", 8, "2026-07-10T00:10:00+14:00", east);
    await spent("fuel", 16, "2026-07-10T23:50:00-11:00", west);
    expect((await cashOut("2026-07-10", "2026-07-10")).total).toBe(satang(24));
    expect((await cashOut("2026-07-09", "2026-07-09")).total).toBe(0);
    expect((await cashOut("2026-07-11", "2026-07-11")).total).toBe(0);
  });

  it("by location and day it is what cash_moves() has as paid out, also after the location's zone was changed", async () => {
    byHand(
      `update platform.locations set timezone = 'Asia/Tokyo' where id = '${york}';`,
    );
    const theirs = JSON.parse(
      sqlValue(`
        select jsonb_agg(x order by x ->> 'day') from (
          select jsonb_build_object('day', m.business_date, 'amount', -sum(m.amount), 'count', count(*)) as x
          from platform.locations l
          cross join lateral platform_private.cash_moves('${shop.id}', l.id, false, '2026-01-01Z') m
          where l.tenant_id = '${shop.id}' and m.bucket = 'cash_paid_out'
          group by m.business_date) y;`),
    );
    expect(theirs.length).toBeGreaterThan(5);
    expect((await cashOut("2026-01-01", "2026-12-31")).by_day).toEqual(theirs);
  });
});

describe("who may ask, and what is refused", () => {
  const MAY = { from: "2026-05-01", to: "2026-05-31" };
  const ask = (
    who: keyof TestTenant["members"],
    filters: unknown = MAY,
    from = shop,
  ) => report<CashOut>(from.members[who].db, "cash_out_by_kind", shop, filters);

  it.each(["owner", "manager"] as const)("the %s: yes", async (role) => {
    expect((await ask(role)).data).toMatchObject({ ok: true });
  });
  it.each(["staff", "mechanic", "driver"] as const)(
    "the %s: not_allowed",
    async (role) => {
      expect((await ask(role)).data).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    },
  );
  it("another shop's owner: not_allowed; another shop's location: not_found; the server: no right to call it", async () => {
    expect((await ask("owner", MAY, other)).data).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(
      (await ask("owner", { ...MAY, location_id: other.locationId })).data,
    ).toEqual({ ok: false, reason: "not_found" });
    expect(
      (await report(serviceClient(), "cash_out_by_kind", shop, MAY)).error,
    ).toMatchObject({ code: "42501" });
  });
  it.each([
    ["no filters", null],
    ["no end", { from: "2026-05-01" }],
    ["an end before the start", { from: "2026-05-02", to: "2026-05-01" }],
    ["367 days", { from: "2026-01-01", to: "2027-01-02" }],
    ["30 February", { from: "2026-02-30", to: "2026-03-01" }],
    ["a filter nobody knows", { ...MAY, method: "cash" }],
    ["a place that is no id", { ...MAY, location_id: "Patong" }],
  ])("refused: %s", async (_name, filters) => {
    expect((await ask("owner", filters)).error).toMatchObject({
      code: "22023",
      message: "invalid_request",
    });
  });
});
