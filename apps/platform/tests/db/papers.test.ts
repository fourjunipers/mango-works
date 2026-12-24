/**
 * Papers, part 1.2 (migration 20270101003220; documents-and-emails.md §2 to
 * §5, §8 and its part of §15): the tables, the numbers, and the trigger that
 * makes a paper for each payment.
 *
 * Every row of §3's table to the satang, the two checks, the lines rule,
 * which paper a row gets, the numbers, the switch, who may read, and the
 * history that holds ids only.
 *
 * Money is in satang. Bangkok shops: THB, the rental at 7%.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createCustomer,
  createTenant,
  type Db,
  deleteTenant,
  holding,
  serviceClient,
  sql,
  sqlBackground,
  sqlValue,
  type TestTenant,
} from "./helpers";
import {
  addCharge,
  asStaff,
  brokenInvariants,
  ledger,
  makeOrder,
  money,
  payments,
  serverPays,
  taken,
} from "./ledger";
import {
  BANGKOK,
  brokenChecks,
  figures,
  vatOf,
  makeMissing,
  nextNumber,
  openSwitch,
  orderDocuments,
  type Paper,
  paperOf,
  papers,
  papersList,
  papersOf,
  saveSettings,
  SELLER,
  shopPapers,
  switchOn,
} from "./papers";

/** Registered for VAT, papers on. */
let bkk: TestTenant;
/** Not registered, papers on. */
let plain: TestTenant;
/** Papers never switched on. */
let off: TestTenant;
const tenants: TestTenant[] = [];
const service = serviceClient();
const thb = (baht: number) => Math.round(baht * 100);
const VAT_7 = 700;
const T1 = "2035-03-05T03:00:00Z";
const T2 = "2035-03-06T03:00:00Z";
const T3 = "2035-03-07T03:00:00Z";

const shop = async (
  label: string,
  place: Parameters<typeof createTenant>[1] = BANGKOK,
) => {
  const tenant = await createTenant(label, place);
  tenants.push(tenant);
  return tenant;
};

/** A rental of ฿1,500.00 with VAT inside, on a new order. */
const rentalOrder = async (
  tenant: TestTenant = bkk,
  total = thb(1500),
  taxed = total,
) => {
  const order = await makeOrder(tenant);
  const charge = await addCharge(tenant, order, {
    total,
    groups: taxed ? [[VAT_7, taxed]] : [],
  });
  return { order, charge };
};

const pay = (
  tenant: TestTenant,
  order: string,
  amount: number,
  more: Record<string, unknown> = {},
) => serverPays(tenant, order, amount, { received_at: T1, ...more });

const deposit = async (
  tenant: TestTenant,
  order: string,
  kind: string,
  amount: number,
  more: Record<string, unknown> = {},
) =>
  taken(
    await ledger(service, "record_deposit", tenant, {
      order_id: order,
      kind,
      amount,
      source: "system",
      received_at: T2,
      ...(kind === "deposit_in" || kind === "deposit_out"
        ? { method: "cash" }
        : kind === "deposit_hold"
          ? { method: "card" }
          : {}),
      ...more,
    }),
  );

const refund = async (
  tenant: TestTenant,
  order: string,
  amount: number,
  more: Record<string, unknown> = {},
) =>
  taken(
    await ledger(service, "record_refund", tenant, {
      order_id: order,
      amount,
      method: "cash",
      source: "system",
      received_at: T3,
      ...more,
    }),
  );

const kinds = async (order: string) => (await papers(order)).map((p) => p.kind);

/** The order's buyer details, written as the database's owner. */
const setBuyer = (
  tenant: TestTenant,
  order: string,
  values: Record<string, string | boolean | null>,
) => {
  const columns = Object.keys(values);
  const literal = (v: string | boolean | null) =>
    v === null ? "null" : typeof v === "boolean" ? String(v) : `'${v.replaceAll("'", "''")}'`;
  sqlValue(`
    insert into platform.order_buyers (tenant_id, order_id, ${columns.join(", ")})
    values ('${tenant.id}', '${order}', ${columns.map((c) => literal(values[c])).join(", ")})
    on conflict (tenant_id, order_id) do update
    set ${columns.map((c) => `${c} = excluded.${c}`).join(", ")};
  `);
};

beforeAll(async () => {
  bkk = await shop("papers-bkk");
  plain = await shop("papers-plain");
  off = await shop("papers-off");
  await switchOn(bkk);
  await switchOn(plain, { registered: false });
}, 240_000);

afterAll(async () => {
  for (const tenant of tenants) await deleteTenant(tenant);
}, 240_000);

describe("the figures: every row of section 3's table, to the satang", () => {
  it("A. VAT inside: ฿1,500.00 paid makes one tax invoice, 1,500.00 / 1,401.87 / 98.13, and the order page shows the same row", async () => {
    const { order, charge } = await rentalOrder();
    const paid = await pay(bkk, order, thb(1500));
    const paper = await paperOf(paid.payment_id);
    expect(figures(paper)).toEqual({
      kind: "TI",
      total: 150000,
      before_vat: 140187,
      vat: 9813,
    });
    expect(paper.currency).toBe("THB");
    expect(paper.code).toBe(`TI-2035-${String(paper.number).padStart(5, "0")}`);
    expect(paper.doc_date).toBe("2035-03-05");
    expect(paper.content.rate_groups).toEqual([
      { rate_bp: 700, gross: 150000, net: 140187, vat: 9813 },
    ]);
    expect(paper.content.lines).toEqual([
      expect.objectContaining({ kind: "charge", charge: "rental", amount: 150000, rates: [700] }),
    ]);
    expect(charge).toBeTruthy();
    expect(paper.content.seller).toMatchObject({
      legal_name: SELLER.legal_name,
      address: SELLER.address,
      tax_id: SELLER.tax_id,
      branch: { type: "head_office" },
    });
    // The order page shows the same row and the same VAT.
    const row = (await payments(order))[0];
    expect(row.amount).toBe(paper.total);
    expect(row.rate_groups).toEqual([
      { rate_bp: 700, gross: "150000", net: "140187", vat: "9813" },
    ]);
    expect(await money(bkk, order)).toMatchObject({ paid: 150000, balance: 0 });
  });

  it("B. VAT on top: ฿1,500.00 + ฿105.00 makes a tax invoice of 1,605.00 / 1,500.00 / 105.00", async () => {
    const { order } = await rentalOrder(bkk, thb(1605));
    const paid = await pay(bkk, order, thb(1605));
    expect(figures(await paperOf(paid.payment_id))).toEqual({
      kind: "TI",
      total: 160500,
      before_vat: 150000,
      vat: 10500,
    });
    expect((await money(bkk, order)).paid).toBe(160500);
  });

  it("C. A deposit of ฿3,000.00 held and given back: a deposit slip and a return slip of 3,000.00 each, no VAT, and total and paid stay 1,500.00", async () => {
    const { order } = await rentalOrder();
    await pay(bkk, order, thb(1500));
    const held = await deposit(bkk, order, "deposit_in", thb(3000));
    const slip = await paperOf(held.payment_id);
    expect(figures(slip)).toEqual({ kind: "DP", total: 300000, before_vat: 300000, vat: 0 });
    expect(slip.content.rate_groups).toEqual([]);
    expect(slip.content.deposit_held_after).toBe(300000);
    expect(slip.code).toMatch(/^DP-2035-\d{5}$/);
    const back = await deposit(bkk, order, "deposit_out", thb(3000), {
      deposit_source_id: held.payment_id,
    });
    const returned = await paperOf(back.payment_id);
    expect(figures(returned)).toEqual({
      kind: "DR",
      total: 300000,
      before_vat: 300000,
      vat: 0,
    });
    expect(returned.corrects_document_id).toBe(slip.id);
    expect(returned.content.deposit_slip_numbers).toEqual([
      { number: slip.code, amount: 300000 },
    ]);
    expect(returned.content.deposit_held_after).toBe(0);
    expect(returned.content.deposit_return).toEqual({
      taken: 300000,
      kept: [],
      returned_earlier: 0,
    });
    expect(await kinds(order)).toEqual(["TI", "DP", "DR"]);
    expect(await money(bkk, order)).toMatchObject({ paid: 150000, deposit_held: 0 });
  });

  it("D. A deposit partly kept: ฿1,200.00 for damage without VAT is paid from the deposit (a receipt, 'paid from the deposit'), the rest is a return slip of 1,800.00; total and paid 2,700.00, deposit held 0.00", async () => {
    const { order } = await rentalOrder();
    await pay(bkk, order, thb(1500));
    const held = await deposit(bkk, order, "deposit_in", thb(3000));
    const damage = await addCharge(bkk, order, { kind: "addition", total: thb(1200) });
    const kept = await deposit(bkk, order, "deposit_capture", thb(1200), {
      deposit_source_id: held.payment_id,
    });
    const receipt = await paperOf(kept.payment_id);
    expect(figures(receipt)).toEqual({
      kind: "RC",
      total: 120000,
      before_vat: 120000,
      vat: 0,
    });
    expect(receipt.content.payment).toMatchObject({ method: "deposit" });
    expect(damage).toBeTruthy();
    expect(receipt.content.lines).toEqual([
      expect.objectContaining({ kind: "charge", charge: "item", amount: 120000, rates: [null] }),
    ]);
    // The row that takes the kept deposit has no paper of its own.
    expect(await papersOf(kept.capture_id as string)).toEqual([]);
    const back = await deposit(bkk, order, "deposit_out", thb(1800), {
      deposit_source_id: held.payment_id,
    });
    expect(figures(await paperOf(back.payment_id))).toEqual({
      kind: "DR",
      total: 180000,
      before_vat: 180000,
      vat: 0,
    });
    expect(await kinds(order)).toEqual(["TI", "DP", "RC", "DR"]);
    expect(await money(bkk, order)).toMatchObject({ paid: 270000, deposit_held: 0 });
    expect(brokenChecks(bkk)).toEqual([]);
  });

  it("E. A part payment: ฿500.00 now is tax invoice 1 (500.00 / 467.29 / 32.71), ฿1,000.00 later is tax invoice 2 (1,000.00 / 934.58 / 65.42); paid 1,500.00, VAT 98.13", async () => {
    const { order } = await rentalOrder();
    const first = await pay(bkk, order, thb(500));
    expect(figures(await paperOf(first.payment_id))).toEqual({
      kind: "TI",
      total: 50000,
      before_vat: 46729,
      vat: 3271,
    });
    expect(await money(bkk, order)).toMatchObject({ paid: 50000, balance: 100000 });
    const second = await pay(bkk, order, thb(1000), { received_at: T2 });
    expect(figures(await paperOf(second.payment_id))).toEqual({
      kind: "TI",
      total: 100000,
      before_vat: 93458,
      vat: 6542,
    });
    const both = await papers(order);
    expect(both[1].number).toBe(both[0].number + 1);
    expect(both.reduce((sum, p) => sum + vatOf(p), 0)).toBe(9813);
    expect((await money(bkk, order)).paid).toBe(150000);
  });

  it("F. An extension after the receipt: ฿1,000.00 more makes a second tax invoice (1,000.00 / 934.58 / 65.42); total and paid 2,500.00, VAT 163.55", async () => {
    const { order } = await rentalOrder();
    await pay(bkk, order, thb(1500));
    await addCharge(bkk, order, {
      kind: "extension",
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const second = await pay(bkk, order, thb(1000), { received_at: T2 });
    const paper = await paperOf(second.payment_id);
    expect(figures(paper)).toEqual({ kind: "TI", total: 100000, before_vat: 93458, vat: 6542 });
    expect(paper.content.lines).toEqual([
      expect.objectContaining({ kind: "charge", charge: "extension", amount: 100000 }),
    ]);
    expect((await papers(order)).reduce((sum, p) => sum + vatOf(p), 0)).toBe(16355);
    expect((await money(bkk, order)).paid).toBe(250000);
  });

  it("G. A refund after the tax invoice: the bike comes back early and ฿500.00 is returned on a credit note that names A's number, 500.00 / 467.29 / 32.71; total and paid 1,000.00, VAT 65.42", async () => {
    const { order } = await rentalOrder();
    const paid = await pay(bkk, order, thb(1500));
    const invoice = await paperOf(paid.payment_id);
    const credit = await addCharge(bkk, order, {
      kind: "early_return",
      total: -thb(500),
      groups: [[VAT_7, -thb(500)]],
    });
    const back = await refund(bkk, order, thb(500));
    const note = await paperOf(back.payment_id);
    expect(figures(note)).toEqual({ kind: "CN", total: 50000, before_vat: 46729, vat: 3271 });
    expect(note.corrects_document_id).toBe(invoice.id);
    expect(note.content.corrects).toEqual({
      number: invoice.code,
      date: "2035-03-05",
      figures: { original: 140187, difference: 46729, right: 93458 },
      earlier: [],
      invoice_left: [{ rate_bp: 700, net: 140187, vat: 9813 }],
    });
    expect(note.content.reason).toBe("shorter_rental");
    expect(credit).toBeTruthy();
    expect(note.content.lines).toEqual([
      expect.objectContaining({
        kind: "charge",
        charge: "other",
        title: "คืนก่อนกำหนด",
        amount: 50000,
        rates: [700],
      }),
    ]);
    expect((await money(bkk, order)).paid).toBe(100000);
    expect(vatOf(invoice) - vatOf(note)).toBe(6542);
  });

  it("H and H2. A discount of 10%: ฿1,350.00 makes 1,350.00 / 1,261.68 / 88.32; with VAT on top ฿1,350.00 + ฿94.50 makes 1,444.50 / 1,350.00 / 94.50", async () => {
    const inside = await rentalOrder(bkk, thb(1350));
    const h = await pay(bkk, inside.order, thb(1350));
    expect(figures(await paperOf(h.payment_id))).toEqual({
      kind: "TI",
      total: 135000,
      before_vat: 126168,
      vat: 8832,
    });
    const onTop = await rentalOrder(bkk, 144450);
    const h2 = await pay(bkk, onTop.order, 144450);
    expect(figures(await paperOf(h2.payment_id))).toEqual({
      kind: "TI",
      total: 144450,
      before_vat: 135000,
      vat: 9450,
    });
  });

  it("I. Canceled before payment: no paper at all", async () => {
    const { order } = await rentalOrder();
    sqlValue(
      `select platform_private.void_order_charges('${bkk.id}', '${order}');`,
    );
    expect(await papers(order)).toEqual([]);
    expect((await orderDocuments(bkk.members.staff.db, bkk, order)).payments).toEqual([]);
  });

  it("J. Canceled after payment: ฿1,000.00 refunded and ฿500.00 written off leave a tax invoice of 1,500.00 and a credit note of 1,000.00 with the line 'Money returned'; net 500.00, net VAT 32.71, paid 0.00", async () => {
    const { order } = await rentalOrder();
    const paid = await pay(bkk, order, thb(1500));
    sqlValue(
      `begin;
       select set_config('platform.voiding_order', '${order}', true);
       select platform_private.void_order_charges('${bkk.id}', '${order}');
       commit;`,
    );
    const back = await refund(bkk, order, thb(1000));
    const written = await service.rpc("write_off_credit", {
      p_tenant_id: bkk.id,
      p_order_id: order,
    });
    expect(written.data).toMatchObject({ ok: true });
    const [invoice, note] = await papers(order);
    expect(await kinds(order)).toEqual(["TI", "CN"]);
    expect(invoice.payment_id).toBe(paid.payment_id);
    expect(note.payment_id).toBe(back.payment_id);
    expect(figures(note)).toEqual({ kind: "CN", total: 100000, before_vat: 93458, vat: 6542 });
    // The refund has no allocations: without this line the note would have a
    // total and no lines.
    expect(note.content.lines).toEqual([
      expect.objectContaining({ kind: "returned", charge: null, amount: 100000, rates: [700] }),
    ]);
    expect(invoice.total - note.total).toBe(50000);
    expect(vatOf(invoice) - vatOf(note)).toBe(3271);
    expect((await money(bkk, order)).paid).toBe(0);
    expect(brokenChecks(bkk)).toEqual([]);
  });

  it("K. A lost helmet without VAT: ฿1,500.00 + ฿500.00 in one payment make one tax invoice of 2,000.00 / 1,901.87 / 98.13 with the ฿500.00 on a line without VAT", async () => {
    const order = await makeOrder(bkk);
    const rental = await addCharge(bkk, order, {
      total: thb(1500),
      groups: [[VAT_7, thb(1500)]],
    });
    const helmet = await addCharge(bkk, order, { kind: "addition", total: thb(500) });
    const paid = await pay(bkk, order, thb(2000));
    const paper = await paperOf(paid.payment_id);
    expect(figures(paper)).toEqual({ kind: "TI", total: 200000, before_vat: 190187, vat: 9813 });
    expect(paper.content.rate_groups).toEqual([
      { rate_bp: 700, gross: 150000, net: 140187, vat: 9813 },
      { rate_bp: null, gross: 50000, net: 50000, vat: 0 },
    ]);
    expect(rental && helmet).toBeTruthy();
    expect(paper.content.lines).toEqual([
      expect.objectContaining({ charge: "rental", amount: 150000, rates: [700] }),
      expect.objectContaining({ charge: "item", amount: 50000, rates: [null] }),
    ]);
    expect((await money(bkk, order)).paid).toBe(200000);
  });

  it("a second credit note on one invoice starts from what the first one left: after 300.00, a note of 200.00 prints original value 1,121.50, right value 934.58, difference 186.92, VAT 13.08, and names the earlier note", async () => {
    const { order } = await rentalOrder();
    await pay(bkk, order, thb(1500));
    await addCharge(bkk, order, {
      kind: "difference",
      total: -thb(300),
      groups: [[VAT_7, -thb(300)]],
    });
    const first = await refund(bkk, order, thb(300));
    await addCharge(bkk, order, {
      kind: "difference",
      total: -thb(200),
      groups: [[VAT_7, -thb(200)]],
    });
    const second = await refund(bkk, order, thb(200));
    const one = await paperOf(first.payment_id);
    const two = await paperOf(second.payment_id);
    expect(two.number).toBe(one.number + 1);
    expect(two.content.corrects).toMatchObject({
      figures: { original: 112150, right: 93458, difference: 18692 },
      earlier: [one.code],
    });
    expect(vatOf(two)).toBe(1308);
  });

  it("another currency: ¥3,300 with 10% inside prints ¥3,000 and ¥300, whole yen", async () => {
    const tokyo = await shop("papers-tokyo", {
      country: "JP",
      currency: "JPY",
      locale: "ja-JP",
      timezone: "Asia/Tokyo",
    });
    await switchOn(tokyo);
    const order = await makeOrder(tokyo);
    await addCharge(tokyo, order, { total: 3300, groups: [[1000, 3300]] });
    const paid = await pay(tokyo, order, 3300);
    const paper = await paperOf(paid.payment_id);
    expect(figures(paper)).toEqual({ kind: "TI", total: 3300, before_vat: 3000, vat: 300 });
    expect(paper.currency).toBe("JPY");
  });
});

describe("the lines come only from the allocations written with the payment", () => {
  it("money on no charge has a line of its own, 'Paid in advance'", async () => {
    const { order, charge } = await rentalOrder(bkk, thb(1000));
    const paid = await pay(bkk, order, thb(1400));
    const paper = await paperOf(paid.payment_id);
    expect(paper.total).toBe(140000);
    expect(paper.content.lines).toEqual([
      expect.objectContaining({ kind: "charge", amount: 100000, rates: [700] }),
      // What is paid ahead has no rate yet: the ledger stores it without VAT.
      expect.objectContaining({ kind: "advance", charge: null, amount: 40000, rates: [null] }),
    ]);
    expect(charge).toBeTruthy();
  });

  it("a missing paper made the day after a cancel has the same lines as one made at once; a name the paper can't print leaves it missing and says why", async () => {
    // Made at once.
    const now = await rentalOrder();
    const paidNow = await pay(bkk, now.order, thb(1500));
    const atOnce = await paperOf(paidNow.payment_id);

    // The same order, but the buyer's name is in letters a paper can't print.
    const later = await rentalOrder();
    setBuyer(bkk, later.order, { name: "Иван Петров" });
    const paidLater = await pay(bkk, later.order, thb(1500));
    expect(await papersOf(paidLater.payment_id)).toEqual([]);
    expect((await money(bkk, later.order)).paid).toBe(150000);
    const refused = await makeMissing(bkk.members.manager.db, bkk, paidLater.payment_id);
    expect(refused.data).toEqual({
      ok: false,
      reason: "paper_failed",
      why: "paper_name_unprintable",
    });
    // Canceled: the money now sits on no charge.
    sqlValue(
      `begin;
       select set_config('platform.voiding_order', '${later.order}', true);
       select platform_private.void_order_charges('${bkk.id}', '${later.order}');
       commit;`,
    );
    setBuyer(bkk, later.order, { name: "Ivan Petrov" });
    taken(await makeMissing(bkk.members.manager.db, bkk, paidLater.payment_id));
    const made = await paperOf(paidLater.payment_id);
    const shape = (p: Paper) =>
      p.content.lines.map((l) => ({ kind: l.kind, charge: l.charge, amount: l.amount, rates: l.rates }));
    expect(shape(made)).toEqual(shape(atOnce));
    expect(shape(made)).toEqual([{ kind: "charge", charge: "rental", amount: 150000, rates: [700] }]);
    expect(made.content.buyer).toMatchObject({ name: "Ivan Petrov" });
    expect(figures(made)).toEqual(figures(atOnce));
  });
});

describe("a paper that would be wrong is not made", () => {
  const why = async (tenant: TestTenant, payment: string) =>
    (await makeMissing(tenant.members.manager.db, tenant, payment)).data;
  /** A payment row written past the ledger's functions, as only the database's owner can. */
  const oddPayment = (tenant: TestTenant, order: string, more: string, values: string) =>
    sqlValue(`
      insert into platform.payments (
        tenant_id, order_id, kind, method, amount, currency, source, received_at${more})
      values ('${tenant.id}', '${order}', 'payment', 'cash', 10000, '${tenant.currency}',
        'system', '${T1}'${values})
      returning id;
    `).split("\n")[0];

  it("VAT on a payment of a shop that is not registered: no receipt with VAT on it, the payment is saved and says why", async () => {
    const odd = await shop("papers-odd-plain");
    await switchOn(odd, { registered: false });
    const order = await makeOrder(odd);
    await addCharge(odd, order, { total: thb(1070), groups: [[VAT_7, thb(1070)]] });
    const paid = await pay(odd, order, thb(1070));
    expect((await money(odd, order)).paid).toBe(107000);
    expect(await papersOf(paid.payment_id)).toEqual([]);
    expect(await why(odd, paid.payment_id)).toEqual({
      ok: false,
      reason: "paper_failed",
      why: "paper_vat_unregistered",
    });
  });

  it("rate groups that don't add up to the amount, and text a paper can't print: no paper, and it says why", async () => {
    const odd = await shop("papers-odd");
    await switchOn(odd);
    const order = await makeOrder(odd);
    await addCharge(odd, order, { total: thb(500), groups: [[VAT_7, thb(500)]] });
    // 100.00 received, but its VAT groups say 50.00.
    const short = oddPayment(
      odd,
      order,
      ", rate_groups",
      `, '[{"rate_bp": 700, "gross": "5000", "net": "4673", "vat": "327"}]'::jsonb`,
    );
    expect(await papersOf(short)).toEqual([]);
    expect(await why(odd, short)).toEqual({
      ok: false,
      reason: "paper_failed",
      why: "paper_sum_mismatch",
    });
    // 100.00 with 7% inside holds 6.54 of VAT; a row that says 6.55 is not
    // the ledger's own sum, and the drawing would refuse it.
    const off = oddPayment(
      odd,
      order,
      ", rate_groups",
      `, '[{"rate_bp": 700, "gross": "10000", "net": "9345", "vat": "655"}]'::jsonb`,
    );
    expect(await papersOf(off)).toEqual([]);
    expect(await why(odd, off)).toEqual({
      ok: false,
      reason: "paper_failed",
      why: "paper_vat_not_formula",
    });
    // The seller's name in letters a paper can't print (it can't be saved
    // so; put there behind the function's back).
    const other = await makeOrder(odd);
    sqlValue(`
      update platform.document_settings set legal_name = 'Чек 7'
      where tenant_id = '${odd.id}';`);
    const unprintable = oddPayment(
      odd,
      other,
      ", rate_groups",
      `, '[{"rate_bp": null, "gross": "10000", "net": "10000", "vat": "0"}]'::jsonb`,
    );
    expect(await papersOf(unprintable)).toEqual([]);
    expect(await why(odd, unprintable)).toEqual({
      ok: false,
      reason: "paper_failed",
      why: "paper_text_unprintable",
    });
    expect((await shopPapers(odd)).length).toBe(0);
  });

  it("a credit note is never made beside an invoice that is missing: the refund waits, and the button makes both in order", async () => {
    const odd = await shop("papers-odd-note");
    await switchOn(odd);
    const order = await makeOrder(odd);
    await addCharge(odd, order, { total: thb(1500), groups: [[VAT_7, thb(1500)]] });
    setBuyer(odd, order, { name: "\u0418\u0432\u0430\u043d" });
    const paid = await pay(odd, order, thb(1500));
    expect(await papersOf(paid.payment_id)).toEqual([]);
    setBuyer(odd, order, { name: "Ivan" });
    await addCharge(odd, order, {
      kind: "difference",
      total: -thb(500),
      groups: [[VAT_7, -thb(500)]],
    });
    const back = await refund(odd, order, thb(500), { received_at: T2 });
    // The refund is saved; no credit note stands alone.
    expect((await money(odd, order)).paid).toBe(100000);
    expect(await kinds(order)).toEqual([]);
    expect(
      (await papersList(odd.members.owner.db, odd)).missing!.map((m) => m.kind),
    ).toEqual(["TI", "CN"]);
    taken(await makeMissing(odd.members.staff.db, odd, back.payment_id));
    const [invoice, note] = await papers(order);
    expect([invoice.kind, note.kind]).toEqual(["TI", "CN"]);
    expect(note.corrects_document_id).toBe(invoice.id);
    expect(brokenChecks(odd)).toEqual([]);
  });
});

describe("which paper a row gets", () => {
  it("a payment with no VAT in it gets a receipt from a registered shop too, and its refund a refund receipt", async () => {
    const order = await makeOrder(bkk);
    await addCharge(bkk, order, { kind: "addition", total: thb(500) });
    const paid = await pay(bkk, order, thb(500));
    const receipt = await paperOf(paid.payment_id);
    expect(figures(receipt)).toEqual({ kind: "RC", total: 50000, before_vat: 50000, vat: 0 });
    await addCharge(bkk, order, { kind: "difference", total: -thb(200) });
    const back = await refund(bkk, order, thb(200));
    const note = await paperOf(back.payment_id);
    expect(note.kind).toBe("RF");
    expect(note.corrects_document_id).toBe(receipt.id);
  });

  it("a shop that is not registered gives receipts; after it registers, the refund of an old receipt stays a refund receipt and a new payment with VAT gets a tax invoice", async () => {
    const late = await shop("papers-registers");
    await switchOn(late, { registered: false });
    const order = await makeOrder(late);
    await addCharge(late, order, { total: thb(1500) });
    const paid = await pay(late, order, thb(1500));
    expect((await paperOf(paid.payment_id)).kind).toBe("RC");
    taken(
      await saveSettings(late.members.owner.db, late, { vat_registered: true }),
    );
    await addCharge(late, order, { kind: "difference", total: -thb(500) });
    const back = await refund(late, order, thb(500));
    expect((await paperOf(back.payment_id)).kind).toBe("RF");
    const next = await rentalOrder(late);
    const paidNext = await pay(late, next.order, thb(1500));
    expect((await paperOf(paidNext.payment_id)).kind).toBe("TI");
    expect(brokenChecks(late)).toEqual([]);
  });

  it("no paper for: credit used on another charge, a write-off, tax withheld, a chargeback, a reversal, a card hold placed and released, and the row that takes a kept deposit", async () => {
    const { order } = await rentalOrder(bkk, thb(2000));
    const paid = await pay(bkk, order, thb(1000));
    // Credit used on another charge.
    await addCharge(bkk, order, {
      kind: "difference",
      total: -thb(300),
      groups: [[VAT_7, -thb(300)]],
    });
    // Tax withheld, a chargeback and its reversal: the server's rows.
    await pay(bkk, order, thb(100), { kind: "withholding", method: null });
    const charged = taken(
      await ledger(service, "record_chargeback", bkk, {
        order_id: order,
        payment_id: paid.payment_id,
        source: "provider",
        provider: "stripe",
        provider_ref: `dp_${randomUUID()}`,
        received_at: T2,
      }),
    );
    taken(
      await ledger(service, "record_reversal", bkk, {
        order_id: order,
        reverses_payment_id: charged.payment_id,
        source: "provider",
        received_at: T3,
      }),
    );
    const hold = await deposit(bkk, order, "deposit_hold", thb(1000));
    await deposit(bkk, order, "deposit_release", thb(1000), {
      deposit_source_id: hold.payment_id,
    });
    const rows = await payments(order);
    expect(rows.map((r) => r.kind).sort()).toEqual(
      [
        "chargeback",
        "credit_applied",
        "deposit_hold",
        "deposit_release",
        "payment",
        "reversal",
        "withholding",
      ].sort(),
    );
    expect(await kinds(order)).toEqual(["TI"]);
    const read = await orderDocuments(bkk.members.owner.db, bkk, order);
    expect(read.payments!.filter((p) => p.paper === "missing")).toEqual([]);
    expect((await papersList(bkk.members.owner.db, bkk)).missing).toEqual([]);
  });

  it("a row marked 'typed wrong' makes no credit note and is on no list, and a missing paper of an undone payment is no longer missing", async () => {
    const { order } = await rentalOrder();
    const paid = await pay(bkk, order, thb(1500));
    const undo = (payment: string, amount: number) =>
      sqlValue(`
        insert into platform.payments (
          tenant_id, order_id, kind, method, amount, currency, refunds_payment_id, source,
          received_at, rate_groups, typed_wrong)
        select tenant_id, order_id, 'refund', method, ${amount}, currency, id, 'system',
          received_at, rate_groups, true
        from platform.payments where id = '${payment}'
        returning id;
      `).split("\n")[0];
    const row = undo(paid.payment_id, thb(1500));
    expect(await papersOf(row)).toEqual([]);
    expect(await kinds(order)).toEqual(["TI"]);
    const read = await orderDocuments(bkk.members.owner.db, bkk, order);
    expect(read.payments).toEqual([
      expect.objectContaining({ payment_id: paid.payment_id, paper: "undone" }),
      expect.objectContaining({ payment_id: row, paper: "none" }),
    ]);

    // A payment whose paper is missing, then undone: on no list.
    const other = await rentalOrder();
    setBuyer(bkk, other.order, { name: "张伟" });
    const missing = await pay(bkk, other.order, thb(1500));
    expect((await papersList(bkk.members.owner.db, bkk)).missing).toEqual([
      expect.objectContaining({ payment_id: missing.payment_id }),
    ]);
    undo(missing.payment_id, thb(1500));
    expect((await papersList(bkk.members.owner.db, bkk)).missing).toEqual([]);
    expect(
      (await makeMissing(bkk.members.owner.db, bkk, missing.payment_id)).data,
    ).toEqual({ ok: false, reason: "not_missing" });
    // The mark is for refund rows only.
    expect(
      sql(`
        insert into platform.payments (
          tenant_id, order_id, kind, method, amount, currency, source, received_at, typed_wrong)
        select tenant_id, order_id, 'payment', 'cash', 100, currency, 'system', received_at, true
        from platform.payments where id = '${paid.payment_id}';
      `).failed,
    ).toContain("payments_typed_wrong_check");
  });

  it("a canceled order with a written-off credit makes no wrong paper: the write-off the cancel moves and the reversal it writes get none", async () => {
    const { order } = await rentalOrder();
    await pay(bkk, order, thb(1500));
    await addCharge(bkk, order, {
      kind: "difference",
      total: -thb(500),
      groups: [[VAT_7, -thb(500)]],
    });
    const written = await service.rpc("write_off_credit", {
      p_tenant_id: bkk.id,
      p_order_id: order,
    });
    expect(written.data).toMatchObject({ ok: true });
    sqlValue(
      `begin;
       select set_config('platform.voiding_order', '${order}', true);
       select platform_private.void_order_charges('${bkk.id}', '${order}');
       commit;`,
    );
    const rows = (await payments(order)).map((r) => r.kind);
    expect(rows).toContain("reversal");
    expect(rows.filter((k) => k === "credit_write_off").length).toBe(2);
    expect(await kinds(order)).toEqual(["TI"]);
    expect(brokenChecks(bkk)).toEqual([]);
  });

  it("a Moto Mangos order gets no payment papers yet, and an order whose customer withholds tax gets none: both say why, and neither is listed as missing", async () => {
    const moto = await makeOrder(bkk);
    sqlValue(
      `update platform.orders set channel = 'marketplace' where id = '${moto}';`,
    );
    await addCharge(bkk, moto, { total: thb(1500), groups: [[VAT_7, thb(1500)]] });
    await pay(bkk, moto, thb(1500));
    await deposit(bkk, moto, "deposit_in", thb(1000));
    expect(await papers(moto)).toEqual([]);
    expect(await orderDocuments(bkk.members.staff.db, bkk, moto)).toMatchObject({
      ok: true,
      no_papers: "marketplace",
    });

    const company = await rentalOrder(bkk, thb(10700));
    setBuyer(bkk, company.order, { name: "Siam Trading Co., Ltd.", withholds_tax: true });
    await pay(bkk, company.order, thb(10200));
    expect(await papers(company.order)).toEqual([]);
    expect(
      await orderDocuments(bkk.members.staff.db, bkk, company.order),
    ).toMatchObject({ ok: true, no_papers: "withholds_tax" });
    expect((await papersList(bkk.members.owner.db, bkk)).missing).toEqual([]);
  });

  it("'since papers were switched on' is when the row was recorded: a payment dated before the switch but recorded after it gets its paper; one recorded before has none, and neither has its refund", async () => {
    const fresh = await shop("papers-since");
    const before = await rentalOrder(fresh);
    const early = await pay(fresh, before.order, thb(1500));
    await switchOn(fresh);
    // Dated a year before the switch, recorded after it.
    const after = await rentalOrder(fresh);
    const dated = await pay(fresh, after.order, thb(1500), {
      received_at: "2025-06-01T03:00:00Z",
    });
    const paper = await paperOf(dated.payment_id);
    expect(paper).toMatchObject({ kind: "TI", year: 2025, doc_date: "2025-06-01" });
    // The earlier payment's refund, recorded after the switch.
    await addCharge(fresh, before.order, {
      kind: "difference",
      total: -thb(500),
      groups: [[VAT_7, -thb(500)]],
    });
    const back = await refund(fresh, before.order, thb(500));
    expect(await papers(before.order)).toEqual([]);
    const read = await orderDocuments(fresh.members.staff.db, fresh, before.order);
    expect(read.payments).toEqual([
      expect.objectContaining({ payment_id: early.payment_id, paper: "before_switch" }),
      expect.objectContaining({ payment_id: back.payment_id, paper: "before_switch" }),
    ]);
    expect((await papersList(fresh.members.owner.db, fresh)).missing).toEqual([]);
    expect(brokenChecks(fresh).filter((l) => !l.includes(before.order))).toEqual([]);
  });

  it("a refund whose VAT follows the invoice (the end of the refund rule) gets its credit note and is on the Papers page for a look", async () => {
    // The helmet order of part 1.R: ฿1,500.00 with VAT paid; the booking
    // becomes ฿500.00 cheaper and a ฿500.00 helmet without VAT is added;
    // canceled and restored, ฿500.00 of the payment sits on the helmet.
    const order = await makeOrder(bkk);
    const rental = await addCharge(bkk, order, {
      total: thb(1500),
      groups: [[VAT_7, thb(1500)]],
    });
    const paid = await pay(bkk, order, thb(1500));
    sqlValue(`update platform.order_charges set status = 'void' where id = '${rental}';`);
    await addCharge(bkk, order, { total: thb(1000), groups: [[VAT_7, thb(1000)]] });
    const helmet = await addCharge(bkk, order, { kind: "addition", total: thb(500) });
    sqlValue(`update platform.order_charges set status = 'void' where id = '${helmet}';`);
    const back = await refund(bkk, order, thb(500), {
      payment_id: paid.payment_id,
    });
    const row = (await payments(order)).find((p) => p.id === back.payment_id)!;
    const note = await paperOf(back.payment_id);
    expect(note.kind).toBe("CN");
    expect(vatOf(note)).toBe(
      row.rate_groups!.reduce((sum, g) => sum + Number(g.vat), 0),
    );
    if (row.vat_from_invoice) {
      expect(
        (await orderDocuments(bkk.members.staff.db, bkk, order)).documents?.find(
          (d) => d.document_id === note.id,
        )?.look,
      ).toBe(true);
      expect((await papersList(bkk.members.manager.db, bkk)).look).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ payment_id: back.payment_id }),
        ]),
      );
    }
  });
});

describe("the buyer", () => {
  it("the name is the order's 'Paper to', else the customer's, else nobody's (a walk-in); details saved for another customer are not printed", async () => {
    const anna = await createCustomer(bkk.id, "Anna Schmidt");
    const ben = await createCustomer(bkk.id, "Ben Carter");
    const named = async (customer: string | null) => {
      const { order } = await rentalOrder();
      if (customer)
        sqlValue(
          `update platform.orders set customer_id = '${customer}' where id = '${order}';`,
        );
      return order;
    };
    // Nobody.
    const walkIn = await named(null);
    const one = await paperOf((await pay(bkk, walkIn, thb(1500))).payment_id);
    expect(one.customer_id).toBeNull();
    expect(one.content.buyer).toEqual({ name: null, address: null, tax_id: null, branch: null, nationality: null, passport_encrypted: null });
    expect((await orderDocuments(bkk.members.staff.db, bkk, walkIn)).buyer).toEqual({
      source: "walk_in",
      name: null,
    });
    // The customer's name.
    const annas = await named(anna);
    const two = await paperOf((await pay(bkk, annas, thb(1500))).payment_id);
    expect(two.customer_id).toBe(anna);
    expect(two.content.buyer).toEqual({ ...{ name: null, address: null, tax_id: null, branch: null, nationality: null, passport_encrypted: null }, name: "Anna Schmidt" });
    // The order's own details.
    const company = await named(anna);
    setBuyer(bkk, company, {
      customer_id: anna,
      name: "Schmidt GmbH",
      address: "Hauptstrasse 1, 10115 Berlin",
      tax_id: "DE123456789",
      branch: "00000",
    });
    const three = await paperOf((await pay(bkk, company, thb(1500))).payment_id);
    expect(three.content.buyer).toEqual({
      name: "Schmidt GmbH",
      address: "Hauptstrasse 1, 10115 Berlin",
      tax_id: "DE123456789",
      branch: { type: "branch", number: "00000" },
      nationality: null,
      passport_encrypted: null,
    });
    expect(
      (await orderDocuments(bkk.members.staff.db, bkk, company)).buyer,
    ).toMatchObject({ source: "order", name: "Schmidt GmbH" });
    // The order is Ben's now, the details were saved for Anna.
    const bens = await named(ben);
    setBuyer(bkk, bens, {
      customer_id: anna,
      name: "Schmidt GmbH",
      address: "Hauptstrasse 1, 10115 Berlin",
      tax_id: "DE123456789",
    });
    const four = await paperOf((await pay(bkk, bens, thb(1500))).payment_id);
    expect(four.customer_id).toBe(ben);
    expect(four.content.buyer).toEqual({ ...{ name: null, address: null, tax_id: null, branch: null, nationality: null, passport_encrypted: null }, name: "Ben Carter" });
  });
});

describe("numbers", () => {
  it("letters and the first number can be set before the first paper of a series and not after; two kinds can't share letters", async () => {
    const own = await shop("papers-letters");
    openSwitch(own);
    const owner = own.members.owner.db;
    expect(
      (await saveSettings(owner, own, { ...SELLER, letters: { TI: "RC" } })).data,
    ).toEqual({ ok: false, reason: "same_letters" });
    // A seller's detail in letters a paper can't print is refused, and
    // nothing of the call is kept. A key nobody knows is a bad request.
    expect(
      (await saveSettings(owner, own, { ...SELLER, address: "\u041c\u043e\u0441\u043a\u0432\u0430" })).data,
    ).toEqual({ ok: false, reason: "unprintable", field: "address" });
    expect(
      (await saveSettings(owner, own, { surprise: true } as never)).error?.code,
    ).toBe("22023");
    expect(
      sqlValue(
        `select count(*) from platform.document_settings where tenant_id = '${own.id}';`,
      ),
    ).toBe("0");
    // The table refuses it too, whoever writes.
    taken(await saveSettings(owner, own, { ...SELLER, vat_registered: true }));
    expect(
      sql(`
        update platform.document_settings
        set letters = letters || '{"TI": "RC"}'::jsonb where tenant_id = '${own.id}';
      `).failed,
    ).toContain("document_settings_letters_check");
    taken(
      await saveSettings(owner, own, {
        letters: { TI: "INV26", INV: "BILL" },
        first_numbers: { TI: 43 },
        switch_on: true,
      }),
    );
    const { order } = await rentalOrder(own);
    const first = await paperOf((await pay(own, order, thb(500))).payment_id);
    expect(first).toMatchObject({ kind: "TI", number: 43, code: "INV26-2035-00043" });
    const second = await paperOf(
      (await pay(own, order, thb(500), { received_at: T2 })).payment_id,
    );
    expect(second.code).toBe("INV26-2035-00044");
    // A new year of the same kind starts at 1.
    const next = await paperOf(
      (await pay(own, order, thb(500), { received_at: "2036-01-05T03:00:00Z" }))
        .payment_id,
    );
    expect(next.code).toBe("INV26-2036-00001");
    // The series has begun.
    for (const change of [{ letters: { TI: "TX" } }, { first_numbers: { TI: 500 } }])
      expect((await saveSettings(owner, own, change)).data).toEqual({
        ok: false,
        reason: "series_started",
        kind: "TI",
      });
    // The table refuses it too, whoever writes.
    expect(
      sql(`
        update platform.document_settings
        set letters = letters || '{"TI": "TX"}'::jsonb where tenant_id = '${own.id}';
      `).failed,
    ).toContain("series_started");
    // Another series has not.
    taken(await saveSettings(owner, own, { letters: { CN: "CR" }, first_numbers: { CN: 7 } }));
    // The same number twice in a series is refused by the table.
    expect(
      sql(`
        insert into platform.documents (
          tenant_id, order_id, payment_id, kind, year, number, code, doc_date, issued_at,
          currency, currency_exponent, total, content, template_version)
        select tenant_id, order_id, payment_id, kind, year, number, code || 'X', doc_date,
          issued_at, currency, currency_exponent, total, content, template_version
        from platform.documents where id = '${first.id}';
      `).failed,
    ).toContain("documents_number_key");
  });

  it("the year is that of the paper's date at the order's place: 31 Dec 23:58 and 1 Jan 00:03 in Bangkok and in New York", async () => {
    const bangkokOrder = await rentalOrder(bkk, thb(5000));
    const last = await paperOf(
      (
        await pay(bkk, bangkokOrder.order, thb(100), {
          received_at: "2040-12-31T16:58:00Z",
        })
      ).payment_id,
    );
    const firstOf = await paperOf(
      (
        await pay(bkk, bangkokOrder.order, thb(100), {
          received_at: "2040-12-31T17:03:00Z",
        })
      ).payment_id,
    );
    expect(last).toMatchObject({ year: 2040, doc_date: "2040-12-31" });
    expect(last.code).toMatch(/^TI-2040-/);
    expect(firstOf).toMatchObject({ year: 2041, doc_date: "2041-01-01", number: 1 });

    const york = await shop("papers-york", {
      country: "US",
      currency: "USD",
      locale: "en-US",
      timezone: "America/New_York",
    });
    await switchOn(york, { registered: false });
    const yorkOrder = await makeOrder(york);
    await addCharge(york, yorkOrder, { total: 50000 });
    const eve = await paperOf(
      (await pay(york, yorkOrder, 1000, { received_at: "2041-01-01T04:58:00Z" }))
        .payment_id,
    );
    const day = await paperOf(
      (await pay(york, yorkOrder, 1000, { received_at: "2041-01-01T05:03:00Z" }))
        .payment_id,
    );
    expect(eve).toMatchObject({ kind: "RC", year: 2040, doc_date: "2040-12-31" });
    expect(day).toMatchObject({ kind: "RC", year: 2041, doc_date: "2041-01-01" });
  });

  it("a payment undone with its transaction leaves no hole: the number goes back with it", async () => {
    const lone = await shop("papers-hole");
    await switchOn(lone);
    const { order } = await rentalOrder(lone);
    const first = await paperOf((await pay(lone, order, thb(100))).payment_id);
    const request = JSON.stringify({
      order_id: order,
      amount: thb(100),
      method: "transfer",
      source: "system",
      received_at: T1,
    });
    // The paper is made inside the transaction, which is then undone.
    const out = sqlValue(`
      begin;
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      select (platform_private.record_payment('${lone.id}', '${request}'::jsonb, false, null)
        ->> 'ok');
      set constraints all immediate;
      select count(*) from platform.documents where tenant_id = '${lone.id}';
      rollback;
    `);
    // The call was taken and the paper was there, inside the transaction.
    expect(out.split("\n").filter((l) => /^(true|false|\d+)$/.test(l))).toEqual([
      "true",
      "2",
    ]);
    const next = await paperOf((await pay(lone, order, thb(100))).payment_id);
    expect(next.number).toBe(first.number + 1);
    expect(brokenChecks(lone)).toEqual([]);
  });
});

describe("switching papers on", () => {
  it("is refused on every shop until the one place that decides is opened, and then while a detail is missing, a tax profile does not fit, or the way with VAT on deposits is not settled", async () => {
    const closed = await shop("papers-closed");
    const owner = closed.members.owner.db;
    const full = { ...SELLER, vat_registered: true, switch_on: true };
    // Closed for every shop.
    expect((await saveSettings(owner, closed, full)).data).toEqual({
      ok: false,
      reason: "papers_not_open",
    });
    expect(
      sqlValue(
        `select platform_private.papers_switch_allowed('${closed.id}'),
           (select count(*) from platform_private.papers_switch_open
            where tenant_id = '${closed.id}');`,
      ),
    ).toBe("f|0");
    // The refusal kept nothing of the call.
    expect(
      sqlValue(
        `select count(*) from platform.document_settings where tenant_id = '${closed.id}';`,
      ),
    ).toBe("0");
    openSwitch(closed);
    // Only the owner.
    for (const role of ["manager", "staff", "mechanic", "driver"] as const)
      expect((await saveSettings(closed.members[role].db, closed, full)).data).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    // A required detail is missing.
    expect(
      (await saveSettings(owner, closed, { ...full, tax_id: "" })).data,
    ).toEqual({ ok: false, reason: "detail_missing", details: ["tax_id"] });
    expect(
      (await saveSettings(owner, closed, { vat_registered: false, switch_on: true }))
        .data,
    ).toEqual({
      ok: false,
      reason: "detail_missing",
      details: ["legal_name", "address"],
    });
    // Not registered, with a 7% tax profile that is not the default one.
    sqlValue(`
      insert into platform.tax_profiles (tenant_id, name, rate_bp)
      values ('${closed.id}', 'Papers test 7%', 700);
    `);
    expect(
      (await saveSettings(owner, closed, { ...full, vat_registered: false })).data,
    ).toEqual({ ok: false, reason: "tax_profile_unfit" });
    // Registered, VAT on deposits when received: waits for part 2.5.
    sqlValue(
      `update platform.tenants set deposit_vat_mode = 'on_receipt' where id = '${closed.id}';`,
    );
    expect((await saveSettings(owner, closed, full)).data).toEqual({
      ok: false,
      reason: "deposit_vat_unsettled",
    });
    sqlValue(
      `update platform.tenants set deposit_vat_mode = 'none' where id = '${closed.id}';`,
    );
    expect(
      sqlValue(
        `select count(*) from platform.document_settings where tenant_id = '${closed.id}';`,
      ),
    ).toBe("0");
    const on = await saveSettings(owner, closed, full);
    expect(on.data).toMatchObject({ ok: true, on: true });
  });

  it("once on, papers can't be switched off, by the function or in the table, and the moment stays", async () => {
    const owner = bkk.members.owner.db;
    const since = sqlValue(
      `select on_since from platform.document_settings where tenant_id = '${bkk.id}';`,
    );
    expect(since).not.toBe("");
    expect((await saveSettings(owner, bkk, { switch_on: false })).data).toEqual({
      ok: false,
      reason: "papers_on",
    });
    taken(await saveSettings(owner, bkk, { footer: "Thank you", switch_on: true }));
    for (const statement of [
      `update platform.document_settings set on_since = null where tenant_id = '${bkk.id}'`,
      `update platform.document_settings set on_since = now() where tenant_id = '${bkk.id}'`,
      `delete from platform.document_settings where tenant_id = '${bkk.id}'`,
    ])
      expect(sql(statement).failed).toContain("papers_on");
    expect(
      sqlValue(
        `select on_since from platform.document_settings where tenant_id = '${bkk.id}';`,
      ),
    ).toBe(since);
    // A detail a paper needs can't be emptied either.
    expect((await saveSettings(owner, bkk, { legal_name: " " })).data).toEqual({
      ok: false,
      reason: "detail_missing",
      details: ["legal_name"],
    });
    taken(await saveSettings(owner, bkk, { footer: null }));
  });

  it("while a shop has not switched papers on nothing changes: no paper, no counter, no settings row, and a payment waits for no lock of the papers", async () => {
    const marker = "pg_sleep(4.0303)";
    const holder = sqlBackground(`
      begin;
      lock table platform.documents in access exclusive mode;
      lock table platform.document_counters in access exclusive mode;
      lock table platform.order_buyers in access exclusive mode;
      select ${marker};
      commit;
    `);
    await holding(marker, holder);
    const { order } = await rentalOrder(off);
    const started = Date.now();
    const paid = taken(
      await asStaff(off.members.staff.db, "record_payment", off, {
        order_id: order,
        amount: thb(1500),
        method: "cash",
      }),
    );
    const held = taken(
      await asStaff(off.members.staff.db, "record_deposit", off, {
        order_id: order,
        kind: "deposit_in",
        amount: thb(1000),
        method: "cash",
      }),
    );
    expect(Date.now() - started).toBeLessThan(1_800);
    await holder;
    expect(await papersOf(paid.payment_id)).toEqual([]);
    expect(await papersOf(held.payment_id)).toEqual([]);
    expect(
      sqlValue(`
        select (select count(*) from platform.documents where tenant_id = '${off.id}'),
          (select count(*) from platform.document_counters where tenant_id = '${off.id}'),
          (select count(*) from platform.document_settings where tenant_id = '${off.id}'),
          (select count(*) from platform.audit_events
           where tenant_id = '${off.id}' and entity in ('documents', 'order_buyers'));
      `),
    ).toBe("0|0|0|0");
    const read = await orderDocuments(off.members.staff.db, off, order);
    expect(read).toMatchObject({ ok: true, on: false, documents: [] });
    expect(read.payments!.every((p) => p.paper === "before_switch")).toBe(true);
    expect(await papersList(off.members.owner.db, off)).toMatchObject({
      ok: true,
      on: false,
      documents: [],
      missing: [],
    });
    expect(
      (await makeMissing(off.members.owner.db, off, paid.payment_id)).data,
    ).toEqual({ ok: false, reason: "not_missing" });
  }, 60_000);
});

describe("who may do what", () => {
  let order: string;
  let paper: Paper;
  let missing: string;
  let other: TestTenant;

  beforeAll(async () => {
    other = await shop("papers-other");
    await switchOn(other);
    order = (await rentalOrder()).order;
    paper = await paperOf((await pay(bkk, order, thb(700))).payment_id);
    const second = await rentalOrder();
    setBuyer(bkk, second.order, { name: "Ελένη" });
    missing = (await pay(bkk, second.order, thb(1500))).payment_id;
    setBuyer(bkk, second.order, { name: "Eleni" });
  }, 120_000);

  const view = async (db: Db, tenant: TestTenant, id: string) => {
    const { data, error } = await db.rpc(
      "document_view" as never,
      { p_tenant_id: tenant.id, p_document_id: id } as never,
    );
    if (error) throw new Error(error.message);
    return data as unknown as { ok: boolean; reason?: string; document?: Paper };
  };

  it("owner, manager and staff read an order's papers and a paper; mechanics and drivers read nothing, by the functions or the tables", async () => {
    for (const role of ["owner", "manager", "staff"] as const) {
      const db = bkk.members[role].db;
      const read = await orderDocuments(db, bkk, order);
      expect(read.documents, role).toEqual([
        expect.objectContaining({
          document_id: paper.id,
          code: paper.code,
          kind: "TI",
          total: 70000,
          status: "issued",
        }),
      ]);
      const one = await view(db, bkk, paper.id);
      expect(one.document, role).toMatchObject({
        id: paper.id,
        code: paper.code,
        total: 70000,
        content: paper.content,
      });
      const rows = await db.from("documents" as never).select("id").eq("id", paper.id);
      expect(rows.data, role).toEqual([{ id: paper.id }]);
    }
    for (const role of ["mechanic", "driver"] as const) {
      const db = bkk.members[role].db;
      expect(await orderDocuments(db, bkk, order), role).toEqual({
        ok: false,
        reason: "not_allowed",
      });
      expect(await view(db, bkk, paper.id), role).toEqual({
        ok: false,
        reason: "not_allowed",
      });
      expect(await papersList(db, bkk), role).toEqual({ ok: false, reason: "not_allowed" });
      for (const table of ["documents", "order_buyers", "document_settings", "document_counters"]) {
        const rows = await db.from(table as never).select("*");
        expect(rows.data ?? [], `${role} ${table}`).toEqual([]);
      }
    }
  });

  it("the Papers page is the owner's and the manager's; the seller's details are the owner's", async () => {
    for (const role of ["owner", "manager"] as const) {
      const list = await papersList(bkk.members[role].db, bkk, { limit: 5 });
      expect(list.ok, role).toBe(true);
      expect(list.documents!.length, role).toBe(5);
      expect(list.next, role).not.toBeNull();
      const more = await papersList(bkk.members[role].db, bkk, {
        limit: 5,
        before: list.next,
      });
      expect(
        more.documents!.filter((d) =>
          list.documents!.some((l) => l.document_id === d.document_id),
        ),
      ).toEqual([]);
    }
    expect(await papersList(bkk.members.staff.db, bkk)).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    const settings = async (role: "owner" | "manager" | "staff") =>
      (await bkk.members[role].db.from("document_settings" as never).select("*")).data ?? [];
    expect((await settings("owner")).length).toBe(1);
    expect(await settings("manager")).toEqual([]);
    expect(await settings("staff")).toEqual([]);
    // Only kinds and tax kinds can be asked for.
    const notes = await papersList(bkk.members.owner.db, bkk, { kind: "CN" });
    expect(notes.documents!.every((d) => d.kind === "CN")).toBe(true);
    const bad = await bkk.members.owner.db.rpc(
      "papers_list" as never,
      { p_tenant_id: bkk.id, p_filters: { kind: "XX" } } as never,
    );
    expect(bad.error?.code).toBe("22023");
    const unknown = await bkk.members.owner.db.rpc(
      "papers_list" as never,
      { p_tenant_id: bkk.id, p_filters: { surprise: 1 } } as never,
    );
    expect(unknown.error?.code).toBe("22023");
  });

  it("another shop reads nothing and makes nothing: not found, whoever asks", async () => {
    const stranger = other.members.owner.db;
    expect(await orderDocuments(stranger, bkk, order)).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(await orderDocuments(stranger, other, order)).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await view(stranger, other, paper.id)).toEqual({ ok: false, reason: "not_found" });
    expect(await view(stranger, bkk, paper.id)).toEqual({ ok: false, reason: "not_allowed" });
    expect((await makeMissing(stranger, other, missing)).data).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect((await makeMissing(stranger, bkk, missing)).data).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    for (const table of ["documents", "order_buyers", "document_settings"]) {
      const rows = await stranger
        .from(table as never)
        .select("*")
        .eq("tenant_id", bkk.id);
      expect(rows.data ?? [], table).toEqual([]);
    }
    expect((await papersList(stranger, other)).documents).toEqual([]);
  });

  it("staff can make a missing paper on the order, a mechanic and a driver can't", async () => {
    for (const role of ["mechanic", "driver"] as const)
      expect((await makeMissing(bkk.members[role].db, bkk, missing)).data).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    expect(await papersOf(missing)).toEqual([]);
    const made = taken(await makeMissing(bkk.members.staff.db, bkk, missing));
    const now = await paperOf(missing);
    expect(made).toMatchObject({
      ok: true,
      documents: [{ document_id: now.id, code: now.code, payment_id: missing }],
    });
    expect(now.created_by).toBe(bkk.members.staff.id);
  });

  it("if a payment and its refund both miss a paper, the button makes the payment's first, whichever is pressed", async () => {
    const { order: both } = await rentalOrder();
    setBuyer(bkk, both, { name: "Дмитрий" });
    const paid = await pay(bkk, both, thb(1500));
    await addCharge(bkk, both, {
      kind: "difference",
      total: -thb(400),
      groups: [[VAT_7, -thb(400)]],
    });
    const back = await refund(bkk, both, thb(400));
    expect(await papers(both)).toEqual([]);
    const read = await orderDocuments(bkk.members.staff.db, bkk, both);
    expect(read.payments).toEqual([
      expect.objectContaining({ payment_id: paid.payment_id, paper: "missing", kind: "TI" }),
      expect.objectContaining({ payment_id: back.payment_id, paper: "missing", kind: "CN" }),
    ]);
    setBuyer(bkk, both, { name: "Dmitri" });
    const made = taken(await makeMissing(bkk.members.manager.db, bkk, back.payment_id));
    expect((made.documents as { payment_id: string }[]).map((d) => d.payment_id)).toEqual([
      paid.payment_id,
      back.payment_id,
    ]);
    const [invoice, note] = await papers(both);
    expect([invoice.kind, note.kind]).toEqual(["TI", "CN"]);
    expect(
      (await orderDocuments(bkk.members.staff.db, bkk, both)).documents!.map((d) => d.kind),
    ).toEqual(["TI", "CN"]);
    expect(note.corrects_document_id).toBe(invoice.id);
    expect(note.content.corrects).toMatchObject({ number: invoice.code });
  });

  it("nobody writes the tables directly, the server included; a paper passes its guard only to be canceled once or marked printed once, and is never deleted", async () => {
    for (const db of [bkk.members.owner.db, service]) {
      for (const table of ["documents", "order_buyers", "document_settings", "document_counters"]) {
        const changed = await db
          .from(table as never)
          .update({ tenant_id: bkk.id } as never)
          .eq("tenant_id", bkk.id)
          .select("tenant_id");
        expect(changed.error?.code, table).toBe("42501");
        const gone = await db.from(table as never).delete().eq("tenant_id", bkk.id);
        expect(gone.error?.code, table).toBe("42501");
      }
      const added = await db.from("order_buyers" as never).insert({
        tenant_id: bkk.id,
        order_id: order,
        name: "X",
      } as never);
      expect(added.error?.code).toBe("42501");
    }
    const id = `'${paper.id}'`;
    for (const statement of [
      `update platform.documents set total = total + 1 where id = ${id}`,
      `update platform.documents set content = content || '{"total": 1}'::jsonb where id = ${id}`,
      `update platform.documents set number = number + 1000 where id = ${id}`,
      `delete from platform.documents where id = ${id}`,
      `truncate platform.documents`,
    ])
      expect(sql(statement).failed, statement).toContain("append_only");
    const me = bkk.members.owner.id;
    // Printed, once.
    sqlValue(
      `update platform.documents set first_printed_at = now(), first_printed_by = '${me}' where id = ${id};`,
    );
    expect(
      sql(`update platform.documents set first_printed_at = now() where id = ${id}`).failed,
    ).toContain("append_only");
    // Canceled, once.
    sqlValue(`
      update platform.documents
      set status = 'canceled', canceled_at = now(), canceled_by = '${me}',
        cancel_reason = 'A test'
      where id = ${id};
    `);
    expect(
      sql(`update platform.documents set status = 'issued', canceled_at = null,
           canceled_by = null, cancel_reason = null where id = ${id}`).failed,
    ).toContain("append_only");
    // Canceled once: the moment and the name stay.
    expect(
      sql(`update platform.documents set canceled_at = now() + interval '1 day'
           where id = ${id}`).failed,
    ).toContain("append_only");
    // The typed reason can be erased, nothing else with it.
    sqlValue(`update platform.documents set cancel_reason = null where id = ${id};`);
    expect((await papersOf(paper.payment_id!))[0]).toMatchObject({
      status: "canceled",
      total: 70000,
      number: paper.number,
    });
  });
});

describe("the history", () => {
  it("the audit log of order_buyers and documents stores ids only: no name, no address and no tax ID, whatever is written", async () => {
    const lone = await shop("papers-audit");
    await switchOn(lone);
    const customer = await createCustomer(lone.id, "Somchai Jaidee");
    const { order } = await rentalOrder(lone);
    sqlValue(
      `update platform.orders set customer_id = '${customer}' where id = '${order}';`,
    );
    const secrets = {
      name: "Chiang Mai Holdings Ltd.",
      address: "88 Nimmanhaemin Soi 5, Chiang Mai 50200",
      tax_id: "0505559000777",
      branch: "00003",
    };
    setBuyer(lone, order, { customer_id: customer, ...secrets });
    setBuyer(lone, order, { address: "12 Tha Phae Road, Chiang Mai 50100" });
    const paid = await pay(lone, order, thb(1500));
    const paper = await paperOf(paid.payment_id);
    expect(paper.content.buyer).toMatchObject({ tax_id: secrets.tax_id });
    sqlValue(`
      update platform.documents
      set status = 'canceled', canceled_at = now(),
        canceled_by = '${lone.members.owner.id}', cancel_reason = 'Wrong company: Lanna Tours'
      where id = '${paper.id}';
      delete from platform.order_buyers where order_id = '${order}';
    `);
    const logged = sqlValue(`
      select entity || ' ' || action || ' ' || entity_id from platform.audit_events
      where tenant_id = '${lone.id}' and entity in ('documents', 'order_buyers')
      order by id;
    `).split("\n");
    expect(logged).toEqual([
      `order_buyers insert ${order}`,
      `order_buyers update ${order}`,
      `documents insert ${paper.id}`,
      `documents update ${paper.id}`,
      `order_buyers delete ${order}`,
    ]);
    for (const text of [
      ...Object.values(secrets),
      "Tha Phae",
      "Somchai",
      "Lanna Tours",
      SELLER.address,
    ])
      expect(
        sqlValue(`
          select count(*) from platform.audit_events
          where tenant_id = '${lone.id}' and entity in ('documents', 'order_buyers')
            and (coalesce(before::text, '') || coalesce(after::text, ''))
              like '%${text}%';
        `),
        text,
      ).toBe("0");
    // What it does hold: the ids, and that there is a reason.
    const canceled = JSON.parse(
      sqlValue(`
        select after from platform.audit_events
        where tenant_id = '${lone.id}' and entity = 'documents' and action = 'update';
      `),
    );
    expect(canceled).toEqual({ status: "canceled", has_reason: true });
    const first = JSON.parse(
      sqlValue(`
        select after from platform.audit_events
        where tenant_id = '${lone.id}' and entity = 'order_buyers' and action = 'insert';
      `),
    );
    expect(first).toEqual({ order_id: order, customer_id: customer, withholds_tax: false });
  });
});

describe("both checks hold over a long mixed run", () => {
  it("random orders with part payments, credits, refunds, deposits held, kept and given back, write-offs and cancels: after every order the papers add up to the money, every paper's total and VAT are its payment's, and no series has a gap", async () => {
    const run = await shop("papers-run");
    await switchOn(run);
    let seed = 20270103;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      // The high bits: an LCG's low bits repeat in a short cycle.
      return Math.floor((seed / 2147483648) * n);
    };
    const stats = { orders: 0, steps: 0, taken: 0, refused: {} as Record<string, number> };
    const at = (step: number) =>
      new Date(Date.UTC(2035, 4, 1, 3) + step * 3_600_000).toISOString();
    let clock = 0;
    for (let n = 0; n < 30; n++) {
      const order = await makeOrder(run);
      const charges: string[] = [];
      const deposits: string[] = [];
      stats.orders++;
      for (let step = 0; step < 12; step++) {
        stats.steps++;
        clock++;
        const amount = (1 + random(30)) * 5000;
        const pick = random(10);
        let called: { data: { ok: boolean } | null; error: unknown } | null = null;
        if (pick <= 1 || step === 0) {
          // A charge: all at 7%, part at 7%, or without VAT.
          const taxed = [amount, amount, Math.floor(amount / 2), 0][random(4)];
          charges.push(
            await addCharge(run, order, {
              kind: ["booking", "extension", "addition"][random(3)],
              total: amount,
              groups: taxed ? [[VAT_7, taxed]] : [],
            }),
          );
        } else if (pick <= 4) {
          called = await ledger(service, "record_payment", run, {
            order_id: order,
            amount,
            method: ["cash", "transfer"][random(2)],
            source: "system",
            received_at: at(clock),
          });
        } else if (pick === 5) {
          // A credit: small, so that it is often given back.
          const credit = (1 + random(4)) * 5000;
          await addCharge(run, order, {
            kind: ["difference", "early_return"][random(2)],
            total: -credit,
            groups: random(3) === 0 ? [] : [[VAT_7, -credit]],
          }).catch(() => undefined);
        } else if (pick === 6) {
          called = await ledger(service, "record_refund", run, {
            order_id: order,
            amount: (1 + random(4)) * 5000,
            method: "cash",
            source: "system",
            received_at: at(clock),
          });
        } else if (pick === 7) {
          called = await ledger(service, "record_deposit", run, {
            order_id: order,
            kind: "deposit_in",
            amount,
            method: "cash",
            source: "system",
            received_at: at(clock),
          });
          const id = (called.data as { payment_id?: string } | null)?.payment_id;
          if (called.data?.ok && id) deposits.push(id);
        } else if (pick === 8 && deposits.length) {
          const kept = random(2) === 0;
          called = await ledger(service, "record_deposit", run, {
            order_id: order,
            kind: kept ? "deposit_capture" : "deposit_out",
            amount,
            ...(kept ? {} : { method: "cash" }),
            deposit_source_id: deposits[random(deposits.length)],
            source: "system",
            received_at: at(clock),
          });
        } else if (pick === 9 && random(3) === 0) {
          // Canceled: every charge goes.
          sql(`
            begin;
            select set_config('platform.voiding_order', '${order}', true);
            select platform_private.void_order_charges('${run.id}', '${order}');
            commit;
          `);
        } else {
          const written = await service.rpc("write_off_credit", {
            p_tenant_id: run.id,
            p_order_id: order,
          });
          called = { data: written.data as { ok: boolean } | null, error: written.error };
        }
        if (called) {
          expect(called.error, `order ${n} step ${step}`).toBeNull();
          if (called.data?.ok) stats.taken++;
          else {
            const why = `${pick}:${(called.data as { reason?: string } | null)?.reason}`;
            stats.refused[why] = (stats.refused[why] ?? 0) + 1;
          }
        }
      }
      expect(brokenChecks(run), `after order ${n}`).toEqual([]);
    }
    expect(brokenInvariants(run)).toEqual([]);
    expect((await papersList(run.members.owner.db, run)).missing).toEqual([]);
    const all = await shopPapers(run);
    const byKind = all.reduce<Record<string, number>>((count, p) => {
      count[p.kind] = (count[p.kind] ?? 0) + 1;
      return count;
    }, {});
    process.stderr.write(
      `papers run: ${JSON.stringify(stats)}, papers ${JSON.stringify(byKind)}\n`,
    );
    // The run is worth nothing if it made no paper of some kind.
    for (const kind of ["TI", "RC", "CN", "DP", "DR"])
      expect(byKind[kind] ?? 0, kind).toBeGreaterThan(0);
    // Every paper names a payment once, and a credit note names an invoice of its order.
    expect(new Set(all.map((p) => p.payment_id)).size).toBe(all.length);
    for (const note of all.filter((p) => p.kind === "CN" || p.kind === "RF")) {
      const corrected = all.find((p) => p.id === note.corrects_document_id);
      expect(corrected?.order_id, note.code).toBe(note.order_id);
      // A refund with no VAT in it on a tax invoice is a refund receipt that
      // names the invoice (paper_due()).
      const taxed = note.content.rate_groups.some((g) => (g.rate_bp ?? 0) > 0);
      if (note.kind === "CN") expect(corrected?.kind, note.code).toBe("TI");
      else expect(taxed, note.code).toBe(false);
      expect(["TI", "RC"], note.code).toContain(corrected?.kind);
    }
    expect(nextNumber(run, "TI", 2035)).toBe((byKind.TI ?? 0) + 1);
  }, 600_000);
});
