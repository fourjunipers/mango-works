/**
 * platform.refund_order() (20270101003750): a refund on a paid order in ONE
 * step. MONEY. one-order-page.md section 16, part R; rows 1 to 18 of 16.3 as
 * data.
 *
 * The order is the Click: 750.00, VAT 7% included, paid in cash, unless the
 * test says otherwise. Each refund ends with the three checks of 16.6
 * (threeChecks()): what is open is what it was, charge by charge; the total
 * is lower by the lowering; Sales is lower by the amount. Rows that show
 * today's behaviour, a refusal or no lowering get the checks that fit them.
 *
 * Rows 19 to 25, the kept deposit, the races and who may call:
 * refund-order-after.test.ts and refund-order-races.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  type Db,
  type TestTenant,
} from "./helpers";
import {
  allocations,
  asStaff,
  brokenInvariants,
  makeOrder,
  money,
  payments,
  setChargeStatus,
  taken,
} from "./ledger";
import { BANGKOK, brokenChecks, papers, switchOn, vatOf } from "./papers";
import {
  charge,
  linesOf,
  noted,
  openParts,
  pays,
  refundCharges,
  refunded,
  refundOrder,
  request,
  threeChecks,
  totalOf,
} from "./refund-order";
import { moneyOwed } from "./sales";

/** Baht to satang. */
const thb = (baht: number) => Math.round(baht * 100);
const VAT_7 = 700;
const MONDAY = "2035-02-05T03:00:00Z";
const TUESDAY = "2035-02-06T03:00:00Z";

/** Papers off. */
let shop: TestTenant;
/** Papers on, registered for VAT: tax invoices and credit notes. */
let registered: TestTenant;
/** Papers on, not registered: receipts and refund receipts. */
let unregistered: TestTenant;
let owner: Db;

beforeAll(async () => {
  [shop, registered, unregistered] = await Promise.all([
    createTenant("refund-order", BANGKOK),
    createTenant("refund-order-ti", BANGKOK),
    createTenant("refund-order-rc", BANGKOK),
  ]);
  owner = shop.members.owner.db;
  await switchOn(registered);
  await switchOn(unregistered, { registered: false });
}, 180_000);

afterAll(async () => {
  try {
    for (const tenant of [shop, registered, unregistered])
      if (tenant) {
        expect(brokenInvariants(tenant)).toEqual([]);
        // The papers' own checks, where papers are made.
        if (tenant !== shop) expect(brokenChecks(tenant)).toEqual([]);
      }
  } finally {
    await Promise.all(
      [shop, registered, unregistered].map((t) => deleteTenant(t)),
    );
  }
}, 180_000);

/** The Click: one charge of 750.00 at 7%, and what was paid on it. */
async function click(paid = thb(750), tenant: TestTenant = shop) {
  const order = await makeOrder(tenant);
  const rental = await charge(tenant, order, {
    total: thb(750),
    groups: [[VAT_7, thb(750)]],
  });
  const payment = paid > 0 ? await pays(tenant, order, paid) : null;
  return { order, rental, payment };
}

const refundRows = async (order: string) =>
  (await payments(order)).filter((p) => p.kind === "refund");

const says = async (tenant: TestTenant, order: string) => {
  const m = await money(tenant, order);
  return {
    total: totalOf(order),
    paid: m.paid,
    open: m.open,
    credit: m.credit,
  };
};

describe("point 1: store_charges() takes the refund's credit charge", () => {
  it("a 'difference' below 0 whose credit line names no bike and no period, stored by refund_order()", async () => {
    const { order, rental, payment } = await click();
    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(200), thb(200))),
    );
    const [line] = await refundCharges(order);
    expect(line).toMatchObject({
      id: answer.charge_id,
      kind: "difference",
      status: "open",
      total: -thb(200),
      tax_total: -1308,
      rate_groups: [
        { rate_bp: VAT_7, gross: -thb(200), net: -(thb(200) - 1308), vat: -1308 },
      ],
    });
    expect(line.snapshot.refund).toMatchObject({
      payment_ids: answer.payment_ids,
      amount: thb(200),
      lowered: thb(200),
      lines: [{ charge_id: rental, rate_bp: VAT_7, gross: thb(200), vat: 1308 }],
    });
    expect(await linesOf(line.id)).toEqual([
      {
        kind: "credit",
        rental_id: null,
        product_id: null,
        period_start: null,
        period_end: null,
        amount: -thb(200),
        tax_amount: -1308,
        tax_rate_bp: VAT_7,
      },
    ]);
    expect((await refundRows(order)).map((r) => r.refunds_payment_id)).toEqual([
      payment,
    ]);
  });
});

describe("16.3, rows 1 to 18", () => {
  it("row 1: paid 750, 200 back in cash: a refund of 200 and a line of -200 (VAT -13.08); total 550, paid 550, nothing to pay", async () => {
    const { order } = await click();
    const before = noted(shop, order);
    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(200), thb(200))),
    );
    expect(answer).toMatchObject({
      ok: true,
      order_id: order,
      amount: thb(200),
      lowered: thb(200),
      credit_refunded: 0,
      total: thb(550),
      paid: thb(550),
      open: 0,
      credit: 0,
      balance: 0,
    });
    expect(answer.refunds).toHaveLength(1);
    expect(answer.refunds![0]).toMatchObject({
      amount: thb(200),
      method: "cash",
      vat: 1308,
      paper: null,
    });
    const rows = await refundRows(order);
    expect(rows.map((r) => [r.amount, r.method, r.recorded_by])).toEqual([
      [thb(200), "cash", shop.members.owner.id],
    ]);
    expect((await refundCharges(order)).map((c) => [c.total, c.tax_total])).toEqual([
      [-thb(200), -1308],
    ]);
    expect(await says(shop, order)).toEqual({
      total: thb(550),
      paid: thb(550),
      open: 0,
      credit: 0,
    });
    threeChecks(shop, order, before, thb(200), thb(200));
    // Money owed: nothing (today: 200 due now).
    expect((await moneyOwed(shop)).rows.map((r) => r.order_id)).not.toContain(
      order,
    );
  });

  it("row 2: the same with today's function: a refund only, and 200 to pay", async () => {
    const { order } = await click();
    const before = noted(shop, order);
    taken(
      await asStaff(owner, "record_refund", shop, {
        order_id: order,
        amount: thb(200),
        method: "cash",
        owed_again: thb(200),
      }),
    );
    expect(await refundCharges(order)).toEqual([]);
    expect(await says(shop, order)).toEqual({
      total: thb(750),
      paid: thb(550),
      open: thb(200),
      credit: 0,
    });
    // The checks that fit today: the total is what it was, and 200 is open.
    expect(totalOf(order)).toBe(before.total);
    expect(openParts(order).map((p) => p.open)).toEqual([thb(200)]);
  });

  it("row 3: paid 850, 100 too much, 300 back: ONE refund of 300, 100 off the credit and 200 lower; total 550, paid 550", async () => {
    const { order } = await click(thb(850));
    expect((await money(shop, order)).credit).toBe(thb(100));
    const before = noted(shop, order);
    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(300), thb(200))),
    );
    expect(answer).toMatchObject({
      amount: thb(300),
      lowered: thb(200),
      credit_refunded: thb(100),
      total: thb(550),
      paid: thb(550),
      open: 0,
      credit: 0,
    });
    expect((await refundRows(order)).map((r) => r.amount)).toEqual([thb(300)]);
    expect((await refundCharges(order)).map((c) => c.total)).toEqual([-thb(200)]);
    threeChecks(shop, order, before, thb(300), thb(200));
  });

  it("row 4: paid too much 90 after a price change, 90 back: a refund and no line, as today", async () => {
    const { order, rental } = await click();
    await charge(shop, order, {
      kind: "difference",
      total: -thb(90),
      groups: [[VAT_7, -thb(90)]],
      snapshot: { difference_of: [rental] },
    });
    expect((await money(shop, order)).credit).toBe(thb(90));
    const before = noted(shop, order);
    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(90), 0)),
    );
    expect(answer).toMatchObject({
      amount: thb(90),
      lowered: 0,
      credit_refunded: thb(90),
      charge_id: null,
      total: thb(660),
      paid: thb(660),
      credit: 0,
      open: 0,
    });
    expect(await refundCharges(order)).toEqual([]);
    threeChecks(shop, order, before, thb(90), 0);
  });

  it("row 5: a tax invoice for 750, 200 back: a credit note of 200 (VAT 13.08) that names the invoice; the invoice stays", async () => {
    const { order } = await click(thb(750), registered);
    const before = noted(registered, order);
    const db = registered.members.owner.db;
    const sent = request(order, thb(200), thb(200));
    const answer = refunded(await refundOrder(db, registered, sent));
    expect(answer.refunds![0]).toMatchObject({ paper_due: "CN", paper: null });
    const made = await papers(order);
    expect(made.map((p) => [p.kind, p.total, vatOf(p), p.status])).toEqual([
      ["TI", thb(750), 4907, "issued"],
      ["CN", thb(200), 1308, "issued"],
    ]);
    expect(made[1].corrects_document_id).toBe(made[0].id);
    expect(made[1].payment_id).toBe(answer.payment_id);
    // Sent again: the answer names the paper.
    const again = refunded(await refundOrder(db, registered, sent));
    expect(again.refunds![0].paper).toEqual({
      id: made[1].id,
      kind: "CN",
      code: made[1].code,
    });
    threeChecks(registered, order, before, thb(200), thb(200));
    // The order's VAT is the papers': 49.07 less 13.08.
    expect(before.vat - 1308).toBe(vatOf(made[0]) - vatOf(made[1]));
  });

  it("row 6: a receipt, no tax invoice, 200 back: a refund receipt", async () => {
    // A shop that is not registered sells without VAT: 750 with no rate.
    const order = await makeOrder(unregistered);
    const rental = await charge(unregistered, order, { total: thb(750) });
    await pays(unregistered, order, thb(750));
    const before = noted(unregistered, order);
    const answer = refunded(
      await refundOrder(
        unregistered.members.owner.db,
        unregistered,
        request(order, thb(200), thb(200)),
      ),
    );
    expect(answer.refunds![0].paper_due).toBe("RF");
    expect((await papers(order)).map((p) => [p.kind, p.total])).toEqual([
      ["RC", thb(750)],
      ["RF", thb(200)],
    ]);
    // The line holds nothing taxable, as the charge it came off.
    const [line] = await refundCharges(order);
    expect(line).toMatchObject({ total: -thb(200), tax_total: 0, rate_groups: [] });
    expect(line.snapshot.non_taxable).toBe(-thb(200));
    expect(line.snapshot.refund!.lines).toEqual([
      { charge_id: rental, rate_bp: null, gross: thb(200), vat: 0 },
    ]);
    threeChecks(unregistered, order, before, thb(200), thb(200));
  });

  it("row 7: papers off, 200 back: the refund and the line, no paper", async () => {
    const { order } = await click();
    const before = noted(shop, order);
    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(200), thb(200))),
    );
    expect(answer.refunds![0].paper_due).toBe("before_switch");
    expect(await papers(order)).toEqual([]);
    expect(await refundCharges(order)).toHaveLength(1);
    threeChecks(shop, order, before, thb(200), thb(200));
  });

  it("row 8: Click 750 and CB500X 3,300 on one charge, paid 4,050, 200 back: one line of -200; kept per bike 37.04 and 162.96", async () => {
    const order = await makeOrder(shop);
    const both = await charge(shop, order, {
      total: thb(4050),
      groups: [[VAT_7, thb(4050)]],
    });
    const rentals = sql(`
      with p as (
        insert into platform.products (tenant_id, name, vehicle_type)
        select '${shop.id}', 'Row 8 bike ' || g.n, 'motorbike' from generate_series(0, 1) g(n)
        returning id, name
      ),
      r as (
        insert into platform.rentals (tenant_id, order_id, product_id, product_type, location_id,
          quantity, starts_at, ends_at, status, position)
        select '${shop.id}', '${order}', p.id, 'vehicle', '${shop.locationId}', 1,
          '2035-02-01T03:00:00Z', '2035-02-04T03:00:00Z', 'booked', right(p.name, 1)::integer
        from p
        returning id, position
      ),
      l as (
        insert into platform.order_lines (tenant_id, order_id, charge_id, rental_id, kind,
          period_start, period_end, quantity, amount, tax_rate_bp, tax_inclusive, tax_amount,
          deposit, currency, position)
        select '${shop.id}', '${order}', '${both}', r.id, 'period',
          '2035-02-01T03:00:00Z', '2035-02-04T03:00:00Z', 1,
          case r.position when 0 then ${thb(750)} else ${thb(3300)} end, ${VAT_7}, true, 0, 0,
          '${shop.currency}', r.position
        from r
        returning 1
      )
      select string_agg(r.id::text, ',' order by r.position) from r;
    `);
    expect(rentals.failed).toBe("");
    const [clickRental, cbRental] = rentals.out.split(",");
    await pays(shop, order, thb(4050));
    const before = noted(shop, order);
    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(200), thb(200))),
    );
    expect(answer.total).toBe(thb(3850));
    const [line] = await refundCharges(order);
    expect(line.total).toBe(-thb(200));
    expect(await linesOf(line.id)).toHaveLength(1);
    expect(
      [...line.snapshot.refund!.rentals].sort((a, b) => a.amount - b.amount),
    ).toEqual([
      { charge_id: both, rental_id: clickRental, amount: 3704 },
      { charge_id: both, rental_id: cbRental, amount: 16296 },
    ]);
    threeChecks(shop, order, before, thb(200), thb(200));
  });

  it("row 9: Click 750 at 7% and an item of 300 at 0% on one charge, 200 back: -142.86 at 7% (VAT 9.35) and -57.14 at 0%, the same two on the credit note", async () => {
    const order = await makeOrder(registered);
    const mixed = await charge(registered, order, {
      total: thb(1050),
      groups: [
        [VAT_7, thb(750)],
        [0, thb(300)],
      ],
    });
    await pays(registered, order, thb(1050));
    const before = noted(registered, order);
    const answer = refunded(
      await refundOrder(
        registered.members.owner.db,
        registered,
        request(order, thb(200), thb(200)),
      ),
    );
    expect(answer.total).toBe(thb(850));
    const [line] = await refundCharges(order);
    expect(line.snapshot.refund!.lines).toEqual([
      { charge_id: mixed, rate_bp: 0, gross: 5714, vat: 0 },
      { charge_id: mixed, rate_bp: VAT_7, gross: 14286, vat: 935 },
    ]);
    expect(
      (await linesOf(line.id)).map((l) => [l.tax_rate_bp, l.amount, l.tax_amount]),
    ).toEqual([
      [0, -5714, 0],
      [VAT_7, -14286, -935],
    ]);
    const note = (await papers(order)).find((p) => p.kind === "CN")!;
    expect(
      note.content.rate_groups
        .map((g) => [g.rate_bp, g.gross, g.vat])
        .sort((a, b) => Number(a[0]) - Number(b[0])),
    ).toEqual([
      [0, 5714, 0],
      [VAT_7, 14286, 935],
    ]);
    threeChecks(registered, order, before, thb(200), thb(200));
  });

  it("row 10: paid 300, then 450; 500 back: two refund rows, 450 off the later payment and 50 off the first, a paper for each; total 250, paid 250", async () => {
    const order = await makeOrder(registered);
    await charge(registered, order, {
      total: thb(750),
      groups: [[VAT_7, thb(750)]],
    });
    const first = await pays(registered, order, thb(300), MONDAY);
    const later = await pays(registered, order, thb(450), TUESDAY);
    const before = noted(registered, order);
    const answer = refunded(
      await refundOrder(
        registered.members.owner.db,
        registered,
        request(order, thb(500), thb(500)),
      ),
    );
    expect(answer).toMatchObject({
      amount: thb(500),
      lowered: thb(500),
      total: thb(250),
      paid: thb(250),
      open: 0,
      credit: 0,
    });
    expect(
      answer.refunds!.map((r) => [r.refunds_payment_id, r.amount]),
    ).toEqual([
      [later, thb(450)],
      [first, thb(50)],
    ]);
    // One line for the two rows: both came off the one charge at one rate.
    const [line, ...more] = await refundCharges(order);
    expect(more).toEqual([]);
    expect(line.total).toBe(-thb(500));
    expect(line.tax_total).toBe(
      -answer.refunds!.reduce((sum, r) => sum + r.vat, 0),
    );
    expect(
      (await papers(order))
        .filter((p) => p.kind === "CN")
        .map((p) => p.total)
        .sort((a, b) => a - b),
    ).toEqual([thb(50), thb(450)]);
    threeChecks(registered, order, before, thb(500), thb(500));
  });

  it("row 11: 200 refunded already, 100 more: a second refund and a second line; total 450, paid 450", async () => {
    const { order } = await click();
    refunded(await refundOrder(owner, shop, request(order, thb(200), thb(200))));
    const before = noted(shop, order);
    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(100), thb(100))),
    );
    expect(answer).toMatchObject({ total: thb(450), paid: thb(450), open: 0 });
    expect((await refundRows(order)).map((r) => r.amount)).toEqual([
      thb(200),
      thb(100),
    ]);
    expect((await refundCharges(order)).map((c) => c.total)).toEqual([
      -thb(200),
      -thb(100),
    ]);
    threeChecks(shop, order, before, thb(100), thb(100));
  });

  it("row 12: 750 back: a refund of 750 and a line of -750; total 0, paid 0, and the order is not canceled", async () => {
    const { order } = await click();
    const before = noted(shop, order);
    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(750), thb(750))),
    );
    expect(answer).toMatchObject({ total: 0, paid: 0, open: 0, credit: 0 });
    const [line] = await refundCharges(order);
    expect([line.total, line.tax_total]).toEqual([-thb(750), -4907]);
    const { data } = await serviceClient()
      .from("orders")
      .select("status")
      .eq("id", order);
    expect(data).toEqual([{ status: "booked" }]);
    threeChecks(shop, order, before, thb(750), thb(750));
  });

  it("row 13: 800 back on 750: refused with what is left, nothing stored", async () => {
    const { order } = await click();
    const before = noted(shop, order);
    const called = await refundOrder(owner, shop, request(order, thb(800), thb(800)));
    expect(called.error).toBeNull();
    expect(called.data).toEqual({
      ok: false,
      reason: "refund_exceeds_payment",
      left: thb(750),
    });
    expect(await refundRows(order)).toEqual([]);
    expect(await refundCharges(order)).toEqual([]);
    threeChecks(shop, order, before, 0, 0);
  });

  it("row 14: paid 300 of 750, 200 back: total 550, paid 100, to pay 450 as before", async () => {
    const { order } = await click(thb(300));
    const before = noted(shop, order);
    expect(before.open.map((p) => p.open)).toEqual([thb(450)]);
    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(200), thb(200))),
    );
    expect(answer).toMatchObject({
      total: thb(550),
      paid: thb(100),
      open: thb(450),
      credit: 0,
    });
    threeChecks(shop, order, before, thb(200), thb(200));
  });

  it("row 15: ADV monthly 6,000, months 1 and 2 paid, month 3 open, 1,000 back: off month 2; month 3 is not touched; paid 11,000, to pay 6,000", async () => {
    const order = await makeOrder(shop);
    const month = (n: number) =>
      charge(shop, order, {
        kind: "period",
        total: thb(6000),
        groups: [[VAT_7, thb(6000)]],
        due_at: `2035-0${n}-01T03:00:00Z`,
      });
    const one = await month(1);
    const two = await month(2);
    const three = await month(3);
    await pays(shop, order, thb(12000));
    const before = noted(shop, order);
    expect(before.open).toEqual([
      { charge_id: three, rate_bp: VAT_7, open: thb(6000) },
    ]);
    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(1000), thb(1000))),
    );
    expect(answer).toMatchObject({
      total: thb(17000),
      paid: thb(11000),
      open: thb(6000),
    });
    const [line] = await refundCharges(order);
    expect(line.snapshot.refund!.lines).toEqual([
      { charge_id: two, rate_bp: VAT_7, gross: thb(1000), vat: 6542 },
    ]);
    // Month 1 holds what it held; month 2 is settled again; nothing came
    // near month 3.
    const m = await money(shop, order);
    expect(
      Object.fromEntries(m.charges.map((c) => [c.charge_id, c.open])),
    ).toMatchObject({ [one]: 0, [two]: 0, [three]: thb(6000) });
    expect(
      (await allocations(order)).filter((a) => a.charge_id === three),
    ).toEqual([]);
    threeChecks(shop, order, before, thb(1000), thb(1000));
  });

  it("row 16: a deposit of 2,000 in the till, 200 back: the deposit is not touched", async () => {
    const { order } = await click();
    taken(
      await asStaff(owner, "record_deposit", shop, {
        order_id: order,
        kind: "deposit_in",
        amount: thb(2000),
        method: "cash",
      }),
    );
    const before = noted(shop, order);
    refunded(await refundOrder(owner, shop, request(order, thb(200), thb(200))));
    const m = await money(shop, order);
    expect(m.deposit_held).toBe(thb(2000));
    expect(
      (await payments(order)).map((p) => p.kind).sort(),
    ).toEqual(["credit_applied", "deposit_in", "payment", "refund"]);
    threeChecks(shop, order, before, thb(200), thb(200));
  });

  it("row 17: the answer is lost and staff press again: one refund, one line, the first answer", async () => {
    const { order } = await click();
    const before = noted(shop, order);
    const sent = request(order, thb(200), thb(200));
    const first = refunded(await refundOrder(owner, shop, sent));
    const again = refunded(await refundOrder(owner, shop, sent));
    expect(again).toEqual({ ...first, repeat: true });
    expect(await refundRows(order)).toHaveLength(1);
    expect(await refundCharges(order)).toHaveLength(1);
    threeChecks(shop, order, before, thb(200), thb(200));
  });

  it("row 18: a canceled order with 750 on it, 750 back: all of it was paid too much; no line", async () => {
    const { order, rental } = await click();
    await setChargeStatus(rental, "void");
    await serviceClient()
      .from("orders")
      .update({ status: "canceled" })
      .eq("id", order)
      .throwOnError();
    expect((await money(shop, order)).credit).toBe(thb(750));
    const before = noted(shop, order);
    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(750), 0)),
    );
    expect(answer).toMatchObject({
      lowered: 0,
      credit_refunded: thb(750),
      charge_id: null,
      total: 0,
      paid: 0,
      credit: 0,
    });
    expect(await refundCharges(order)).toEqual([]);
    threeChecks(shop, order, before, thb(750), 0);
  });
});

describe("point 2: the credit closes the very charge the refund opened", () => {
  it("month 2 is paid, a helmet of 300 on month 1 is open, 200 off month 2: the helmet stays open with 300 and month 2 is settled", async () => {
    const order = await makeOrder(shop);
    const one = await charge(shop, order, {
      kind: "period",
      total: thb(6000),
      groups: [[VAT_7, thb(6000)]],
      due_at: "2035-01-01T03:00:00Z",
    });
    const two = await charge(shop, order, {
      kind: "period",
      total: thb(6000),
      groups: [[VAT_7, thb(6000)]],
      due_at: "2035-02-01T03:00:00Z",
    });
    await pays(shop, order, thb(12000));
    // Added to month 1 afterwards, and not paid: the OLDEST open charge.
    const helmet = await charge(shop, order, {
      kind: "addition",
      total: thb(300),
      groups: [[VAT_7, thb(300)]],
      due_at: "2035-01-01T03:00:00Z",
    });
    const before = noted(shop, order);
    expect(before.open).toEqual([
      { charge_id: helmet, rate_bp: VAT_7, open: thb(300) },
    ]);
    const owedBefore = (await moneyOwed(shop)).rows.find(
      (r) => r.order_id === order,
    );

    const answer = refunded(
      await refundOrder(owner, shop, request(order, thb(200), thb(200))),
    );
    expect(answer).toMatchObject({
      total: thb(12100),
      paid: thb(11800),
      open: thb(300),
      credit: 0,
    });
    const [line] = await refundCharges(order);
    expect(line.snapshot.refund!.lines).toEqual([
      { charge_id: two, rate_bp: VAT_7, gross: thb(200), vat: 1308 },
    ]);
    const m = await money(shop, order);
    expect(
      Object.fromEntries(m.charges.map((c) => [c.charge_id, c.open])),
    ).toMatchObject({ [one]: 0, [two]: 0, [helmet]: thb(300), [line.id]: 0 });
    // The helmet was never paid from the credit: what the page calls "paid
    // from credit" on it is nothing.
    expect(
      m.charges.find((c) => c.charge_id === helmet)!.from_credit,
    ).toBe(0);
    expect(m.charges.find((c) => c.charge_id === two)!.from_credit).toBe(
      thb(200),
    );
    // Money owed says of the order what it said before.
    expect(
      (await moneyOwed(shop)).rows.find((r) => r.order_id === order),
    ).toEqual(owedBefore);
    threeChecks(shop, order, before, thb(200), thb(200));
  });

  it("one charge with two VAT rates, partly paid: each rate has open what it had", async () => {
    const order = await makeOrder(shop);
    await charge(shop, order, {
      total: thb(1050),
      groups: [
        [VAT_7, thb(750)],
        [0, thb(300)],
      ],
    });
    await pays(shop, order, thb(750));
    const before = noted(shop, order);
    expect(before.open).toHaveLength(2);
    refunded(await refundOrder(owner, shop, request(order, thb(200), thb(200))));
    threeChecks(shop, order, before, thb(200), thb(200));
  });
});

describe("the lowering is what the window showed", () => {
  it("another number: credit_changed with the number, nothing stored", async () => {
    const { order } = await click(thb(850));
    const before = noted(shop, order);
    const called = await refundOrder(owner, shop, request(order, thb(300), thb(300)));
    expect(called.data).toEqual({
      ok: false,
      reason: "credit_changed",
      lowers: thb(200),
      credit: thb(100),
      total: thb(750),
    });
    expect(await refundRows(order)).toEqual([]);
    threeChecks(shop, order, before, 0, 0);
  });
});
