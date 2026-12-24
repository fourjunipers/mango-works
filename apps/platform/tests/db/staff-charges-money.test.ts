/**
 * Extra charges typed by staff (20270101002950), with figures: a charge
 * against a paid order and its deposit, free credit, money still owed, the
 * void, and every edit of the order afterwards. All edits of prices go
 * through the app's own re-price (repriceBooking()), so its list of kinds
 * is tested with the database's.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { changeContext, repriceBooking, type Repriced } from "@/lib/order-changes";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sqlValue, type Db, type TestTenant } from "./helpers";
import { addCharge, asStaff, serverPays, taken } from "./ledger";
import { addToOrder, asSeen, cancelRental, changeDates, chargesOf, plainCharge, restoreOrder, swapCoupon } from "./order-edits";
import { orderViewFrom } from "@/lib/order-view-read";
import { readOrderView } from "@/lib/order-data";
import { withStaffCharges } from "@/lib/staff-charges";
import { readStaffCharges } from "@/lib/staff-charges-data";
import { archiveSettled } from "./order-jobs";
import {
  answer,
  archiveOrder,
  between,
  cancel,
  customer,
  minutes,
  order,
  pickUp,
  returnRental,
  revertPickup,
  revertReturn,
  statusOf,
  unarchiveOrder,
  vehicle,
} from "./order-status";
import { charge, editReturnTime, periodOf, swapUnit } from "./rental-changes";
import {
  addStaffCharge,
  bringBack,
  broken,
  done,
  giveDepositBack,
  keepDeposit,
  must,
  outBike,
  pay,
  staffChargesOf,
  stored,
  sums,
  voidStaffCharge,
} from "./staff-charges";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

// The order page's reads, as the shop's staff member.
const signedIn = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => signedIn.client as Db }));

const thb = (baht: number) => baht * 100;
let shop: TestTenant;
let tokyo: TestTenant;
const staff = () => shop.members.staff.db;

beforeAll(async () => {
  [shop, tokyo] = await Promise.all([
    createTenant("extra-money", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    createTenant("extra-jpy", {
      country: "JP",
      currency: "JPY",
      locale: "ja-JP",
      timezone: "Asia/Tokyo",
    }),
  ]);
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: {
      deposit_mode: "none",
      returning_enabled: true,
      returning_percent_bp: 1000,
      returning_rentals_needed: 1,
      coupons_enabled: true,
    } as never,
  });
  if (error) throw new Error(error.message);
}, 120_000);
afterEach(() => {
  expect(broken(shop)).toEqual([]);
  expect(broken(tokyo)).toEqual([]);
});
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(tokyo)]);
});

/** 1,500.00, paid, 3,000.00 held, the bike out. */
const paidWithDeposit = () =>
  outBike(shop, { charge: thb(1500), paid: thb(1500), deposit: thb(3000) });

const damage = async (o: { orderId: string; unitId: string }, amount: number) =>
  done(
    await addStaffCharge(staff(), shop, {
      order_id: o.orderId,
      unit_id: o.unitId,
      reason: "damage",
      amount,
    }),
  );

describe("the figures: an order of 1,500.00, paid, with 3,000.00 held", () => {
  it("damage 800: open 800; keep 800: open 0, held 2,200; give 2,200 back: held 0", async () => {
    const o = await paidWithDeposit();
    await bringBack(shop, o);
    expect(await sums(shop, o.orderId)).toMatchObject({ open: 0, held: thb(3000) });
    const made = await damage(o, thb(800));
    expect(made).toMatchObject({ ok: true, amount: thb(800), open: thb(800), balance: thb(800) });
    expect(await sums(shop, o.orderId)).toMatchObject({ open: thb(800), held: thb(3000) });
    // No more than is open can be kept.
    expect((await keepDeposit(shop, o.orderId, o.depositId!, thb(801))).data).toEqual({
      ok: false,
      reason: "overpayment",
      open: thb(800),
    });
    taken(await keepDeposit(shop, o.orderId, o.depositId!, thb(800)));
    expect(await sums(shop, o.orderId)).toMatchObject({ open: 0, held: thb(2200) });
    taken(await giveDepositBack(shop, o.orderId, o.depositId!, thb(2200)));
    expect(await sums(shop, o.orderId)).toEqual({ open: 0, held: 0, credit: 0, balance: 0 });
  });

  it("what is stored: the charge under no VAT, due now, one fee line on the rental; the bike, the reason, the note and who on its own row", async () => {
    const o = await paidWithDeposit();
    const made = done(
      await addStaffCharge(staff(), shop, {
        order_id: o.orderId,
        unit_id: o.unitId,
        reason: "lost_item",
        note: "  Helmet, black  ",
        amount: thb(800),
      }),
    );
    const got = stored(String(made.charge_id));
    expect(got).toMatchObject({
      kind: "staff_charge",
      status: "open",
      total: thb(800),
      tax_total: 0,
      deposit: 0,
      due_at: null,
      rate_groups: [],
      currency: "THB",
      row: {
        tenant_id: shop.id,
        order_id: o.orderId,
        rental_id: o.rentalId,
        unit_id: o.unitId,
        reason: "lost_item",
        note: "Helmet, black",
        created_by: shop.members.staff.id,
        voided_at: null,
        voided_by: null,
        void_reason: null,
      },
    });
    expect(got.lines).toEqual([
      {
        kind: "fee",
        rental_id: o.rentalId,
        amount: thb(800),
        tax_amount: 0,
        tax_rate_bp: null,
        product_id: null,
        note: null,
        period_start: null,
      },
    ]);
    // Paid: the payment's part stands under "no VAT" (a rate of nothing).
    taken(await keepDeposit(shop, o.orderId, o.depositId!, thb(800)));
    expect(
      sqlValue(
        `select rate_groups from platform.payments where order_id = '${o.orderId}' and capture_id is not null;`,
      ),
    ).toBe('[{"net": "80000", "vat": "0", "gross": "80000", "rate_bp": null}]');
  });

  it("damage 4,000: keep 3,000, open 1,000", async () => {
    const o = await paidWithDeposit();
    await damage(o, thb(4000));
    taken(await keepDeposit(shop, o.orderId, o.depositId!, thb(3000)));
    expect(await sums(shop, o.orderId)).toMatchObject({ open: thb(1000), held: 0 });
  });

  it("500 of free credit: the credit pays 500 by itself, 300 can be kept, 2,700 goes back", async () => {
    const o = await paidWithDeposit();
    // More than the order: the server's payment is always recorded.
    await serverPays(shop, o.orderId, thb(500));
    expect(await sums(shop, o.orderId)).toMatchObject({ credit: thb(500), open: 0 });
    const made = await damage(o, thb(800));
    expect(made).toMatchObject({ amount: thb(800), open: thb(300), balance: thb(300) });
    expect(await sums(shop, o.orderId)).toMatchObject({ open: thb(300), credit: 0 });
    expect((await keepDeposit(shop, o.orderId, o.depositId!, thb(301))).data).toMatchObject({
      reason: "overpayment",
      open: thb(300),
    });
    taken(await keepDeposit(shop, o.orderId, o.depositId!, thb(300)));
    taken(await giveDepositBack(shop, o.orderId, o.depositId!, thb(2700)));
    expect(await sums(shop, o.orderId)).toEqual({ open: 0, held: 0, credit: 0, balance: 0 });
  });

  it("570 still owed on the rental: open 1,370; keeping 800 pays the 570 first, then 230 of the damage", async () => {
    const o = await outBike(shop, { charge: thb(1500), paid: thb(930), deposit: thb(3000) });
    const made = await damage(o, thb(800));
    expect(made).toMatchObject({ open: thb(800), balance: thb(1370) });
    expect(await sums(shop, o.orderId)).toMatchObject({ open: thb(1370) });
    taken(await keepDeposit(shop, o.orderId, o.depositId!, thb(800)));
    expect(chargesOf(o.orderId).map((c) => [c.kind, c.total, c.allocated])).toEqual([
      ["booking", thb(1500), thb(1500)],
      ["staff_charge", thb(800), thb(230)],
    ]);
    expect(await sums(shop, o.orderId)).toMatchObject({ open: thb(570), held: thb(2200) });
  });

  it("the deposit given back already: open 800, paid in cash", async () => {
    const o = await paidWithDeposit();
    await bringBack(shop, o);
    taken(await giveDepositBack(shop, o.orderId, o.depositId!, thb(3000)));
    await damage(o, thb(800));
    expect(await sums(shop, o.orderId)).toMatchObject({ open: thb(800), held: 0 });
    await pay(shop, o.orderId, thb(800));
    expect(await sums(shop, o.orderId)).toEqual({ open: 0, held: 0, credit: 0, balance: 0 });
  });
});

describe("void_staff_charge(), with figures", () => {
  it("nothing paid: open 0; a second press answers that it is done", async () => {
    const o = await paidWithDeposit();
    const made = await damage(o, thb(800));
    const id = String(made.charge_id);
    expect(done(await voidStaffCharge(staff(), shop, id))).toMatchObject({ ok: true });
    expect(await sums(shop, o.orderId)).toMatchObject({ open: 0, held: thb(3000) });
    expect(done(await voidStaffCharge(staff(), shop, id, "Again"))).toMatchObject({ repeat: true });
    expect(stored(id)).toMatchObject({
      status: "void",
      row: { voided_by: shop.members.staff.id, void_reason: "Typed on the wrong bike" },
    });
  });

  it("after the deposit was kept: has_payments; refund 800, then void", async () => {
    const o = await paidWithDeposit();
    const id = String((await damage(o, thb(800))).charge_id);
    const kept = taken(await keepDeposit(shop, o.orderId, o.depositId!, thb(800)));
    expect((await voidStaffCharge(staff(), shop, id)).data).toEqual({
      ok: false,
      reason: "has_payments",
    });
    expect(stored(id)).toMatchObject({ status: "open", row: { voided_at: null } });
    taken(
      await asStaff(shop.members.owner.db, "record_refund", shop, {
        order_id: o.orderId,
        amount: thb(800),
        method: "cash",
        payment_id: kept.payment_id,
        charge_id: id,
      }),
    );
    expect(await sums(shop, o.orderId)).toMatchObject({ open: thb(800) });
    done(await voidStaffCharge(staff(), shop, id));
    expect(await sums(shop, o.orderId)).toEqual({
      open: 0,
      held: thb(2200),
      credit: 0,
      balance: 0,
    });
  });

  it("a refund that fails after the void leaves everything as it was: more than is left of the payment, and one that would open a paid charge unseen", async () => {
    const o = await outBike(shop, { charge: thb(1500) });
    const id = String((await damage(o, thb(800))).charge_id);
    const paid = await pay(shop, o.orderId, thb(2300));
    const refund = (amount: number, more: Record<string, unknown> = {}) =>
      asStaff(shop.members.owner.db, "record_refund", shop, {
        order_id: o.orderId,
        amount,
        method: "cash",
        payment_id: paid.payment_id,
        ...more,
      });
    taken(await refund(thb(800), { charge_id: id }));
    done(await voidStaffCharge(staff(), shop, id));
    const before = [await sums(shop, o.orderId), chargesOf(o.orderId), stored(id)];
    expect(before[0]).toEqual({ open: 0, held: 0, credit: 0, balance: 0 });
    // Sent once more by mistake: the charge is gone, nothing is owed back.
    expect((await refund(thb(800), { charge_id: id })).data).toMatchObject({
      ok: false,
      reason: "invalid_charge",
    });
    expect((await refund(thb(800), { owed_again: 0 })).data).toMatchObject({
      ok: false,
      reason: "credit_changed",
    });
    expect((await refund(thb(1501))).data).toMatchObject({
      ok: false,
      reason: "refund_exceeds_payment",
    });
    expect([await sums(shop, o.orderId), chargesOf(o.orderId), stored(id)]).toEqual(before);
  });

  it("free money that paid it by itself is money on it: has_payments until it is given back", async () => {
    const o = await paidWithDeposit();
    const extra = await serverPays(shop, o.orderId, thb(500));
    const id = String((await damage(o, thb(800))).charge_id);
    expect((await voidStaffCharge(staff(), shop, id)).data).toMatchObject({ reason: "has_payments" });
    taken(
      await asStaff(shop.members.owner.db, "record_refund", shop, {
        order_id: o.orderId,
        amount: thb(500),
        method: "cash",
        payment_id: extra.payment_id,
        charge_id: id,
      }),
    );
    done(await voidStaffCharge(staff(), shop, id));
    expect(await sums(shop, o.orderId)).toMatchObject({ open: 0, credit: 0 });
  });

  it("a credit charge of the order that paid it by itself is no payment: the void frees the credit again", async () => {
    const o = await outBike(shop, { charge: thb(1500), paid: thb(1500) });
    await addCharge(shop, o.orderId, { kind: "difference", total: -thb(500) });
    expect(await sums(shop, o.orderId)).toMatchObject({ credit: thb(500) });
    const made = await damage(o, thb(800));
    expect(made).toMatchObject({ open: thb(300) });
    done(await voidStaffCharge(staff(), shop, String(made.charge_id)));
    expect(await sums(shop, o.orderId)).toMatchObject({ open: 0, credit: thb(500) });
  });
});

describe("Remove on the page is offered exactly when the database would not answer has_payments", () => {
  /** What the page is told of the charge; then the press itself. */
  const page = async (orderId: string, chargeId: string) => {
    signedIn.client = staff();
    const read = await readOrderView(shop.id, orderId);
    if (!read.ok) throw new Error(read.reason);
    const view = orderViewFrom(read, new Date());
    const { rows } = await readStaffCharges(shop.id, view);
    return withStaffCharges(view, rows, []).charges.find((c) => c.id === chargeId)!.staff!.hasMoney;
  };
  const credit = (orderId: string, baht: number) =>
    addCharge(shop, orderId, { kind: "difference", total: -thb(baht) });
  type Order = Awaited<ReturnType<typeof paidWithDeposit>>;
  const nothing = async () => {};

  it.each<[string, (o: Order) => Promise<unknown>, (o: Order) => Promise<unknown>, boolean, number]>([
    ["nothing on it", nothing, nothing, false, 800],
    ["the order's credit pays all of it", (o) => credit(o.orderId, 1000), nothing, false, 0],
    ["the order's credit pays part of it", (o) => credit(o.orderId, 300), nothing, false, 500],
    ["an overpayment pays all of it", (o) => serverPays(shop, o.orderId, thb(1000)), nothing, true, 0],
    ["an overpayment pays part of it", (o) => serverPays(shop, o.orderId, thb(300)), nothing, true, 500],
    [
      "both pay it",
      async (o) => {
        await credit(o.orderId, 300);
        await serverPays(shop, o.orderId, thb(300));
      },
      nothing,
      true,
      200,
    ],
    [
      "kept from the deposit, part of it",
      nothing,
      async (o) => taken(await keepDeposit(shop, o.orderId, o.depositId!, thb(300))),
      true,
      500,
    ],
    [
      "credit and the deposit",
      (o) => credit(o.orderId, 300),
      async (o) => taken(await keepDeposit(shop, o.orderId, o.depositId!, thb(500))),
      true,
      0,
    ],
    ["paid in cash", nothing, (o) => pay(shop, o.orderId, thb(800)), true, 0],
  ])("%s", async (_, before, after, hasMoney, open) => {
    const o = await paidWithDeposit();
    await before(o);
    const id = String((await damage(o, thb(800))).charge_id);
    await after(o);
    expect((await sums(shop, o.orderId)).open).toBe(thb(open));
    expect(await page(o.orderId, id)).toBe(hasMoney);
    const { data } = await voidStaffCharge(staff(), shop, id);
    expect(data).toMatchObject(hasMoney ? { ok: false, reason: "has_payments" } : { ok: true });
  });

  it("money that was on it and was given back: offered again, and taken", async () => {
    const o = await paidWithDeposit();
    const id = String((await damage(o, thb(800))).charge_id);
    const kept = taken(await keepDeposit(shop, o.orderId, o.depositId!, thb(800)));
    expect(await page(o.orderId, id)).toBe(true);
    taken(
      await asStaff(shop.members.owner.db, "record_refund", shop, {
        order_id: o.orderId,
        amount: thb(800),
        method: "cash",
        payment_id: kept.payment_id,
        charge_id: id,
      }),
    );
    expect(await page(o.orderId, id)).toBe(false);
    done(await voidStaffCharge(staff(), shop, id));
  });

  it("who may read it: owner, manager and staff of this shop; nobody else learns anything", async () => {
    const o = await paidWithDeposit();
    const id = String((await damage(o, thb(800))).charge_id);
    await pay(shop, o.orderId, thb(800));
    const ask = async (client: Db, tenantId: string) =>
      (
        await client.rpc("staff_charges_with_money" as never, {
          p_tenant_id: tenantId,
          p_order_id: o.orderId,
        } as never)
      ).data;
    for (const role of ["owner", "manager", "staff"] as const)
      expect(await ask(shop.members[role].db, shop.id), role).toEqual({ ok: true, charge_ids: [id] });
    for (const role of ["mechanic", "driver"] as const)
      expect(await ask(shop.members[role].db, shop.id), role).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    expect(await ask(tokyo.members.owner.db, shop.id)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await ask(tokyo.members.owner.db, tokyo.id)).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("VAT", () => {
  const vatRental = async () => {
    const bike = await vehicle(shop);
    const { start, end } = between(-60, 23 * 60);
    // 1,000.00 with 7% inside it: 934.58 and 65.42.
    const o = await order(shop, [{ product: bike.id, from: start, to: end, unit: bike.units[0] }]);
    sqlValue(`
      insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, total,
        tax_total, deposit, rate_groups, snapshot)
      values ('${shop.id}', '${o.orderId}', 'booking', 'THB', now(), 100000, 6542, 0,
        '[{"rate_bp": 700, "net": "93458", "vat": "6542", "gross": "100000"}]', '{"non_taxable": "0"}');`);
    must(await answer(pickUp(staff(), shop, o.orderId)));
    return { ...o, unitId: bike.units[0], rentalId: o.rentalIds[0] };
  };

  it("one payment over a rental with 7% and a charge without: only the rental's part carries VAT, to the satang", async () => {
    const o = await vatRental();
    await damage(o, 80_001);
    const paid = await pay(shop, o.orderId, 180_001);
    const groups = (id: string) =>
      JSON.parse(
        sqlValue(`select rate_groups from platform.payments where id = '${id}';`),
      ) as { rate_bp: number | null }[];
    const byRate = (list: { rate_bp: number | null }[]) =>
      [...list].sort((x, y) => (y.rate_bp ?? -1) - (x.rate_bp ?? -1));
    expect(byRate(groups(paid.payment_id))).toEqual([
      { rate_bp: 700, gross: "100000", net: "93458", vat: "6542" },
      { rate_bp: null, gross: "80001", net: "80001", vat: "0" },
    ]);

    // Paid in two parts: what the charge gets carries none, in either.
    const p = await vatRental();
    await damage(p, 80_001);
    const [one, two] = [
      await pay(shop, p.orderId, 120_000),
      await pay(shop, p.orderId, 60_001),
    ];
    expect(byRate(groups(one.payment_id))).toEqual([
      { rate_bp: 700, gross: "100000", net: "93458", vat: "6542" },
      { rate_bp: null, gross: "20000", net: "20000", vat: "0" },
    ]);
    expect(groups(two.payment_id)).toEqual([
      { rate_bp: null, gross: "60001", net: "60001", vat: "0" },
    ]);
  });

  it("the day VAT comes on top (staff_charge_vat() with 7%, in a transaction that is rolled back): stored, paid, voided, and both History entries say the charge's total", async () => {
    const o = await outBike(shop);
    const who = `select set_config('request.jwt.claims', '${JSON.stringify({
      sub: shop.members.staff.id,
      role: "authenticated",
    })}', true);`;
    const key = randomUUID();
    const add = (amount: number, idempotency_key: string = randomUUID()) =>
      `select platform.add_staff_charge('${shop.id}', '${JSON.stringify({
        order_id: o.orderId,
        unit_id: o.unitId,
        reason: "damage",
        amount,
        idempotency_key,
      })}'::jsonb)::text;`;
    const out = sqlValue(`
      begin;
      create or replace function platform_private.staff_charge_vat(
        p_tenant_id uuid, p_reason text, p_amount bigint)
      returns jsonb language sql stable set search_path = '' as $vat$
        select jsonb_build_object(
          'total', p_amount + x.vat, 'tax_total', x.vat, 'non_taxable', 0,
          'rate_groups', jsonb_build_array(jsonb_build_object('rate_bp', 700,
            'net', p_amount::text, 'vat', x.vat::text, 'gross', (p_amount + x.vat)::text)),
          'line', jsonb_build_object('tax_rate_bp', 700, 'tax_inclusive', false, 'tax_amount', x.vat))
        from (select round(p_amount * 7 / 100.0)::bigint as vat) x;
      $vat$;
      ${who}
      ${add(80_001, key)}
      ${add(80_001, key)}
      select platform.record_payment('${shop.id}', '${JSON.stringify({
        order_id: o.orderId,
        amount: 85_601,
        method: "cash",
        idempotency_key: randomUUID(),
      })}'::jsonb)::text;
      select jsonb_build_object('paid', p.rate_groups)::text from platform.payments p
        where p.order_id = '${o.orderId}' and p.kind = 'payment';
      ${add(10_000)}
      select platform.void_staff_charge('${shop.id}', jsonb_build_object('charge_id', s.charge_id,
          'reason', 'Wrong bike'))::text
        from platform.staff_charges s join platform.order_charges c on c.id = s.charge_id
        where s.order_id = '${o.orderId}' and c.total = 10700;
      select jsonb_build_object('stored', jsonb_agg(jsonb_build_array(c.status, c.total,
          c.tax_total, l.amount, l.tax_amount, l.tax_rate_bp) order by c.seq))::text
        from platform.order_charges c join platform.order_lines l on l.charge_id = c.id
        where c.order_id = '${o.orderId}' and c.kind = 'staff_charge';
      select jsonb_build_object('history', jsonb_agg(jsonb_build_array(e.value ->> 'event',
          e.value -> 'detail' -> 'amount') order by e.ord))::text
        from jsonb_array_elements(
          platform.order_history('${shop.id}', '${o.orderId}') -> 'events') with ordinality e(value, ord)
        where e.value ->> 'event' like '%staff_charge';
      rollback;`);
    const [first, again, payment, groups, second, voided, kept, history] = out
      .split("\n")
      .filter((l) => l.startsWith("{") && !l.includes('"sub"'))
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(first).toMatchObject({ ok: true, amount: 85_601, open: 85_601, balance: 85_601 });
    expect(again).toEqual({ ...first, repeat: true });
    expect(payment).toMatchObject({ ok: true, balance: 0 });
    expect(groups.paid).toEqual([{ rate_bp: 700, gross: "85601", net: "80001", vat: "5600" }]);
    expect(second).toMatchObject({ ok: true, amount: 10_700, open: 10_700 });
    expect(voided).toMatchObject({ ok: true, balance: 0 });
    expect(kept.stored).toEqual([
      ["open", 85_601, 5_600, 80_001, 5_600, 700],
      ["void", 10_700, 700, 10_000, 700, 700],
    ]);
    expect(history.history).toEqual([
      ["add_staff_charge", 85_601],
      ["add_staff_charge", 10_700],
      ["void_staff_charge", 10_700],
    ]);
    // Rolled back: no VAT, and nothing of it is left.
    expect(staffChargesOf(o.orderId)).toBe("");
    expect(await damage(o, 80_001)).toMatchObject({ amount: 80_001 });
  });
});

describe("bikes A and B on one order, A back with 800 damage: every edit leaves the 800 as it is", () => {
  const DAY = 86_400_000;

  async function priced() {
    const own = await vehicle(shop, 1);
    const { error } = await shop.members.owner.db.rpc("save_product_pricing", {
      p_product_id: own.id,
      p_settings: { pricing_method: "per_period", price_amount: thb(300), price_period: "day" } as never,
    });
    if (error) throw new Error(error.message);
    return own;
  }

  async function coupon() {
    const code = `X${Math.random().toString(36).slice(2, 9)}`.toUpperCase();
    const saved = await shop.members.owner.db.rpc("save_coupon", {
      p_tenant_id: shop.id,
      p_coupon: { code, kind: "fixed", amount: String(thb(50)), channels: ["staff"], with_returning_discount: false },
    } as never);
    if (saved.error) throw new Error(saved.error.message);
    return code;
  }

  /** A out and back with the damage, B reserved for later. */
  async function twoBikes(options: { coupon?: boolean } = {}) {
    const [a, b, who] = [await priced(), await priced(), await customer(shop)];
    const code = options.coupon ? await coupon() : undefined;
    const start = minutes(-60);
    const end = new Date(start.getTime() + 2 * DAY);
    const booked = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: who,
      ...(code ? { couponCode: code } : {}),
      lines: [a, b].map((p) => ({ productId: p.id, quantity: 1, start, end })),
      idempotencyKey: randomUUID(),
    });
    if (!booked.ok) throw new Error(JSON.stringify(booked));
    const orderId = booked.booking_id;
    const [rentalA, rentalB] = booked.lines.flatMap((l) => l.rental_ids);
    must(await answer(pickUp(staff(), shop, orderId, { rental_ids: [rentalA] })));
    must(await answer(returnRental(staff(), shop, orderId, rentalA)));
    const made = await damage({ orderId, unitId: a.units[0] }, thb(800));
    return { orderId, rentalA, rentalB, a, b, start, end, chargeId: String(made.charge_id), code };
  }
  type Two = Awaited<ReturnType<typeof twoBikes>>;

  const reprice = async (
    orderId: string,
    change: Parameters<typeof repriceBooking>[1],
  ): Promise<Repriced> => {
    const ctx = await changeContext(staff() as never, shop.id, orderId);
    if (!("db" in ctx)) throw new Error(JSON.stringify(ctx));
    const got = await repriceBooking(ctx, change);
    if (!got.ok) throw new Error(JSON.stringify(got));
    return got.repriced;
  };
  const sent = (r: Repriced) => ({
    replace: r.replace,
    charges: r.charges,
    priced_as: r.pricedAs,
    ...(r.couponAmount !== undefined ? { coupon_amount: r.couponAmount } : {}),
  });
  /** The 800 as it was made: open, whole, on A's bike. */
  const asMade = (o: Two) => {
    expect(staffChargesOf(o.orderId)).toBe(`open ${thb(800)}`);
    expect(stored(o.chargeId)).toMatchObject({
      status: "open",
      total: thb(800),
      row: { unit_id: o.a.units[0], rental_id: o.rentalA, voided_at: null },
    });
  };

  it("B's dates changed, a scooter added, A's return time edited, A's return undone, B canceled", async () => {
    const o = await twoBikes();
    asMade(o);

    const longer = new Date(o.start.getTime() + 3 * DAY);
    const dates = await reprice(o.orderId, {
      dates: new Map([[o.rentalB, { start: o.start, end: longer }]]),
    });
    expect(dates.replace.map((x) => x.charge_id)).not.toContain(o.chargeId);
    must(
      await answer(
        changeDates(staff(), shop, o.orderId, {
          rentals: [
            { rental_id: o.rentalB, starts_at: o.start.toISOString(), ends_at: longer.toISOString() },
          ],
          ...sent(dates),
        }),
      ),
    );
    asMade(o);
    expect(await sums(shop, o.orderId)).toMatchObject({ balance: thb(600 + 900 + 800) });

    const c = await vehicle(shop, 1);
    must(
      await answer(
        addToOrder(staff(), shop, o.orderId, {
          lines: [
            {
              product_id: c.id,
              location_id: shop.locationId,
              starts_at: o.start.toISOString(),
              ends_at: o.end.toISOString(),
              quantity: 1,
            },
          ],
          charges: [charge("addition", [periodOf(0, c.id, o.start, o.end, thb(100))])],
        }),
      ),
    );
    asMade(o);

    const was = sqlValue(
      `select to_char(returned_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${o.rentalA}';`,
    );
    must(
      await answer(
        editReturnTime(shop.members.owner.db, shop, o.orderId, o.rentalA, {
          // Just after its pickup, a moment ago.
          returned_at: sqlValue(
            `select to_char((picked_up_at + interval '1 millisecond') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${o.rentalA}';`,
          ),
          was_returned_at: was,
          reason: "Typed late",
        }),
      ),
    );
    asMade(o);

    must(await answer(revertReturn(shop.members.owner.db, shop, o.orderId, o.rentalA)));
    asMade(o);

    const without = await reprice(o.orderId, { cancel: [o.rentalB] });
    expect(without.replace.map((x) => x.charge_id)).not.toContain(o.chargeId);
    must(await answer(cancelRental(staff(), shop, o.orderId, o.rentalB, sent(without))));
    asMade(o);
  });

  it("a coupon swapped: not while the order is booked (as today); back to a draft, it is, and the 800 stays", async () => {
    const o = await twoBikes({ coupon: true });
    const code = await coupon();
    const early = await reprice(o.orderId, { couponCode: code });
    expect(
      await answer(
        swapCoupon(staff(), shop, o.orderId, { coupon: early.coupon ?? null, ...sent(early) }),
      ),
    ).toMatchObject({ ok: false });
    asMade(o);

    // The one road to a swap: everything undone, the order a draft again.
    const owner = shop.members.owner.db;
    must(await answer(revertReturn(owner, shop, o.orderId, o.rentalA)));
    must(await answer(revertPickup(owner, shop, o.orderId)));
    must(
      await answer(
        owner.rpc("unreserve_order", { p_tenant_id: shop.id, p_order_id: o.orderId }) as never,
      ),
    );
    asMade(o);
    const r = await reprice(o.orderId, { couponCode: code });
    expect(r.replace.map((x) => x.charge_id)).not.toContain(o.chargeId);
    must(
      await answer(
        swapCoupon(staff(), shop, o.orderId, { coupon: r.coupon ?? null, ...sent(r) }),
      ),
    );
    asMade(o);
  });

  it("an edit that names the 800 as one it re-prices is refused (charges_changed), nothing written", async () => {
    const o = await twoBikes();
    const before = chargesOf(o.orderId);
    const mine = before.find((c) => c.id === o.chargeId)!;
    const longer = new Date(o.start.getTime() + 3 * DAY);
    const r = await reprice(o.orderId, {
      dates: new Map([[o.rentalB, { start: o.start, end: longer }]]),
    });
    expect(
      await answer(
        changeDates(staff(), shop, o.orderId, {
          rentals: [
            { rental_id: o.rentalB, starts_at: o.start.toISOString(), ends_at: longer.toISOString() },
          ],
          ...sent(r),
          replace: [...r.replace, asSeen(mine)],
        }),
      ),
    ).toMatchObject({ ok: false, reason: "charges_changed" });
    expect(chargesOf(o.orderId)).toEqual(before);
    // Nor may an edit bring one: the kind is not one an edit writes.
    const { error } = await changeDates(staff(), shop, o.orderId, {
      rentals: [
        { rental_id: o.rentalB, starts_at: o.start.toISOString(), ends_at: longer.toISOString() },
      ],
      priced_as: r.pricedAs,
      charges: [plainCharge("staff_charge", [{ amount: 1 }])],
    });
    expect(error).toMatchObject({ code: "22023" });
    asMade(o);
  });
});

describe("the order afterwards", () => {
  it("pickup undone, the whole order canceled: the charge is voided with the others, its money is credit; restored: open again. One that staff voided before stays void", async () => {
    const o = await outBike(shop, { charge: thb(1500), paid: thb(1500) });
    const first = String((await damage(o, thb(100))).charge_id);
    done(await voidStaffCharge(staff(), shop, first));
    await damage(o, thb(800));
    must(await answer(revertPickup(shop.members.owner.db, shop, o.orderId)));
    expect(staffChargesOf(o.orderId)).toBe(`void ${thb(100)},open ${thb(800)}`);
    must(await answer(cancel(staff(), shop, o.orderId, "customer")));
    expect(staffChargesOf(o.orderId)).toBe(`void ${thb(100)},void ${thb(800)}`);
    expect(await sums(shop, o.orderId)).toMatchObject({ open: 0, credit: thb(1500) });
    // A canceled order takes none, and voids none.
    expect(
      (
        await addStaffCharge(staff(), shop, {
          order_id: o.orderId,
          unit_id: o.unitId,
          reason: "fuel",
          amount: 1,
        })
      ).data,
    ).toEqual({ ok: false, reason: "order_canceled" });
    const second = chargesOf(o.orderId).find((c) => c.total === thb(800))!.id;
    expect((await voidStaffCharge(staff(), shop, second)).data).toEqual({
      ok: false,
      reason: "order_canceled",
    });
    must(await answer(restoreOrder(staff(), shop, o.orderId)));
    expect(staffChargesOf(o.orderId)).toBe(`void ${thb(100)},open ${thb(800)}`);
    expect(await sums(shop, o.orderId)).toMatchObject({ open: thb(800), credit: 0 });
  });

  it("an unpaid one keeps the order from being archived, by hand and by the job; paid, it archives; archived takes none; unarchived, it does", async () => {
    const o = await outBike(shop, { charge: thb(1500), paid: thb(1500) });
    await bringBack(shop, o);
    const id = String((await damage(o, thb(800))).charge_id);
    expect(await answer(archiveOrder(shop.members.owner.db, shop, o.orderId))).toMatchObject({
      ok: false,
      reason: "open_balance",
    });
    const later = new Date(Date.now() + 30 * 86_400_000);
    archiveSettled(shop, later);
    expect(statusOf(o.orderId)).toBe("booked");
    await pay(shop, o.orderId, thb(800));
    archiveSettled(shop, later);
    expect(statusOf(o.orderId)).toBe("archived");
    const more = { order_id: o.orderId, unit_id: o.unitId, reason: "cleaning", amount: thb(50) };
    expect((await addStaffCharge(staff(), shop, more)).data).toEqual({
      ok: false,
      reason: "order_archived",
    });
    expect((await voidStaffCharge(staff(), shop, id)).data).toEqual({
      ok: false,
      reason: "order_archived",
    });
    must(await answer(unarchiveOrder(shop.members.owner.db, shop, o.orderId)));
    expect(done(await addStaffCharge(staff(), shop, more))).toMatchObject({ open: thb(50) });
  });

  it("a shop in yen: 800 is 800 yen, one minor unit each", async () => {
    const o = await outBike(tokyo, { charge: 1500, paid: 1500, deposit: 3000 });
    const made = done(
      await addStaffCharge(tokyo.members.staff.db, tokyo, {
        order_id: o.orderId,
        unit_id: o.unitId,
        reason: "damage",
        amount: 800,
      }),
    );
    expect(stored(String(made.charge_id))).toMatchObject({ currency: "JPY", total: 800 });
    taken(await keepDeposit(tokyo, o.orderId, o.depositId!, 800));
    expect(await sums(tokyo, o.orderId)).toMatchObject({ open: 0, held: 2200 });
  });

  it("a pickup undone, then the charged rental canceled (another stays): the charge stays, open, and still names its bike", async () => {
    const [a, b] = [await vehicle(shop), await vehicle(shop)];
    const { start, end } = between(-60, 23 * 60);
    const o = await order(shop, [
      { product: a.id, from: start, to: end, unit: a.units[0] },
      { product: b.id, from: start, to: end, unit: b.units[0] },
    ]);
    must(
      await answer(pickUp(staff(), shop, o.orderId, { rental_ids: [o.rentalIds[0]] })),
    );
    const id = String((await damage({ orderId: o.orderId, unitId: a.units[0] }, thb(800))).charge_id);
    must(await answer(revertPickup(shop.members.owner.db, shop, o.orderId, [o.rentalIds[0]])));
    must(
      await answer(
        cancelRental(staff(), shop, o.orderId, o.rentalIds[0], { priced_as: "booked" }),
      ),
    );
    expect(stored(id)).toMatchObject({
      status: "open",
      total: thb(800),
      row: { rental_id: o.rentalIds[0], unit_id: a.units[0] },
    });
    expect(await sums(shop, o.orderId)).toMatchObject({ open: thb(800) });
    done(await voidStaffCharge(staff(), shop, id));
    expect(await sums(shop, o.orderId)).toMatchObject({ open: 0 });
  });

  it("one bike on two rentals of one order: while it is out the second time, the charge is on the second", async () => {
    const bike = await vehicle(shop);
    const first = between(-120, 0.1);
    // Two seconds between them: one order never has a bike twice at touching times.
    const next = { start: new Date(first.end.getTime() + 2_000), end: between(0, 600).end };
    const o = await order(shop, [
      { product: bike.id, from: first.start, to: first.end, unit: bike.units[0] },
      // The product has this one unit: the same bike, not named twice.
      { product: bike.id, from: next.start, to: next.end },
    ]);
    const at = { orderId: o.orderId, unitId: bike.units[0] };
    const rentalOf = async (amount: number) =>
      stored(String((await damage(at, amount)).charge_id)).row.rental_id;
    must(await answer(pickUp(staff(), shop, o.orderId, { rental_ids: [o.rentalIds[0]] })));
    must(await answer(returnRental(staff(), shop, o.orderId, o.rentalIds[0])));
    expect(await rentalOf(1)).toBe(o.rentalIds[0]);
    sqlValue(`select pg_sleep_until('${next.start.toISOString()}');`);
    must(await answer(pickUp(staff(), shop, o.orderId, { rental_ids: [o.rentalIds[1]] })));
    expect(await rentalOf(2)).toBe(o.rentalIds[1]);
    must(await answer(returnRental(staff(), shop, o.orderId, o.rentalIds[1])));
    expect(await rentalOf(3)).toBe(o.rentalIds[1]);
  });

  it("a swap: the first bike and the second can each be charged, each on its own; the swap itself leaves a charge alone", async () => {
    const two = await vehicle(shop, 2);
    const { start, end } = between(-60, 23 * 60);
    const booked = await order(
      shop,
      [{ product: two.id, from: start, to: end, unit: two.units[0] }],
      { charge: thb(1500) },
    );
    must(await answer(pickUp(staff(), shop, booked.orderId)));
    const at = { orderId: booked.orderId, unitId: two.units[0] };
    const early = await damage(at, thb(100));
    must(
      await answer(
        swapUnit(staff(), shop, booked.orderId, booked.rentalIds[0], {
          unit_id: two.units[1],
          was_unit_id: two.units[0],
          same_price: true,
        }),
      ),
    );
    expect(stored(String(early.charge_id))).toMatchObject({ status: "open", total: thb(100) });
    const first = await damage(at, thb(800));
    const second = await damage({ ...at, unitId: two.units[1] }, thb(200));
    expect(stored(String(first.charge_id)).row).toMatchObject({
      unit_id: two.units[0],
      rental_id: booked.rentalIds[0],
    });
    expect(stored(String(second.charge_id)).row).toMatchObject({
      unit_id: two.units[1],
      rental_id: booked.rentalIds[0],
    });
  });
});
