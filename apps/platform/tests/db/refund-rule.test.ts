/**
 * Papers, part 1.R: the refund rule (migration 20270101003210;
 * documents-and-emails.md §6 and its part of §15).
 *
 *   "A refund of a credit charge names the payment that paid the charge
 *    being credited. It never takes more of a VAT rate than is left on that
 *    invoice; otherwise it is split."
 *
 *   "If no payment has enough of that rate left, the refund is still
 *    recorded. Its VAT follows the invoice of the payment it names, and it
 *    goes on the Papers page for a look."
 *
 * Every example of the section, to the satang; the limit of 24 hours on a
 * payment's date (staff only); and two runs over random orders: no rate
 * ever goes below zero on an invoice, and money the shop holds can always
 * be given back.
 *
 * One shop: Bangkok (THB, 7%).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  type Db,
  deleteTenant,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import {
  addCharge,
  allocations,
  asStaff,
  brokenInvariants,
  defaultTaxRate,
  ledger,
  makeOrder,
  money,
  type PaymentRow,
  payments,
  serverPays,
  setChargeStatus,
  taken,
} from "./ledger";

let bangkok: TestTenant;
let mixed: TestTenant;
const service = serviceClient();
const owner = (tenant: TestTenant = bangkok): Db => tenant.members.owner.db;

/** Baht to satang. */
const thb = (baht: number) => Math.round(baht * 100);
const VAT_7 = 700;
const MONDAY = "2035-02-05T03:00:00Z";
const TUESDAY = "2035-02-06T03:00:00Z";
const WEDNESDAY = "2035-02-07T03:00:00Z";

/** The owner's refund: a staff call (key added), owners always may. */
const ownerRefunds = (
  tenant: TestTenant,
  orderId: string,
  amount: number,
  more: Record<string, unknown> = {},
) =>
  asStaff(owner(tenant), "record_refund", tenant, {
    order_id: orderId,
    amount,
    method: "cash",
    ...more,
  });

const refundRows = async (order: string) =>
  (await payments(order)).filter((p) => p.kind === "refund");

/** The order's refund rows: by the payment each refunds, its amount. */
const refunded = async (order: string) =>
  Object.fromEntries(
    (await refundRows(order)).map((p) => [p.refunds_payment_id, p.amount]),
  );

const refundOf = async (order: string, of: string) =>
  (await refundRows(order)).find((p) => p.refunds_payment_id === of)!;

const invoiceOf = async (order: string, id: string) =>
  (await payments(order)).find((p) => p.id === id)!.rate_groups;

/**
 * Every invoice of the shop on which a rate has gone below zero: the
 * payment's rate groups, less every refund, write-off and chargeback that
 * names it (a reversed one counted back), rate by rate. One line each.
 */
function ratesBelowZero(tenant: TestTenant): string[] {
  const out = sqlValue(`
    select p.id || ' rate ' || coalesce(r.rate::text, 'none') || ' left ' || r.left_of
    from platform.payments p
    cross join lateral (
      select u.rate, sum(u.gross) as left_of
      from (
        select (e.value ->> 'rate_bp')::integer as rate, (e.value ->> 'gross')::bigint as gross
        from jsonb_array_elements(coalesce(p.rate_groups, '[]'::jsonb)) e(value)
        union all
        select (e.value ->> 'rate_bp')::integer, -((e.value ->> 'gross')::bigint)
        from platform.payments x,
          jsonb_array_elements(coalesce(x.rate_groups, '[]'::jsonb)) e(value)
        where ((x.kind in ('refund', 'credit_write_off') and x.refunds_payment_id = p.id)
            or (x.kind = 'chargeback' and x.reverses_payment_id = p.id))
          and not exists (
            select 1 from platform.payments v
            where v.kind = 'reversal' and v.reverses_payment_id = x.id)
      ) u
      group by u.rate
    ) r
    where p.tenant_id = '${tenant.id}' and p.kind = 'payment' and r.left_of < 0;
  `);
  return out === "" ? [] : out.split("\n");
}

/** What is left of the order's payments, added up. */
const leftOfPayments = (tenant: TestTenant, order: string) =>
  Number(
    sqlValue(`
      select coalesce(sum(m.amount - m.out_amount), 0)
      from platform_private.payment_money('${tenant.id}', '${order}') m
      where m.kind = 'payment';
    `),
  );

/**
 * Monday ฿1,500.00 for the rental (7%, VAT 98.13). Tuesday ฿500.00 for
 * something without VAT. The bike comes back early: ฿500.00 credit at 7%.
 * `link`: the credit names the rental's charge (snapshot.difference_of).
 */
const mondayAndTuesday = async (link = false) => {
  const order = await makeOrder(bangkok);
  const rental = await addCharge(bangkok, order, {
    total: thb(1500),
    groups: [[VAT_7, thb(1500)]],
  });
  const monday = await serverPays(bangkok, order, thb(1500), {
    received_at: MONDAY,
  });
  const helmet = await addCharge(bangkok, order, {
    kind: "addition",
    total: thb(500),
  });
  const tuesday = await serverPays(bangkok, order, thb(500), {
    received_at: TUESDAY,
  });
  const credit = await addCharge(bangkok, order, {
    kind: "difference",
    total: -thb(500),
    groups: [[VAT_7, -thb(500)]],
    ...(link ? { snapshot: { difference_of: [rental] } } : {}),
  });
  expect(await money(bangkok, order)).toMatchObject({
    balance: -thb(500),
    credit: thb(500),
  });
  expect(await invoiceOf(order, monday.payment_id)).toEqual([
    { rate_bp: 700, gross: "150000", net: "140187", vat: "9813" },
  ]);
  expect(await invoiceOf(order, tuesday.payment_id)).toEqual([
    { rate_bp: null, gross: "50000", net: "50000", vat: "0" },
  ]);
  return {
    order,
    rental,
    helmet,
    credit,
    monday: monday.payment_id,
    tuesday: tuesday.payment_id,
  };
};

beforeAll(async () => {
  [bangkok, mixed] = await Promise.all([
    createTenant("refund-rule", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    createTenant("refund-mixed", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
  ]);
  await Promise.all([
    defaultTaxRate(bangkok, VAT_7),
    defaultTaxRate(mixed, VAT_7),
  ]);
}, 120_000);

afterAll(async () => {
  try {
    for (const tenant of [bangkok, mixed]) {
      if (!tenant) continue;
      expect(brokenInvariants(tenant)).toEqual([]);
    }
  } finally {
    await Promise.all([deleteTenant(bangkok), deleteTenant(mixed)]);
  }
}, 120_000);

describe("a refund of a credit charge names the payment that paid the charge being credited", () => {
  it("Monday and Tuesday, Any payment: the ฿500.00 goes back from Monday's payment with VAT 32.71; Tuesday's invoice, which has no VAT, is not named", async () => {
    const s = await mondayAndTuesday();
    const answer = taken(await ownerRefunds(bangkok, s.order, thb(500)));
    expect(await refunded(s.order)).toEqual({ [s.monday]: thb(500) });
    const row = await refundOf(s.order, s.monday);
    expect(answer).toMatchObject({
      ok: true,
      kind: "refund",
      amount: thb(500),
      balance: 0,
      payment_id: row.id,
      payment_ids: [row.id],
    });
    expect(row.rate_groups).toEqual([
      { rate_bp: 700, gross: "50000", net: "46729", vat: "3271" },
    ]);
    expect(row.vat_from_invoice).toBe(false);
    expect(
      (await allocations(s.order)).filter((a) => a.payment_id === row.id),
    ).toMatchObject([
      {
        charge_id: s.credit,
        amount: -thb(500),
        reason: "refund",
        rate_groups: [{ rate_bp: 700, gross: "-50000" }],
      },
    ]);
    expect(await money(bangkok, s.order)).toMatchObject({
      balance: 0,
      credit: 0,
      open: 0,
      paid: thb(1500),
    });
    expect(ratesBelowZero(bangkok)).toEqual([]);
  });

  it("with a link, the payment that paid the credited charge comes before a later payment with the same rate; without a link, the latest payment with enough of that rate is taken", async () => {
    for (const link of [true, false]) {
      const s = await mondayAndTuesday(link);
      // Wednesday: an extension at 7%, paid by a third payment.
      await addCharge(bangkok, s.order, {
        kind: "extension",
        total: thb(700),
        groups: [[VAT_7, thb(700)]],
      });
      // The credit pays ฿500.00 of it by itself; ฿200.00 is paid.
      const wednesday = await serverPays(bangkok, s.order, thb(700), {
        received_at: WEDNESDAY,
      });
      expect(await money(bangkok, s.order)).toMatchObject({
        credit: thb(500),
        balance: -thb(500),
      });
      // Wednesday's ฿700.00: ฿200.00 on the extension, ฿500.00 unplaced at
      // the default rate. Give the unplaced money back first.
      taken(
        await ownerRefunds(bangkok, s.order, thb(500), {
          payment_id: wednesday.payment_id,
        }),
      );
      // A second credit of ฿100.00 at 7% on the rental.
      await addCharge(bangkok, s.order, {
        kind: "difference",
        total: -thb(100),
        groups: [[VAT_7, -thb(100)]],
        ...(link ? { snapshot: { difference_of: [s.rental] } } : {}),
      });
      const before = (await refundRows(s.order)).map((r) => r.id);
      taken(await ownerRefunds(bangkok, s.order, thb(100)));
      const row = (await refundRows(s.order)).find(
        (r) => !before.includes(r.id),
      )!;
      expect(row.refunds_payment_id).toBe(
        link ? s.monday : wednesday.payment_id,
      );
      expect(row.rate_groups).toEqual([
        { rate_bp: 700, gross: "10000", net: "9346", vat: "654" },
      ]);
      expect(row.vat_from_invoice).toBe(false);
    }
    expect(ratesBelowZero(bangkok)).toEqual([]);
  });

  it("staff named Tuesday's payment, which does not fit, and Monday's does: refused with Monday's offered, nothing written; Monday's is then taken", async () => {
    const s = await mondayAndTuesday();
    const refused = await ownerRefunds(bangkok, s.order, thb(500), {
      payment_id: s.tuesday,
    });
    expect(refused.error).toBeNull();
    expect(refused.data).toEqual({
      ok: false,
      reason: "refund_other_payment",
      payment_id: s.monday,
    });
    expect(await refundRows(s.order)).toEqual([]);
    taken(
      await ownerRefunds(bangkok, s.order, thb(500), { payment_id: s.monday }),
    );
    expect(await refunded(s.order)).toEqual({ [s.monday]: thb(500) });
  });

  it("with a link, a payment that has the rate but did not pay the credited charge is refused too, and the one that paid is offered; without a link the payment staff named is taken", async () => {
    for (const link of [true, false]) {
      const order = await makeOrder(bangkok);
      const rental = await addCharge(bangkok, order, {
        total: thb(1500),
        groups: [[VAT_7, thb(1500)]],
      });
      const monday = await serverPays(bangkok, order, thb(1500), {
        received_at: MONDAY,
      });
      await addCharge(bangkok, order, {
        kind: "extension",
        total: thb(700),
        groups: [[VAT_7, thb(700)]],
      });
      const tuesday = await serverPays(bangkok, order, thb(700), {
        received_at: TUESDAY,
      });
      await addCharge(bangkok, order, {
        kind: "difference",
        total: -thb(300),
        groups: [[VAT_7, -thb(300)]],
        ...(link ? { snapshot: { difference_of: [rental] } } : {}),
      });
      // Linked: the credit is the rental's, which Monday paid. Staff name
      // Tuesday. Unlinked: staff name Monday, though Tuesday is the latest.
      const named = link ? tuesday.payment_id : monday.payment_id;
      const called = await ownerRefunds(bangkok, order, thb(300), {
        payment_id: named,
      });
      if (link) {
        expect(called.data).toEqual({
          ok: false,
          reason: "refund_other_payment",
          payment_id: monday.payment_id,
        });
        expect(await refundRows(order)).toEqual([]);
      } else {
        taken(called);
        expect(await refunded(order)).toEqual({
          [monday.payment_id]: thb(300),
        });
      }
    }
  });
});

describe("two payments that would send staff to each other: a named payment is judged over the whole refund", () => {
  /**
   * A credit of ฿500.00: ฿300.00 at 7% and ฿200.00 without VAT. Payment A's
   * invoice has only 7%, payment B's only "no VAT".
   */
  const aAndB = async (third = false) => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, {
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const a = await serverPays(bangkok, order, thb(1000), {
      received_at: MONDAY,
    });
    await addCharge(bangkok, order, { kind: "addition", total: thb(1000) });
    const b = await serverPays(bangkok, order, thb(1000), {
      received_at: TUESDAY,
    });
    // A third payment, C, whose invoice has both rates.
    let c: string | undefined;
    if (third) {
      await addCharge(bangkok, order, {
        kind: "extension",
        total: thb(900),
        groups: [[VAT_7, thb(500)]],
      });
      c = (
        await serverPays(bangkok, order, thb(900), { received_at: WEDNESDAY })
      ).payment_id;
    }
    await addCharge(bangkok, order, {
      kind: "difference",
      total: -thb(500),
      groups: [[VAT_7, -thb(300)]],
    });
    return { order, a: a.payment_id, b: b.payment_id, c: c! };
  };

  it("staff name A: no single payment fits the whole, so it is recorded on A, ฿500.00 with A's invoice's VAT 32.71, and listed for a look; B is not offered", async () => {
    const s = await aAndB();
    const called = await ownerRefunds(bangkok, s.order, thb(500), {
      payment_id: s.a,
    });
    expect(called.error).toBeNull();
    expect(called.data).toMatchObject({ ok: true, amount: thb(500) });
    const rows = await refundRows(s.order);
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({
      refunds_payment_id: s.a,
      amount: thb(500),
      vat_from_invoice: true,
      rate_groups: [{ rate_bp: 700, gross: "50000", net: "46729", vat: "3271" }],
    });
  });

  it("staff name B: recorded on B, ฿500.00 with no VAT as on B's invoice, and listed; A is not offered", async () => {
    const s = await aAndB();
    const called = await ownerRefunds(bangkok, s.order, thb(500), {
      payment_id: s.b,
    });
    expect(called.error).toBeNull();
    expect(called.data).toMatchObject({ ok: true, amount: thb(500) });
    const rows = await refundRows(s.order);
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({
      refunds_payment_id: s.b,
      amount: thb(500),
      vat_from_invoice: true,
      rate_groups: [{ rate_bp: null, gross: "50000", net: "50000", vat: "0" }],
    });
  });

  it("a third payment whose invoice has both rates fits the whole: naming A or B is refused with that one offered, and naming it is taken, not listed", async () => {
    const s = await aAndB(true);
    const c = { payment_id: s.c };
    for (const named of [s.a, s.b]) {
      const refused = await ownerRefunds(bangkok, s.order, thb(500), {
        payment_id: named,
      });
      expect(refused.data).toEqual({
        ok: false,
        reason: "refund_other_payment",
        payment_id: c.payment_id,
      });
    }
    expect(await refundRows(s.order)).toEqual([]);
    taken(
      await ownerRefunds(bangkok, s.order, thb(500), { payment_id: c.payment_id }),
    );
    const rows = await refundRows(s.order);
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({
      refunds_payment_id: c.payment_id,
      vat_from_invoice: false,
      rate_groups: [
        { rate_bp: 700, gross: "30000", net: "28037", vat: "1963" },
        { rate_bp: null, gross: "20000", net: "20000", vat: "0" },
      ],
    });
  });

  it("two other payments fit: the one that paid the credited charge is offered, not the latest", async () => {
    const order = await makeOrder(bangkok);
    const rental = await addCharge(bangkok, order, {
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const paidRental = await serverPays(bangkok, order, thb(1000), {
      received_at: MONDAY,
    });
    await addCharge(bangkok, order, { kind: "addition", total: thb(1000) });
    const noVat = await serverPays(bangkok, order, thb(1000), {
      received_at: TUESDAY,
    });
    await addCharge(bangkok, order, {
      kind: "extension",
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const latest = await serverPays(bangkok, order, thb(1000), {
      received_at: WEDNESDAY,
    });
    await addCharge(bangkok, order, {
      kind: "difference",
      total: -thb(300),
      groups: [[VAT_7, -thb(300)]],
      snapshot: { difference_of: [rental] },
    });
    // Both 7% payments fit; Wednesday's is the latest, Monday's paid the rental.
    const refused = await ownerRefunds(bangkok, order, thb(300), {
      payment_id: noVat.payment_id,
    });
    expect(refused.data).toEqual({
      ok: false,
      reason: "refund_other_payment",
      payment_id: paidRental.payment_id,
    });
    expect(latest.payment_id).not.toBe(paidRental.payment_id);
  });

  it("a payment that has the credit's rate but not the whole amount left is not offered: ฿600.00 named on A, ฿500.00 of it a 7% credit that only B's ฿500.00 invoice has, is recorded on A", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, {
      total: thb(500),
      groups: [[VAT_7, thb(500)]],
    });
    const b = await serverPays(bangkok, order, thb(500), { received_at: MONDAY });
    await addCharge(bangkok, order, { kind: "addition", total: thb(1000) });
    const a = await serverPays(bangkok, order, thb(1000), {
      received_at: TUESDAY,
    });
    await addCharge(bangkok, order, {
      kind: "difference",
      total: -thb(500),
      groups: [[VAT_7, -thb(500)]],
    });
    // ฿500.00 of credit and ฿100.00 off what A paid for. B has the rate for
    // the credit, but only ฿500.00 left: naming B could never take ฿600.00.
    const called = await ownerRefunds(bangkok, order, thb(600), {
      payment_id: a.payment_id,
      owed_again: thb(100),
    });
    expect(called.error).toBeNull();
    expect(called.data).toMatchObject({ ok: true, amount: thb(600) });
    expect(await refunded(order)).toEqual({ [a.payment_id]: thb(600) });
    expect((await refundRows(order))[0].vat_from_invoice).toBe(true);
    expect(b.payment_id).not.toBe(a.payment_id);
  });

  it("over random orders with credits of two rates and payments of every mix: whatever payment is offered, naming it is never refused with refund_other_payment", async () => {
    let state = 20270102;
    const random = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const whole = (from: number, to: number) =>
      from + Math.floor(random() * (to - from + 1));
    let named = 0;
    let offered = 0;
    let takenThere = 0;
    let listed = 0;
    for (let n = 0; n < 30; n++) {
      const order = await makeOrder(mixed);
      const context = `order ${n} (${order})`;
      const paid: string[] = [];
      const charges: string[] = [];
      let clock = Date.parse("2035-04-01T00:00:00Z") + n * 86_400_000;
      // Two to four payments, each for a charge of its own mix of rates.
      for (let i = 0, count = whole(2, 4); i < count; i++) {
        const total = whole(3, 30) * 10_000;
        const shape = whole(0, 2);
        const taxed =
          shape === 0 ? total : shape === 1 ? 0 : whole(1, total / 10_000 - 1) * 10_000;
        charges.push(
          await addCharge(mixed, order, {
            kind: shape === 1 ? "addition" : "booking",
            total,
            groups: taxed > 0 ? [[VAT_7, taxed]] : [],
          }),
        );
        clock += 3_600_000;
        paid.push(
          (
            await serverPays(mixed, order, total, {
              received_at: new Date(clock).toISOString(),
            })
          ).payment_id,
        );
      }
      // One to three credits: 7%, none, or both; some name what they credit.
      for (let i = 0, count = whole(1, 3); i < count; i++) {
        const total = whole(1, 20) * 5_000;
        const shape = whole(0, 2);
        const taxed =
          shape === 0 ? total : shape === 1 ? 0 : whole(1, total / 5_000) * 2_500;
        await addCharge(mixed, order, {
          kind: "difference",
          total: -total,
          groups: taxed > 0 ? [[VAT_7, -taxed]] : [],
          ...(random() < 0.5
            ? { snapshot: { difference_of: [charges[whole(0, charges.length - 1)]] } }
            : {}),
        });
      }
      for (let step = 0; step < 4; step++) {
        const read = await money(mixed, order);
        if (read.credit < 1) break;
        const amount = random() < 0.5 ? read.credit : whole(1, read.credit);
        const first = paid[whole(0, paid.length - 1)];
        const called = await ownerRefunds(mixed, order, amount, {
          owed_again: 0,
          payment_id: first,
        });
        expect(called.error, context).toBeNull();
        named++;
        if (called.data?.reason !== "refund_other_payment") continue;
        offered++;
        const other = called.data.payment_id as string;
        expect(other, context).not.toBe(first);
        expect(paid, context).toContain(other);
        const again = await ownerRefunds(mixed, order, amount, {
          owed_again: 0,
          payment_id: other,
        });
        expect(again.error, context).toBeNull();
        expect(again.data?.reason, context).not.toBe("refund_other_payment");
        // It fits the whole: taken, in one row, and not listed for a look.
        expect(again.data, context).toMatchObject({ ok: true, amount });
        takenThere++;
        const row = (await refundRows(order)).find(
          (r) => r.id === again.data!.payment_id,
        )!;
        expect(row.refunds_payment_id, context).toBe(other);
        expect(row.vat_from_invoice, context).toBe(false);
      }
      listed += (await refundRows(order)).filter((r) => r.vat_from_invoice).length;
      expect(ratesBelowZero(mixed), context).toEqual([]);
    }
    process.stderr.write(
      `named payments: ${named} refunds, ${offered} offered another payment, ${takenThere} of those taken there, ${listed} listed for a look\n`,
    );
    expect(offered).toBeGreaterThan(8);
    expect(listed).toBeGreaterThan(3);
  }, 600_000);
});

describe("it never takes more of a VAT rate than is left on that invoice; otherwise it is split", () => {
  it("a credit of ฿600.00, ฿400.00 at 7% and ฿200.00 at 0%, across a 7% payment and a 0% payment: two rows, ฿400.00 with VAT 26.17 and ฿200.00 with none", async () => {
    const order = await makeOrder(bangkok);
    const rental = await addCharge(bangkok, order, {
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const first = await serverPays(bangkok, order, thb(1000), {
      received_at: MONDAY,
    });
    const zero = await addCharge(bangkok, order, {
      kind: "addition",
      total: thb(500),
      groups: [[0, thb(500)]],
    });
    const second = await serverPays(bangkok, order, thb(500), {
      received_at: TUESDAY,
    });
    const credit = await addCharge(bangkok, order, {
      kind: "difference",
      total: -thb(600),
      groups: [
        [VAT_7, -thb(400)],
        [0, -thb(200)],
      ],
      snapshot: { difference_of: [rental, zero] },
    });
    const answer = taken(await ownerRefunds(bangkok, order, thb(600)));
    expect(await refunded(order)).toEqual({
      [first.payment_id]: thb(400),
      [second.payment_id]: thb(200),
    });
    const a = await refundOf(order, first.payment_id);
    const b = await refundOf(order, second.payment_id);
    expect(a.rate_groups).toEqual([
      { rate_bp: 700, gross: "40000", net: "37383", vat: "2617" },
    ]);
    expect(b.rate_groups).toEqual([
      { rate_bp: 0, gross: "20000", net: "20000", vat: "0" },
    ]);
    expect([a.vat_from_invoice, b.vat_from_invoice]).toEqual([false, false]);
    expect(answer).toMatchObject({
      amount: thb(600),
      placed: -thb(600),
      balance: 0,
    });
    expect([...(answer.payment_ids ?? [])].sort()).toEqual([a.id, b.id].sort());
    const rows = (await allocations(order)).filter((x) =>
      [a.id, b.id].includes(x.payment_id),
    );
    expect(
      rows.map((x) => [x.payment_id, x.charge_id, x.amount, x.rate_groups]),
    ).toEqual(
      expect.arrayContaining([
        [a.id, credit, -thb(400), [{ rate_bp: 700, gross: "-40000" }]],
        [b.id, credit, -thb(200), [{ rate_bp: 0, gross: "-20000" }]],
      ]),
    );
    expect(rows).toHaveLength(2);
    expect(await money(bangkok, order)).toMatchObject({
      balance: 0,
      credit: 0,
      open: 0,
    });
    expect(ratesBelowZero(bangkok)).toEqual([]);
  });

  it("not enough of the rate on one invoice: ฿500.00 at 7% over two part payments of ฿300.00 is ฿300.00 from the later and ฿200.00 from the earlier", async () => {
    const order = await makeOrder(bangkok);
    const rental = await addCharge(bangkok, order, {
      total: thb(600),
      groups: [[VAT_7, thb(600)]],
    });
    const first = await serverPays(bangkok, order, thb(300), {
      received_at: MONDAY,
    });
    const second = await serverPays(bangkok, order, thb(300), {
      received_at: TUESDAY,
    });
    await addCharge(bangkok, order, {
      kind: "difference",
      total: -thb(500),
      groups: [[VAT_7, -thb(500)]],
      snapshot: { difference_of: [rental] },
    });
    const answer = taken(await ownerRefunds(bangkok, order, thb(500)));
    expect(await refunded(order)).toEqual({
      [second.payment_id]: thb(300),
      [first.payment_id]: thb(200),
    });
    const later = await refundOf(order, second.payment_id);
    const earlier = await refundOf(order, first.payment_id);
    expect(answer.payment_ids).toEqual([later.id, earlier.id]);
    expect(later.rate_groups).toEqual([
      { rate_bp: 700, gross: "30000", net: "28037", vat: "1963" },
    ]);
    expect(earlier.rate_groups).toEqual([
      { rate_bp: 700, gross: "20000", net: "18692", vat: "1308" },
    ]);
    expect(await money(bangkok, order)).toMatchObject({ balance: 0, credit: 0 });
    expect(ratesBelowZero(bangkok)).toEqual([]);
  });
});

describe("the end of the rule: no payment has enough of that rate left", () => {
  /**
   * ฿1,500.00 with VAT is paid. The booking becomes ฿500.00 cheaper, and a
   * ฿500.00 helmet without VAT is added. The order is canceled and
   * restored: ฿500.00 of the payment now sits on the helmet.
   */
  const helmetOrder = async () => {
    const order = await makeOrder(bangkok);
    const rental = await addCharge(bangkok, order, {
      total: thb(1500),
      groups: [[VAT_7, thb(1500)]],
    });
    const paid = await serverPays(bangkok, order, thb(1500), {
      received_at: MONDAY,
    });
    await addCharge(bangkok, order, {
      kind: "difference",
      total: -thb(500),
      groups: [[VAT_7, -thb(500)]],
      snapshot: { difference_of: [rental] },
    });
    const helmet = await addCharge(bangkok, order, {
      kind: "addition",
      total: thb(500),
    });
    expect(await money(bangkok, order)).toMatchObject({ balance: 0, credit: 0 });
    // Canceled and restored: each in one statement, as the order functions do.
    for (const status of ["void", "open"]) {
      sqlValue(
        `update platform.order_charges set status = '${status}' where order_id = '${order}';`,
      );
    }
    const read = await money(bangkok, order);
    expect(read).toMatchObject({ balance: 0, credit: 0, open: 0 });
    const onHelmet = (await allocations(order))
      .filter((a) => a.charge_id === helmet && a.payment_id === paid.payment_id)
      .reduce((sum, a) => sum + a.amount, 0);
    expect(onHelmet).toBe(thb(500));
    return { order, rental, helmet, paid: paid.payment_id };
  };

  it("the canceled and restored helmet order: staff get the ฿500.00 back out, with VAT 32.71 as on the invoice, and it is listed for a look", async () => {
    const s = await helmetOrder();
    const answer = taken(
      await ownerRefunds(bangkok, s.order, thb(500), {
        payment_id: s.paid,
        charge_id: s.helmet,
        owed_again: thb(500),
      }),
    );
    const row = await refundOf(s.order, s.paid);
    expect(answer).toMatchObject({ amount: thb(500), payment_id: row.id });
    expect(row.amount).toBe(thb(500));
    // The helmet has no VAT; the only invoice has nothing without VAT.
    expect(row.rate_groups).toEqual([
      { rate_bp: 700, gross: "50000", net: "46729", vat: "3271" },
    ]);
    expect(row.vat_from_invoice).toBe(true);
    expect(
      (await allocations(s.order)).filter((a) => a.payment_id === row.id),
    ).toMatchObject([
      {
        charge_id: s.helmet,
        amount: -thb(500),
        rate_groups: [{ rate_bp: null, gross: "-50000" }],
      },
    ]);
    expect(await money(bangkok, s.order)).toMatchObject({
      balance: thb(500),
      open: thb(500),
      paid: thb(1000),
    });
    expect(ratesBelowZero(bangkok)).toEqual([]);
  });

  it("the same with Any payment: recorded, with the invoice's VAT, and listed", async () => {
    const s = await helmetOrder();
    taken(
      await ownerRefunds(bangkok, s.order, thb(500), {
        charge_id: s.helmet,
        owed_again: thb(500),
      }),
    );
    const row = await refundOf(s.order, s.paid);
    expect(row.rate_groups).toEqual([
      { rate_bp: 700, gross: "50000", net: "46729", vat: "3271" },
    ]);
    expect(row.vat_from_invoice).toBe(true);
    expect(ratesBelowZero(bangkok)).toEqual([]);
  });

  it("a refund that follows what it gives back is not listed: vat_from_invoice is false on an ordinary refund and on every other row", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, {
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const paid = await serverPays(bangkok, order, thb(1000));
    taken(
      await ownerRefunds(bangkok, order, thb(250), {
        payment_id: paid.payment_id,
        owed_again: thb(250),
      }),
    );
    expect((await payments(order)).map((p) => p.vat_from_invoice)).toEqual([
      false,
      false,
    ]);
  });

  it("a provider's refund is recorded whatever it names: Tuesday's payment named for Monday's credit is one row on Tuesday's, with Tuesday's invoice's VAT (none), listed for a look", async () => {
    const s = await mondayAndTuesday(true);
    const answer = taken(
      await ledger(service, "record_refund", bangkok, {
        order_id: s.order,
        amount: thb(500),
        method: "card",
        source: "provider",
        provider: "stripe",
        provider_ref: `re_${s.order}`,
        received_at: WEDNESDAY,
        payment_id: s.tuesday,
      }),
    );
    expect(await refunded(s.order)).toEqual({ [s.tuesday]: thb(500) });
    const row = await refundOf(s.order, s.tuesday);
    expect(answer.payment_ids).toEqual([row.id]);
    expect(row.rate_groups).toEqual([
      { rate_bp: null, gross: "50000", net: "50000", vat: "0" },
    ]);
    expect(row.vat_from_invoice).toBe(true);
    expect(
      (await allocations(s.order)).filter((a) => a.payment_id === row.id),
    ).toMatchObject([
      {
        charge_id: s.credit,
        amount: -thb(500),
        rate_groups: [{ rate_bp: 700, gross: "-50000" }],
      },
    ]);
    expect(await money(bangkok, s.order)).toMatchObject({ balance: 0, credit: 0 });
    expect(ratesBelowZero(bangkok)).toEqual([]);
  });

  it("the server's refund with no payment named follows the rule as staff's does: Monday's payment", async () => {
    const s = await mondayAndTuesday();
    taken(
      await ledger(service, "record_refund", bangkok, {
        order_id: s.order,
        amount: thb(500),
        method: "transfer",
        source: "system",
        received_at: WEDNESDAY,
      }),
    );
    expect(await refunded(s.order)).toEqual({ [s.monday]: thb(500) });
  });
});

describe("money the shop holds can be given back", () => {
  it("credit that sits on a payment with less left than that: ฿1,500.00 of credit goes back as ฿1,000.00 from the first payment and ฿500.00 from the second, nothing owed again, no payment overdrawn", async () => {
    const order = await makeOrder(bangkok);
    const rental = await addCharge(bangkok, order, {
      total: thb(1500),
      groups: [[VAT_7, thb(1500)]],
    });
    const first = await serverPays(bangkok, order, thb(1500), {
      received_at: MONDAY,
    });
    // The rental is taken off; three helmets are paid from the credit.
    await setChargeStatus(rental, "void");
    const helmets: string[] = [];
    for (let i = 0; i < 3; i++) {
      helmets.push(
        await addCharge(bangkok, order, { kind: "addition", total: thb(500) }),
      );
    }
    await setChargeStatus(rental, "open");
    const second = await serverPays(bangkok, order, thb(1500), {
      received_at: TUESDAY,
    });
    // ฿500.00 credit at 7%, with no link; staff name the first payment,
    // whose invoice has the rate.
    await addCharge(bangkok, order, {
      kind: "difference",
      total: -thb(500),
      groups: [[VAT_7, -thb(500)]],
    });
    taken(
      await ownerRefunds(bangkok, order, thb(500), {
        payment_id: first.payment_id,
      }),
    );
    // The helmets go: the first payment's money is unplaced.
    for (const helmet of helmets) await setChargeStatus(helmet, "void");
    expect(await money(bangkok, order)).toMatchObject({
      balance: -thb(1500),
      credit: thb(1500),
      paid: thb(2500),
    });

    const answer = taken(
      await ownerRefunds(bangkok, order, thb(1500), { owed_again: 0 }),
    );
    expect(answer).toMatchObject({ amount: thb(1500), balance: 0 });
    const rows = await refundRows(order);
    const byPayment = (id: string) =>
      rows
        .filter((r) => r.refunds_payment_id === id)
        .reduce((sum, r) => sum + r.amount, 0);
    // ฿500.00 before, ฿1,000.00 now: all of the first payment, and no more.
    expect(byPayment(first.payment_id)).toBe(thb(1500));
    expect(byPayment(second.payment_id)).toBe(thb(500));
    expect(await money(bangkok, order)).toMatchObject({
      balance: 0,
      credit: 0,
      open: 0,
      paid: thb(1000),
    });
    expect(ratesBelowZero(bangkok)).toEqual([]);
    expect(brokenInvariants(bangkok)).toEqual([]);
  });
});

describe("the limit on a payment's date: staff only, 24 hours back", () => {
  const ago = (hours: number) =>
    new Date(Date.now() - hours * 3_600_000).toISOString();

  it("a payment, a refund and a deposit dated 25 hours back are refused for staff (invalid_request), and taken 23 hours back; the server's rows are not limited", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(5000) });
    const pay = (received_at: string) =>
      asStaff(owner(), "record_payment", bangkok, {
        order_id: order,
        amount: thb(100),
        method: "cash",
        received_at,
      });
    const old = await pay(ago(25));
    expect(old.error?.code).toBe("22023");
    expect(old.error?.message).toBe("invalid_request");
    expect(await payments(order)).toEqual([]);
    const paid = taken(await pay(ago(23)));

    const refund = (received_at: string) =>
      ownerRefunds(bangkok, order, thb(10), {
        payment_id: paid.payment_id,
        owed_again: thb(10),
        received_at,
      });
    expect((await refund(ago(25))).error?.message).toBe("invalid_request");
    taken(await refund(ago(23)));

    const deposit = (received_at: string) =>
      asStaff(owner(), "record_deposit", bangkok, {
        order_id: order,
        kind: "deposit_in",
        amount: thb(300),
        method: "cash",
        received_at,
      });
    expect((await deposit(ago(25))).error?.message).toBe("invalid_request");
    taken(await deposit(ago(23)));
    expect((await payments(order)).map((p) => p.kind).sort()).toEqual([
      "deposit_in",
      "payment",
      "refund",
    ]);

    // A provider's row is dated by the provider, however long ago.
    taken(
      await ledger(service, "record_payment", bangkok, {
        order_id: order,
        amount: thb(100),
        method: "card",
        source: "provider",
        provider: "stripe",
        provider_ref: `pi_${order}`,
        received_at: "2019-03-04T05:06:07Z",
      }),
    );
    taken(
      await ledger(service, "record_refund", bangkok, {
        order_id: order,
        amount: thb(10),
        method: "transfer",
        source: "system",
        payment_id: paid.payment_id,
        received_at: "2019-03-05T05:06:07Z",
      }),
    );
  });
});

describe("over random orders", () => {
  /** mulberry32: the same orders every run. */
  function generator(seed: number) {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  type Charge = {
    id: string;
    total: number;
    groups: [number, number][];
    status: "open" | "void";
    /** What credits have taken off it so far. */
    credited: number;
  };

  it("however mixed the order: no rate ever goes below zero on an invoice, and whatever the shop holds can be given back in one refund with nothing owed again", async () => {
    const random = generator(20270101);
    const whole = (from: number, to: number) =>
      from + Math.floor(random() * (to - from + 1));
    const pick = <T>(list: T[]): T => list[whole(0, list.length - 1)];
    const ORDERS = 36;
    const STEPS = 14;
    let refunds = 0;
    let taken_ = 0;
    let finals = 0;
    let listed = 0;
    const reasons: Record<string, number> = {};

    for (let n = 0; n < ORDERS; n++) {
      const order = await makeOrder(mixed);
      const charges: Charge[] = [];
      const credits: { id: string; status: "open" | "void" }[] = [];
      let clock = Date.parse("2035-03-01T00:00:00Z") + n * 86_400_000;
      const context = () => `order ${n} (${order})`;

      const addPositive = async () => {
        const total = whole(1, 4000) * 37;
        const shape = whole(0, 3);
        const taxed = shape === 3 ? Math.floor(total / 3) : total;
        const groups: [number, number][] =
          shape === 0
            ? [[VAT_7, total]]
            : shape === 1
              ? [[0, total]]
              : shape === 2
                ? []
                : [[VAT_7, taxed]];
        const id = await addCharge(mixed, order, {
          kind: pick(["booking", "addition", "extension"]),
          total,
          groups,
        });
        charges.push({ id, total, groups, status: "open", credited: 0 });
      };

      const addCredit = async () => {
        const of = charges.filter(
          (c) => c.status === "open" && c.total - c.credited > 1,
        );
        if (of.length === 0) return addPositive();
        const target = pick(of);
        const amount = whole(1, Math.ceil((target.total - target.credited) / 2));
        const taxedOf = target.groups[0];
        // The credit has the rate of what it credits; a mixed charge is
        // credited in its taxed part only, as far as that goes.
        const groups: [number, number][] = taxedOf
          ? [[taxedOf[0], -Math.min(amount, taxedOf[1])]]
          : [];
        const total = taxedOf ? Math.min(amount, taxedOf[1]) : amount;
        if (total < 1) return addPositive();
        target.credited += total;
        const id = await addCharge(mixed, order, {
          kind: pick(["difference", "early_return"]),
          total: -total,
          groups: groups.map(([rate]) => [rate, -total]),
          ...(random() < 0.6
            ? { snapshot: { difference_of: [target.id] } }
            : {}),
        });
        credits.push({ id, status: "open" });
      };

      const pay = async () => {
        clock += 3_600_000;
        const read = await money(mixed, order);
        const amount =
          random() < 0.25 || read.open === 0
            ? whole(1, 3000) * 53
            : random() < 0.5
              ? read.open
              : whole(1, read.open);
        await serverPays(mixed, order, amount, {
          received_at: new Date(clock).toISOString(),
        });
      };

      const flip = async () => {
        const all = [...charges, ...credits];
        if (all.length === 0) return addPositive();
        const one = pick(all);
        const next = one.status === "open" ? "void" : "open";
        try {
          await setChargeStatus(one.id, next);
          one.status = next;
        } catch (error) {
          // A refunded credit charge is never voided on its own
          // (order_charges_guard): it stays as it is.
          if ((error as Error).message !== "credit_refunded") throw error;
        }
      };

      const refund = async () => {
        const rows = (await payments(order)).filter((p) => p.kind === "payment");
        if (rows.length === 0) return pay();
        const read = await money(mixed, order);
        const left = leftOfPayments(mixed, order);
        if (left === 0) return pay();
        const most = random() < 0.6 && read.credit > 0 ? read.credit : left;
        const amount = whole(1, Math.max(1, Math.min(most, left)));
        const named = random() < 0.4 ? { payment_id: pick(rows).id } : {};
        const asServer = random() < 0.25;
        const called = asServer
          ? await ledger(service, "record_refund", mixed, {
              order_id: order,
              amount,
              method: "transfer",
              source: "system",
              received_at: new Date(clock).toISOString(),
              ...named,
            })
          : await ownerRefunds(mixed, order, amount, {
              owed_again: 1_000_000_000,
              ...named,
            });
        expect(called.error, context()).toBeNull();
        refunds++;
        if (called.data?.ok) taken_++;
        else
          reasons[called.data?.reason ?? "?"] =
            (reasons[called.data?.reason ?? "?"] ?? 0) + 1;
      };

      await addPositive();
      await pay();
      for (let step = 0; step < STEPS; step++) {
        const dice = random();
        if (dice < 0.18) await addPositive();
        else if (dice < 0.38) await addCredit();
        else if (dice < 0.56) await pay();
        else if (dice < 0.72) await flip();
        else await refund();
      }

      expect(ratesBelowZero(mixed), context()).toEqual([]);

      // Whatever the shop holds goes back in one refund, nothing owed again.
      const read = await money(mixed, order);
      const left = leftOfPayments(mixed, order);
      const holds = Math.min(read.credit, left);
      if (holds > 0) {
        finals++;
        const called = await ownerRefunds(mixed, order, holds, {
          owed_again: 0,
        });
        expect(called.error, context()).toBeNull();
        expect(called.data, context()).toMatchObject({ ok: true, amount: holds });
        const after = await money(mixed, order);
        expect(after.credit, context()).toBe(read.credit - holds);
        expect(after.open, context()).toBe(read.open);
        expect(leftOfPayments(mixed, order), context()).toBe(left - holds);
      }
      expect(ratesBelowZero(mixed), context()).toEqual([]);
      listed += (await refundRows(order)).filter(
        (r: PaymentRow) => r.vat_from_invoice,
      ).length;
    }

    expect(brokenInvariants(mixed)).toEqual([]);
    // The run is worth something: refunds were taken and refused, orders
    // held money at the end, and some refunds were listed for a look.
    expect(refunds).toBeGreaterThan(80);
    expect(taken_).toBeGreaterThan(40);
    expect(finals).toBeGreaterThan(10);
    process.stderr.write(
      `random orders: ${refunds} refunds, ${taken_} taken, refused ${JSON.stringify(reasons)}, ${finals} final refunds, ${listed} listed for a look\n`,
    );
    // No payment has more out than it received.
    expect(
      sql(`
        select count(*) from platform.orders o,
          platform_private.payment_money(o.tenant_id, o.id) m
        where o.tenant_id = '${mixed.id}' and m.out_amount > m.amount;
      `).out,
    ).toBe("0");
  }, 600_000);
});
