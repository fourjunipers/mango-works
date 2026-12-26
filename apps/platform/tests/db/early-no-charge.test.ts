/**
 * Return early with "No charge" (20270101003860): what is paid stays with the
 * shop, the month the vehicle comes back in stays owed, and months not begun
 * that nobody paid are no longer owed. platform_private.early_drops() alone
 * says which those are: the window reads it (early_return_drops()), and
 * return_early() works it out again under the order's row.
 *
 * Amounts are THB minor units; a "month" is 30 days here.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { earlyReturnChargeOf, type EarlyDrop } from "@mango/booking/rental-changes";
import { changeContext, earlyReturnFor } from "@/lib/order-changes";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type TestTenant } from "./helpers";
import { addCharge, asStaff, brokenInvariants, money, serverPays, setChargeStatus, taken } from "./ledger";
import { asSeen, changeDates, chargesOf } from "./order-edits";
import { answer, customer, graceRules, pickUp, revertReturn, setGrace, vehicle } from "./order-status";
import { periodOf, returnEarly } from "./rental-changes";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 60_000 });

const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;
let shop: TestTenant;
const owner = () => shop.members.owner.db;
const staff = () => shop.members.staff.db;
const run = (statement: string) => {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
};

beforeAll(async () => {
  shop = await createTenant("early-no-charge", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  run(`update platform.tenants set staff_can_revert = true, staff_can_refund = true where id = '${shop.id}';
    insert into platform.pricing_settings (tenant_id, currency, deposit_mode) values ('${shop.id}', 'THB', 'none')
    on conflict (tenant_id) do update set deposit_mode = 'none';`);
  const { error } = await owner().rpc("save_order_settings", {
    p_tenant_id: shop.id,
    p_settings: {
      swap_options: ["remainder"],
      swap_default: "remainder",
      swap_keep_discount: false,
      leftover_options: ["credit", "refund", "no_charge"],
      leftover_default: "no_charge",
    } as never,
  });
  if (error) throw new Error(error.message);
}, 120_000);
afterAll(async () => {
  try {
    expect(brokenInvariants(shop)).toEqual([]);
  } finally {
    await deleteTenant(shop);
  }
});

type Tax = { bp: number; inclusive: boolean };
type Line = { bike: number; amount: number; tax?: Tax };
type Made = {
  orderId: string;
  rentalIds: string[];
  customerId: string;
  products: string[];
  /** The start of each month, and the end of the last. */
  bounds: Date[];
  charges: string[];
};
const taxOf = (l: Line) => {
  if (!l.tax) return 0;
  const { bp, inclusive } = l.tax;
  return Math.round((l.amount * bp) / (inclusive ? 10_000 + bp : 10_000));
};
const grossOf = (l: Line) => l.amount + (l.tax && !l.tax.inclusive ? taxOf(l) : 0);

/**
 * `bikes` rentals for `months` months, begun `days` days ago, one charge a
 * month with a line for each bike, due at its start; picked up as if at the
 * start. `lines` says another month's lines than 6,000 for each bike.
 */
async function monthly(
  bikes: number,
  months: number,
  days: number,
  more: { lines?: Line[]; grace?: number; out?: number[]; minutes?: number } = {},
): Promise<Made> {
  const start = new Date(Date.now() - days * DAY - (more.minutes ?? 0) * 60_000);
  const bounds = Array.from({ length: months + 1 }, (_, i) => new Date(start.getTime() + i * 30 * DAY));
  const products: string[] = [];
  const units: string[] = [];
  for (let i = 0; i < bikes; i++) {
    const made = await vehicle(shop);
    products.push(made.id);
    units.push(made.units[0]);
  }
  const lines = more.lines ?? products.map((_, bike) => ({ bike, amount: thb(6000) }) as Line);
  const total = lines.reduce((s, l) => s + grossOf(l), 0);
  const rates = [...new Set(lines.flatMap((l) => (l.tax ? [l.tax.bp] : [])))];
  const charge = (i: number) => ({
    kind: i === 0 ? "booking" : "period",
    priced_at: new Date().toISOString(),
    ...(i === 0 ? {} : { due_at: bounds[i].toISOString() }),
    total,
    tax_total: lines.reduce((s, l) => s + taxOf(l), 0),
    rate_groups: rates.map((bp) => {
      const of = lines.filter((l) => l.tax?.bp === bp);
      const [gross, vat] = [of.reduce((s, l) => s + grossOf(l), 0), of.reduce((s, l) => s + taxOf(l), 0)];
      return {
        rate_bp: bp,
        base: String(of.reduce((s, l) => s + l.amount, 0)),
        net: String(gross - vat),
        vat: String(vat),
        gross: String(gross),
      };
    }),
    snapshot: {
      non_taxable: lines.filter((l) => !l.tax).reduce((s, l) => s + l.amount, 0),
      charge_rules: graceRules(more.grace ?? 0),
    },
    lines: lines.map((l) => ({
      ...periodOf(l.bike, products[l.bike], bounds[i], bounds[i + 1], l.amount),
      ...(l.tax
        ? { tax_rate_bp: l.tax.bp, tax_inclusive: l.tax.inclusive, tax_amount: taxOf(l) }
        : {}),
    })),
  });
  const customerId = await customer(shop);
  setGrace(shop, more.grace ?? 0);
  const { data, error } = await staff().rpc("create_order" as never, {
    p_tenant_id: shop.id,
    p_order: {
      channel: "walk_in",
      mode: "staff",
      action: "reserve",
      customer_id: customerId,
      lines: products.map((product_id, i) => ({
        product_id,
        location_id: shop.locationId,
        starts_at: bounds[0].toISOString(),
        ends_at: bounds[months].toISOString(),
        quantity: 1,
        unit_ids: [units[i]],
      })),
      charges: Array.from({ length: months }, (_, i) => charge(i)),
    },
  } as never);
  setGrace(shop, 0);
  if (error) throw new Error(error.message);
  const made = data as unknown as { ok: boolean; order_id: string; lines: { rental_id: string }[] };
  if (!made.ok) throw new Error(JSON.stringify(data));
  const rentalIds = made.lines.map((l) => l.rental_id);
  const out = (more.out ?? products.map((_, i) => i)).map((i) => rentalIds[i]);
  expect(await answer(pickUp(staff(), shop, made.order_id, { rental_ids: out }))).toMatchObject({ ok: true });
  run(`update platform.rentals set picked_up_at = starts_at where order_id = '${made.order_id}' and picked_up_at is not null;`);
  return {
    orderId: made.order_id,
    rentalIds,
    customerId,
    products,
    bounds,
    charges: sqlValue(
      `select string_agg(id::text, ',' order by coalesce(due_at, created_at - interval '1 year')) from platform.order_charges where order_id = '${made.order_id}';`,
    ).split(","),
  };
}

type Drops = {
  ok: boolean;
  lines: EarlyDrop[];
  changed: boolean;
  open: string;
  paid: string;
};
async function drops(orderId: string, rentalId: string, at: Date): Promise<Drops> {
  const { data, error } = await staff().rpc("early_return_drops", {
    p_tenant_id: shop.id,
    p_order_id: orderId,
    p_rental_id: rentalId,
    p_at: at.toISOString(),
  });
  if (error) throw new Error(error.message);
  return data as unknown as Drops;
}
const droppedOf = (d: Drops) => d.lines.reduce((s, l) => s + Number(l.gross), 0);

const requestOf = (d: Drops, at: Date, grace = 0) => ({
  returned_at: at.toISOString(),
  priced_at: at.toISOString(),
  charge: earlyReturnChargeOf({
    pricedAt: at.toISOString(),
    taxInclusive: true,
    leftover: "no_charge",
    credits: [],
    drops: d.lines,
    chargeRules: graceRules(grace) as never,
  }),
});
/** Read and pressed, as the window does. */
async function back(o: Made, bike: number, grace = 0) {
  const at = new Date(Date.now() - 1000);
  const read = await drops(o.orderId, o.rentalIds[bike], at);
  const done = await answer(
    returnEarly(staff(), shop, o.orderId, o.rentalIds[bike], requestOf(read, at, grace) as never),
  );
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  return { dropped: droppedOf(read), read, done };
}

/**
 * [due now, due later, credit] in baht, as Money owed has it; the order's
 * money and the customer's page must say the same.
 */
async function owed(orderId: string) {
  const { data, error } = await owner().rpc("money_owed" as never, {
    p_tenant_id: shop.id,
    p_filters: { page_size: 100 },
  } as never);
  if (error) throw new Error((error as { message: string }).message);
  const row = (
    data as unknown as { rows: { order_id: string; due_now: number; due_later: number; credit: number }[] }
  ).rows.find((r) => r.order_id === orderId) ?? { due_now: 0, due_later: 0, credit: 0 };
  const m = await money(shop, orderId);
  expect([m.open, m.credit]).toEqual([row.due_now + row.due_later, row.credit]);
  expect(
    sqlValue(
      `select m.open || '|' || m.credit from platform.orders o cross join lateral platform_private.customer_order_money(o.tenant_id, o.customer_id) m where o.id = '${orderId}' and m.order_id = o.id;`,
    ),
  ).toBe(`${m.open}|${m.credit}`);
  return [row.due_now / 100, row.due_later / 100, row.credit / 100];
}
/** What is placed on each live charge, by the order's months. */
const placed = (o: Made) =>
  o.charges.map((id) =>
    Number(sqlValue(`select coalesce(sum(amount), 0) from platform.payment_allocations where charge_id = '${id}';`)) / 100,
  );
/** Everything a return writes, as one text. */
const written = (orderId: string) =>
  sqlValue(`select concat_ws('#',
    (select string_agg(n::text, '|' order by n.id) from platform.rentals n where n.order_id = '${orderId}'),
    (select string_agg(c::text, '|' order by c.id) from platform.order_charges c where c.order_id = '${orderId}'),
    (select string_agg(l::text, '|' order by l.id) from platform.order_lines l where l.order_id = '${orderId}'),
    (select string_agg(p::text, '|' order by p.id) from platform.payments p where p.order_id = '${orderId}'),
    (select string_agg(a::text, '|' order by a.id) from platform.payment_allocations a where a.order_id = '${orderId}'));`);

describe("what is no longer owed", () => {
  it("two bikes, three months, the first paid: A back, 12,000 stay owed for B; B back the same day, nothing", async () => {
    const o = await monthly(2, 3, 10);
    await serverPays(shop, o.orderId, thb(12_000));
    expect(await owed(o.orderId)).toEqual([0, 24_000, 0]);
    expect((await back(o, 0)).dropped).toBe(thb(12_000));
    expect(await owed(o.orderId)).toEqual([0, 12_000, 0]);
    expect(placed(o)).toEqual([12_000, 6_000, 6_000]);
    expect((await back(o, 1)).dropped).toBe(thb(12_000));
    expect(await owed(o.orderId)).toEqual([0, 0, 0]);
  });

  it("day 40 of three months, the first paid: the second month is owed now, the third no more", async () => {
    const o = await monthly(1, 3, 40);
    await serverPays(shop, o.orderId, thb(6_000));
    expect(await owed(o.orderId)).toEqual([6_000, 6_000, 0]);
    expect((await back(o, 0)).dropped).toBe(thb(6_000));
    expect(await owed(o.orderId)).toEqual([6_000, 0, 0]);
  });

  it("back within the paid month: nothing owed, nothing to give back, the 6,000 stay paid", async () => {
    const o = await monthly(1, 3, 29);
    await serverPays(shop, o.orderId, thb(6_000));
    const { read } = await back(o, 0);
    expect(read).toMatchObject({ changed: false, paid: String(thb(6_000)) });
    expect(await owed(o.orderId)).toEqual([0, 0, 0]);
    expect((await money(shop, o.orderId)).paid).toBe(thb(6_000));
  });

  it("3,000 of month 2's 12,000 paid: 3,000 open once A is back; B back: 0 open, the 3,000 stay paid", async () => {
    const o = await monthly(2, 2, 10);
    await serverPays(shop, o.orderId, thb(15_000));
    expect((await back(o, 0)).dropped).toBe(thb(6_000));
    expect(await owed(o.orderId)).toEqual([0, 3_000, 0]);
    expect((await back(o, 1)).dropped).toBe(thb(3_000));
    expect(await owed(o.orderId)).toEqual([0, 0, 0]);
    expect((await money(shop, o.orderId)).paid).toBe(thb(15_000));
  });

  it("one charge for the whole time has begun: it stays owed", async () => {
    const o = await monthly(1, 1, 3);
    await serverPays(shop, o.orderId, thb(500));
    expect((await back(o, 0)).read.lines).toEqual([]);
    expect(await owed(o.orderId)).toEqual([5_500, 0, 0]);
  });

  it("the first month, back within the grace: still owed; a second month begun within the grace is not", async () => {
    const first = await monthly(1, 2, 0, { grace: 60, minutes: 20 });
    expect((await back(first, 0, 60)).dropped).toBe(thb(6_000));
    expect(await owed(first.orderId)).toEqual([6_000, 0, 0]);
    const second = await monthly(1, 2, 30, { grace: 60, minutes: 20 });
    expect((await back(second, 0, 60)).dropped).toBe(thb(6_000));
    expect(await owed(second.orderId)).toEqual([6_000, 0, 0]);
    const late = await monthly(1, 2, 30, { grace: 60, minutes: 70 });
    expect((await back(late, 0, 60)).dropped).toBe(0);
    expect(await owed(late.orderId)).toEqual([12_000, 0, 0]);
  });

  it("an older open charge keeps its 500", async () => {
    const o = await monthly(1, 2, 10);
    const damage = await addCharge(shop, o.orderId, { kind: "staff_charge", total: thb(500) });
    await serverPays(shop, o.orderId, thb(6_000));
    const before = Number(sqlValue(`select coalesce(sum(amount), 0) from platform.payment_allocations where charge_id = '${damage}';`));
    expect((await back(o, 0)).dropped).toBe(thb(6_000));
    expect(Number(sqlValue(`select coalesce(sum(amount), 0) from platform.payment_allocations where charge_id = '${damage}';`))).toBe(before);
    expect(await owed(o.orderId)).toEqual([500, 0, 0]);
  });

  it("nothing of it is money that moved: the sales reports have the same rows", async () => {
    const o = await monthly(1, 2, 10);
    await serverPays(shop, o.orderId, thb(6_000));
    const moves = () =>
      sqlValue(
        `select count(*) || '|' || coalesce(md5(string_agg(m::text, '~' order by m::text)), '') from platform_private.sales_moves('${shop.id}', '2035-01-01', '2035-03-01', null) m where m.order_id = '${o.orderId}';`,
      );
    const before = moves();
    expect(before.startsWith("0|")).toBe(false);
    await back(o, 0);
    expect(moves()).toBe(before);
  });
});

describe("a price that was changed after a payment", () => {
  it("a live difference names the month: it stays owed, and the window is told; the difference voided: dropped", async () => {
    const [kept, gone] = [await monthly(1, 2, 10), await monthly(1, 2, 10)];
    for (const o of [kept, gone]) {
      await serverPays(shop, o.orderId, thb(7_000));
      const difference = await addCharge(shop, o.orderId, {
        kind: "difference",
        total: thb(300),
        due_at: o.bounds[1].toISOString(),
        snapshot: { difference_of: [o.charges[1]] },
      });
      if (o === gone) await setChargeStatus(difference, "void");
    }
    const { read } = await back(kept, 0);
    expect(read).toMatchObject({ lines: [], changed: true, open: String(thb(5_300)) });
    expect(await owed(kept.orderId)).toEqual([0, 5_300, 0]);
    expect((await back(gone, 0)).read).toMatchObject({ changed: false });
    expect(await owed(gone.orderId)).toEqual([0, 0, 0]);
  });
});

describe("VAT", () => {
  it.each([
    ["in the price", true],
    ["on top of the price", false],
  ] as const)("two rates on one month, %s: each rate's own VAT comes off, to the satang", async (_, inclusive) => {
    const lines: Line[] = [
      { bike: 0, amount: 599_999, tax: { bp: 700, inclusive } },
      { bike: 1, amount: 333_333, tax: { bp: 700, inclusive } },
      { bike: 1, amount: 100_001, tax: { bp: 1000, inclusive } },
    ];
    const o = await monthly(2, 3, 10, { lines });
    const month = lines.reduce((s, l) => s + grossOf(l), 0);
    await serverPays(shop, o.orderId, month);
    const a = await back(o, 0);
    expect(a.dropped).toBe(2 * grossOf(lines[0]));
    expect(Number(a.read.lines[0].tax_amount)).toBe(taxOf(lines[0]));
    expect((await money(shop, o.orderId)).open).toBe(2 * (month - grossOf(lines[0])));
    // Part of what is left is paid: the part taken off carries its share.
    await serverPays(shop, o.orderId, 100_000);
    const b = await back(o, 1);
    expect(b.dropped).toBe(2 * (month - grossOf(lines[0])) - 100_000);
    const vat = JSON.parse(
      sqlValue(
        `select jsonb_agg(jsonb_build_array(x.rate_bp, x.gross, x.placed)) from platform.order_charges c cross join lateral platform_private.charge_parts(c.id) x where c.order_id = '${o.orderId}' and c.status <> 'void';`,
      ),
    ) as [number, number, number][];
    for (const [rate, gross, put] of vat) expect(put, `rate ${rate}`).toBe(gross);
    expect((await money(shop, o.orderId)).open).toBe(0);
  });
});

describe("Confirm works it out again", () => {
  it("somebody paid since the window: charges_changed, nothing written, no mark left", async () => {
    const o = await monthly(1, 2, 10);
    await serverPays(shop, o.orderId, thb(6_000));
    const at = new Date(Date.now() - 1000);
    const read = await drops(o.orderId, o.rentalIds[0], at);
    await serverPays(shop, o.orderId, thb(1_000));
    const before = written(o.orderId);
    expect(
      await answer(returnEarly(staff(), shop, o.orderId, o.rentalIds[0], requestOf(read, at) as never)),
    ).toEqual({ ok: false, reason: "charges_changed" });
    // No lines at all, although a month is still to drop.
    expect(
      await answer(
        returnEarly(staff(), shop, o.orderId, o.rentalIds[0], requestOf({ ...read, lines: [] }, at) as never),
      ),
    ).toEqual({ ok: false, reason: "charges_changed" });
    expect(written(o.orderId)).toBe(before);
    expect((await back(o, 0)).dropped).toBe(thb(5_000));
    expect(await owed(o.orderId)).toEqual([0, 0, 0]);
  });

  it("a line for the month that has begun is a wrong request", async () => {
    const o = await monthly(1, 2, 10);
    const at = new Date(Date.now() - 1000);
    const read = await drops(o.orderId, o.rentalIds[0], at);
    const begun = { ...read.lines[0], period_start: at.toISOString(), period_end: o.bounds[1].toISOString() };
    const { error } = await returnEarly(
      staff(), shop, o.orderId, o.rentalIds[0], requestOf({ ...read, lines: [begun] }, at) as never,
    );
    expect(error).toMatchObject({ message: "invalid_charge" });
  });

  it("the mark ends with the call's own charge: a credit stored later in the same transaction is placed as always", async () => {
    const o = await monthly(1, 2, 10);
    const at = new Date(Date.now() - 1000);
    const request = JSON.stringify(requestOf(await drops(o.orderId, o.rentalIds[0], at), at)).replaceAll("'", "''");
    const out = sqlValue(`
      begin;
      set local request.jwt.claims = '{"role":"service_role"}';
      select 'answer ' || (platform.return_early('${shop.id}', '${o.orderId}', '${o.rentalIds[0]}', '${request}'::jsonb) ->> 'ok');
      select 'mark [' || coalesce(current_setting('platform.early_drop', true), '') || ']';
      rollback;`);
    expect(out).toContain("answer true");
    expect(out).toContain("mark []");
  });

  it("who may read it: staff yes; a mechanic, another shop and nobody no", async () => {
    const o = await monthly(1, 2, 10);
    const args = {
      p_tenant_id: shop.id, p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_at: new Date().toISOString(),
    };
    expect((await staff().rpc("early_return_drops", args)).data).toMatchObject({ ok: true });
    expect((await shop.members.mechanic.db.rpc("early_return_drops", args)).data).toMatchObject({ ok: false });
    expect(
      (await staff().rpc("early_return_drops", { ...args, p_rental_id: randomUUID() })).data,
    ).toEqual({ ok: false, reason: "not_out" });
    const other = await createTenant("early-no-charge-other");
    try {
      expect((await other.members.owner.db.rpc("early_return_drops", args)).data).toMatchObject({ ok: false });
    } finally {
      await deleteTenant(other);
    }
  });
});

describe("afterwards", () => {
  it("both back, then A's return undone: A's 12,000 are owed again, B's are not", async () => {
    const o = await monthly(2, 3, 10);
    await serverPays(shop, o.orderId, thb(12_000));
    await back(o, 0);
    await back(o, 1);
    expect(await answer(revertReturn(owner(), shop, o.orderId, o.rentalIds[0]))).toMatchObject({ ok: true });
    expect(await owed(o.orderId)).toEqual([0, 12_000, 0]);
    expect(placed(o)).toEqual([12_000, 6_000, 6_000]);
  });

  it("A back, B's month paid, then A's return undone: A's 6,000 are owed, B's stay paid", async () => {
    const o = await monthly(2, 2, 10);
    await serverPays(shop, o.orderId, thb(12_000));
    await back(o, 0);
    await serverPays(shop, o.orderId, thb(6_000));
    expect(await owed(o.orderId)).toEqual([0, 0, 0]);
    expect(await answer(revertReturn(owner(), shop, o.orderId, o.rentalIds[0]))).toMatchObject({ ok: true });
    expect(await owed(o.orderId)).toEqual([0, 6_000, 0]);
  });

  it("a payment, a payment taken back and a refund later: what was dropped has not moved", async () => {
    const o = await monthly(2, 3, 10);
    await serverPays(shop, o.orderId, thb(12_000));
    await back(o, 0);
    const dropped = () =>
      sqlValue(
        `select string_agg(a.id || ' ' || a.charge_id || ' ' || a.amount, ',' order by a.id) from platform.payment_allocations a join platform.payments p on p.id = a.payment_id where a.order_id = '${o.orderId}' and p.kind = 'credit_applied';`,
      );
    const before = dropped();
    const paid = await serverPays(shop, o.orderId, thb(7_000));
    expect(dropped()).toBe(before);
    expect(await owed(o.orderId)).toEqual([0, 5_000, 0]);
    taken(
      await asStaff(owner(), "record_refund", shop, {
        order_id: o.orderId, payment_id: paid.payment_id, amount: thb(7_000), method: "cash",
      }),
    );
    expect(dropped()).toBe(before);
    expect(await owed(o.orderId)).toEqual([0, 12_000, 0]);
  });

  it("then B's dates are changed: a month with something dropped on it stays, the difference beside it", async () => {
    const o = await monthly(2, 2, 10, { out: [0] });
    await serverPays(shop, o.orderId, thb(12_000));
    await back(o, 0);
    // B, not handed over yet, for one month and a half: 3,000 of month 2.
    const half = new Date(o.bounds[1].getTime() + 15 * DAY);
    const month2 = chargesOf(o.orderId).find((c) => c.id === o.charges[1])!;
    const changed = await answer(
      changeDates(staff(), shop, o.orderId, {
        priced_as: "booked",
        rentals: [
          { rental_id: o.rentalIds[1], starts_at: o.bounds[0].toISOString(), ends_at: half.toISOString() },
        ],
        replace: [asSeen(month2)],
        charges: [
          {
            kind: "difference",
            priced_at: new Date().toISOString(),
            due_at: o.bounds[1].toISOString(),
            total: -thb(3_000),
            tax_total: 0,
            rate_groups: [],
            snapshot: { non_taxable: -thb(3_000), charge_rules: graceRules(0) },
            lines: [
              periodOf(1, o.products[1], o.bounds[1], half, thb(3_000)),
              { ...periodOf(1, o.products[1], o.bounds[1], o.bounds[2], -thb(6_000)), kind: "credit" },
            ],
          },
        ],
      }),
    );
    expect(changed, JSON.stringify(changed)).toMatchObject({ ok: true });
    expect(await owed(o.orderId)).toEqual([0, 3_000, 0]);
  });
});

describe("the page's own way, with prices of its own", () => {
  it("two bikes at 200 a day for 90 days, the first month paid: what the window says is what is stored", async () => {
    const at = new Date(Date.now() - 10 * DAY);
    const products: string[] = [];
    for (let i = 0; i < 2; i++) {
      const made = await vehicle(shop);
      const priced = await owner().rpc("save_product_pricing", {
        p_product_id: made.id,
        p_settings: { pricing_method: "per_period", price_amount: thb(200), price_period: "day" } as never,
      });
      if (priced.error) throw new Error(priced.error.message);
      products.push(made.id);
    }
    const booked = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: await customer(shop),
      lines: products.map((productId) => ({
        productId, start: at, end: new Date(at.getTime() + 90 * DAY), quantity: 1,
      })),
      idempotencyKey: randomUUID(),
    });
    if (!booked.ok) throw new Error(JSON.stringify(booked));
    const orderId = booked.booking_id;
    const rentals = booked.lines.flatMap((l) => l.rental_ids);
    expect(await answer(pickUp(staff(), shop, orderId))).toMatchObject({ ok: true });
    run(`update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`);
    const first = Number(
      sqlValue(`select total from platform.order_charges where order_id = '${orderId}' order by coalesce(due_at, created_at) limit 1;`),
    );
    await serverPays(shop, orderId, first);
    const [, later] = await owed(orderId);
    for (const [i, left] of [
      [0, later / 2],
      [1, 0],
    ] as const) {
      const now = new Date(Date.now() - 1000);
      const ctx = await changeContext(owner() as never, shop.id, orderId);
      if (!("db" in ctx)) throw new Error(JSON.stringify(ctx));
      const built = await earlyReturnFor({ ...ctx, now }, rentals[i], now, "no_charge");
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview).toMatchObject({
        leftover: "no_charge",
        noCharge: { dropped: thb(later / 2), paid: first, stays: 0 },
      });
      const done = await answer(
        returnEarly(owner(), shop, orderId, rentals[i], { ...built.request, priced_at: now.toISOString() } as never),
      );
      expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
      expect(await owed(orderId)).toEqual([0, left, 0]);
    }
  });
});
