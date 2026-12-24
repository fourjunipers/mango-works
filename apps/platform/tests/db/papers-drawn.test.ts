/**
 * Papers: the test that joins both halves (documents-and-emails.md §15;
 * migration 20270101003220; apps/platform/lib/papers).
 *
 * Every paper the trigger writes is read from the table as the app will read
 * it (platform.document_view(), its `paper`), passes parsePaper(), and
 * drawPaper() makes a PDF of it: for every kind the trigger makes and every
 * case of the plan's section 3 that is built, in baht and in yen. Run on
 * Supabase and on the new stack.
 *
 * And the database's own checks of a paper's texts and figures are held to
 * the drawing's, so that a paper the database makes is one that can be drawn:
 *   platform_private.paper_text_problem()  textProblem() and unprintable()
 *   platform_private.currency_exponent()   currencyDecimals(), currencyExponent()
 *   the footer: only one that shopTextProblems() has measured is frozen
 */
import { currencyExponent } from "@mango/core/currency";
import { afterAll, describe, expect, it } from "vitest";
import { parsePaper } from "../../lib/papers/check";
import { limits, type Paper as DrawnPaper } from "../../lib/papers/content";
import { currencyDecimals } from "../../lib/papers/decimals";
import { drawPaper } from "../../lib/papers/draw";
import { unprintable } from "../../lib/papers/fonts";
import { textProblem } from "../../lib/papers/thai";
import {
  createCustomer,
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { addCharge, ledger, makeOrder, serverPays, taken } from "./ledger";
import {
  brokenChecks,
  makeMissing,
  markFooter,
  openSwitch,
  orderDocuments,
  papers,
  papersList,
  saveFooter,
  saveSettings,
  SELLER,
  shopPapers,
} from "./papers";

const service = serviceClient();
const tenants: TestTenant[] = [];
const T1 = "2035-03-05T03:00:00Z";
const T2 = "2035-03-06T03:00:00Z";
const T3 = "2035-03-07T03:00:00Z";

type Money = {
  /** A whole amount of the currency: 1500 is 1,500.00 baht or 1,500 yen. */
  of: (whole: number) => number;
  rate: number;
};

async function shop(
  label: string,
  place: Parameters<typeof createTenant>[1],
  settings: Record<string, unknown> = {},
) {
  const tenant = await createTenant(label, place);
  tenants.push(tenant);
  openSwitch(tenant);
  const called = await saveSettings(tenant.members.owner.db, tenant, {
    ...SELLER,
    vat_registered: true,
    switch_on: true,
    ...settings,
  });
  if (!called.data?.ok) throw new Error(JSON.stringify(called.data ?? called.error));
  // A footer goes the way Settings, Documents will send it: measured first.
  if (typeof settings.footer === "string") {
    const footer = await saveFooter(tenant, settings.footer);
    if (footer.problems.length > 0) throw new Error(footer.problems.join());
  }
  return tenant;
}

/** The paper as the app reads it: document_view()'s `paper`, as staff. */
async function readPaper(tenant: TestTenant, documentId: string): Promise<unknown> {
  const { data, error } = await tenant.members.staff.db.rpc(
    "document_view" as never,
    { p_tenant_id: tenant.id, p_document_id: documentId } as never,
  );
  if (error) throw new Error(error.message);
  const answer = data as unknown as { ok: boolean; paper?: unknown };
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return answer.paper;
}

/** Both halves: parsePaper() takes it, and drawPaper() makes a PDF of it. */
async function drawn(tenant: TestTenant, documentId: string): Promise<DrawnPaper> {
  const read = await readPaper(tenant, documentId);
  const paper = parsePaper(read);
  const pdf = await drawPaper(read, { test: true, copy: false });
  expect(Buffer.from(pdf.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  expect(pdf.length).toBeGreaterThan(2_000);
  return paper;
}

/** Every paper of the shop, drawn; the kinds that were. */
async function drawnAll(tenant: TestTenant): Promise<Record<string, number>> {
  const kinds: Record<string, number> = {};
  for (const row of await shopPapers(tenant)) {
    const paper = await drawn(tenant, row.id);
    expect(paper.number).toBe(row.code);
    expect(paper.total).toBe(row.total);
    kinds[paper.kind] = (kinds[paper.kind] ?? 0) + 1;
  }
  return kinds;
}

/** An order of a customer's. */
async function orderOf(tenant: TestTenant, customerId: string) {
  const order = await makeOrder(tenant);
  sqlValue(
    `update platform.orders set customer_id = '${customerId}' where id = '${order}';`,
  );
  return order;
}

const pay = (tenant: TestTenant, order: string, amount: number, more = {}) =>
  serverPays(tenant, order, amount, { received_at: T1, ...more });
const refund = async (tenant: TestTenant, order: string, amount: number, more = {}) =>
  taken(
    await ledger(service, "record_refund", tenant, {
      order_id: order,
      amount,
      method: "cash",
      source: "system",
      received_at: T2,
      ...more,
    }),
  );
const deposit = async (tenant: TestTenant, order: string, kind: string, amount: number, more = {}) =>
  taken(
    await ledger(service, "record_deposit", tenant, {
      order_id: order,
      kind,
      amount,
      source: "system",
      received_at: T2,
      ...(kind === "deposit_capture" ? {} : { method: "cash" }),
      ...more,
    }),
  );

/**
 * The cases of the plan's section 3 that part 1.2 builds, in one shop: A to
 * K, a second credit note, money paid in advance and money returned on no
 * charge, a buyer with a company's details, and a paper made later.
 */
async function everyCase(tenant: TestTenant, { of, rate }: Money) {
  const charge = (order: string, whole: number, more = {}) =>
    addCharge(tenant, order, { total: of(whole), groups: [[rate, of(whole)]], ...more });
  // A: paid in full. G: a credit of a third, given back: a credit note.
  const a = await makeOrder(tenant);
  await charge(a, 1500);
  await pay(tenant, a, of(1500));
  await addCharge(tenant, a, { kind: "difference", total: -of(500), groups: [[rate, -of(500)]] });
  await refund(tenant, a, of(300));
  // A second note on the same invoice.
  await refund(tenant, a, of(200), { received_at: T3 });
  // E: two part payments. F: more than the charge, the rest paid in advance.
  const e = await makeOrder(tenant);
  await charge(e, 1500);
  await pay(tenant, e, of(500));
  await pay(tenant, e, of(1200), { method: "transfer" });
  // K: one payment over a taxed charge and one with no VAT.
  const k = await makeOrder(tenant);
  await charge(k, 1500);
  await addCharge(tenant, k, { kind: "addition", total: of(500) });
  await pay(tenant, k, of(2000), { method: "card" });
  // A receipt (no VAT in it) and its refund receipt.
  const r = await makeOrder(tenant);
  await addCharge(tenant, r, { kind: "addition", total: of(500) });
  await pay(tenant, r, of(500), { method: "promptpay" });
  await addCharge(tenant, r, { kind: "difference", total: -of(200) });
  await refund(tenant, r, of(200));
  // C and D: a deposit taken, part kept for the rental, the rest given back
  // in two parts.
  const d = await makeOrder(tenant);
  await charge(d, 1200);
  const held = await deposit(tenant, d, "deposit_in", of(3000), { received_at: T1 });
  await deposit(tenant, d, "deposit_capture", of(1200), { deposit_source_id: held.payment_id });
  await deposit(tenant, d, "deposit_out", of(1000), { deposit_source_id: held.payment_id });
  await deposit(tenant, d, "deposit_out", of(800), {
    deposit_source_id: held.payment_id,
    received_at: T3,
  });
  // J: paid, then canceled, the money given back on no charge.
  const j = await makeOrder(tenant);
  await charge(j, 1000);
  await pay(tenant, j, of(1000));
  sqlValue(
    `begin;
     select set_config('platform.voiding_order', '${j}', true);
     select platform_private.void_order_charges('${tenant.id}', '${j}');
     commit;`,
  );
  await refund(tenant, j, of(1000));
  // A company as the buyer, with its address, tax ID and branch.
  const customer = { id: await createCustomer(tenant.id, "สมชาย ใจดี") };
  const c = await orderOf(tenant, customer.id);
  sqlValue(`
    insert into platform.order_buyers (
      tenant_id, order_id, customer_id, name, address, tax_id, branch)
    values ('${tenant.id}', '${c}', '${customer.id}', 'บริษัท ผู้เช่าตัวอย่าง จำกัด',
      E'11/1 ซอยสมมติ 5\\nเชียงใหม่ 50999', '0000000000001', '00002');`);
  await charge(c, 800);
  await pay(tenant, c, of(800));
  // The customer's own name, with no company details.
  const n = await orderOf(tenant, customer.id);
  await charge(n, 300);
  await pay(tenant, n, of(300));
  return { a, e, k, r, d, j, c, n };
}

const EVERY_KIND = [
  "credit_note",
  "deposit_return_slip",
  "deposit_slip",
  "receipt",
  "refund_receipt",
  "tax_invoice",
];

afterAll(async () => {
  for (const tenant of tenants) await deleteTenant(tenant);
});

describe("every paper the trigger writes can be read and drawn", () => {
  it("in baht: every kind, and every case of section 3 that is built", async () => {
    const bkk = await shop("drawn-bkk", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }, { footer: "ขอบคุณที่ใช้บริการ\nThank you" });
    const orders = await everyCase(bkk, { of: (whole) => whole * 100, rate: 700 });
    expect(brokenChecks(bkk)).toEqual([]);
    const kinds = await drawnAll(bkk);
    expect(Object.keys(kinds).sort()).toEqual(EVERY_KIND);
    expect(kinds).toMatchObject({ credit_note: 3, deposit_return_slip: 2 });

    // What the figures say, to the satang, as the drawing reads them.
    const [invoice, note, second] = await Promise.all(
      (await papers(orders.a)).map((p) => drawn(bkk, p.id)),
    );
    expect(invoice).toMatchObject({
      kind: "tax_invoice",
      number: expect.stringMatching(/^TI-2035-\d{5}$/),
      date: "2035-03-05",
      currency: "THB",
      currency_exponent: 2,
      total: 150000,
      status: "issued",
      replaces: null,
    });
    expect(invoice.content).toMatchObject({
      language: "th",
      rate_groups: [{ rate_bp: 700, gross: 150000, net: 140187, vat: 9813 }],
      payment: { method: "transfer", at: "2035-03-05T10:00" },
      buyer: { name: null },
      corrects: null,
      deposit_return: null,
    });
    expect(note.content.corrects).toEqual({
      number: invoice.number,
      date: "2035-03-05",
      figures: { original: 140187, difference: 28037, right: 112150 },
      earlier: [],
      invoice_left: [{ rate_bp: 700, net: 140187, vat: 9813 }],
    });
    expect(second.content.corrects).toEqual({
      number: invoice.number,
      date: "2035-03-05",
      figures: { original: 112150, difference: 18692, right: 93458 },
      earlier: [note.number],
      invoice_left: [{ rate_bp: 700, net: 112150, vat: 7850 }],
    });
    expect(note.content.reason).toBe("price_changed");

    // Where the deposit went: 3,000 taken, 1,200 kept, 1,000 then 800 back.
    const slips = await Promise.all((await papers(orders.d)).map((p) => drawn(bkk, p.id)));
    const byKind = (kind: string) => slips.filter((p) => p.kind === kind);
    const [taken1] = byKind("deposit_slip");
    expect(taken1.content).toMatchObject({
      deposit_held_after: 300000,
      deposit_return: null,
      lines: [expect.objectContaining({ kind: "deposit", amount: 300000, rates: [null] })],
      rate_groups: [],
    });
    const [paidFrom] = byKind("tax_invoice");
    expect(paidFrom.content.payment).toMatchObject({ method: "deposit" });
    const [first, last] = byKind("deposit_return_slip");
    expect(first.content).toMatchObject({
      deposit_slip_numbers: [{ number: taken1.number, amount: 300000 }],
      deposit_held_after: 80000,
      deposit_return: {
        taken: 300000,
        kept: [{ charge: "rental", title: null, amount: 120000 }],
        returned_earlier: 0,
      },
    });
    expect(last.content).toMatchObject({
      deposit_held_after: 0,
      deposit_return: {
        taken: 300000,
        kept: [{ charge: "rental", title: null, amount: 120000 }],
        returned_earlier: 100000,
      },
    });

    // Paid in advance, and money returned on no charge.
    const kindsOf = async (order: string) =>
      (await Promise.all((await papers(order)).map((p) => drawn(bkk, p.id)))).map((p) =>
        p.content.lines.map((l) => [l.kind, l.amount]),
      );
    expect(await kindsOf(orders.e)).toEqual([
      [["charge", 50000]],
      [
        ["charge", 100000],
        ["advance", 20000],
      ],
    ]);
    expect((await kindsOf(orders.j))[1]).toEqual([["returned", 100000]]);

    // A company as the buyer; the customer's own name without one.
    const [company] = await Promise.all((await papers(orders.c)).map((p) => drawn(bkk, p.id)));
    expect(company.content.buyer).toEqual({
      name: "บริษัท ผู้เช่าตัวอย่าง จำกัด",
      address: "11/1 ซอยสมมติ 5\nเชียงใหม่ 50999",
      tax_id: "0000000000001",
      branch: { type: "branch", number: "00002" },
      nationality: null,
      passport_encrypted: null,
    });
    expect(company.content.seller).toMatchObject({
      legal_name: SELLER.legal_name,
      tax_id: SELLER.tax_id,
      branch: { type: "head_office" },
      footer: "ขอบคุณที่ใช้บริการ\nThank you",
    });
    const [named] = await Promise.all((await papers(orders.n)).map((p) => drawn(bkk, p.id)));
    expect(named.content.buyer.name).toBe("สมชาย ใจดี");
  }, 240_000);

  it("in yen: the same cases, whole yen and 10%", async () => {
    const tokyo = await shop("drawn-tokyo", {
      country: "JP",
      currency: "JPY",
      locale: "ja-JP",
      timezone: "Asia/Tokyo",
    });
    const orders = await everyCase(tokyo, { of: (whole) => whole, rate: 1000 });
    expect(brokenChecks(tokyo)).toEqual([]);
    const kinds = await drawnAll(tokyo);
    expect(Object.keys(kinds).sort()).toEqual(EVERY_KIND);
    const [invoice] = await Promise.all(
      (await papers(orders.a)).slice(0, 1).map((p) => drawn(tokyo, p.id)),
    );
    expect(invoice).toMatchObject({ currency: "JPY", currency_exponent: 0, total: 1500 });
    expect(invoice.content).toMatchObject({
      language: "en",
      rate_groups: [{ rate_bp: 1000, gross: 1500, net: 1364, vat: 136 }],
      payment: { at: "2035-03-05T12:00" },
    });
  }, 240_000);

  it("a shop that is not registered: receipts, refund receipts and slips; and a paper made later, and one canceled", async () => {
    const plain = await shop(
      "drawn-plain",
      { country: "TH", currency: "THB", locale: "en-TH", timezone: "Asia/Bangkok" },
      { vat_registered: false, tax_id: null, branch: null },
    );
    const order = await makeOrder(plain);
    await addCharge(plain, order, { total: 90000 });
    // The first paper fails (a name the font can't print), and is made later.
    sqlValue(`
      insert into platform.order_buyers (tenant_id, order_id, name)
      values ('${plain.id}', '${order}', 'Иван');`);
    const paid = await pay(plain, order, 90000);
    expect(await papers(order)).toEqual([]);
    sqlValue(
      `update platform.order_buyers set name = 'Ivan' where order_id = '${order}';`,
    );
    taken(await makeMissing(plain.members.staff.db, plain, paid.payment_id));
    await addCharge(plain, order, { kind: "difference", total: -30000 });
    await refund(plain, order, 30000);
    const held = await deposit(plain, order, "deposit_in", 200000);
    await deposit(plain, order, "deposit_out", 200000, {
      deposit_source_id: held.payment_id,
      received_at: T3,
    });
    const rows = await papers(order);
    // Canceled as Undo payment and "Make again" will: it still draws.
    sqlValue(`
      update platform.documents
      set status = 'canceled', canceled_at = now(), cancel_reason = 'A test'
      where id = '${rows[0].id}';`);
    const all = await Promise.all(rows.map((p) => drawn(plain, p.id)));
    expect(all.map((p) => [p.kind, p.status])).toEqual([
      ["receipt", "canceled"],
      ["refund_receipt", "issued"],
      ["deposit_slip", "issued"],
      ["deposit_return_slip", "issued"],
    ]);
    expect(all[0].content).toMatchObject({
      language: "en",
      seller: { tax_id: null, branch: null },
      buyer: { name: "Ivan" },
    });
    expect(all[1].content.corrects).toEqual({
      number: all[0].number,
      date: "2035-03-05",
      figures: null,
      earlier: [],
      invoice_left: null,
    });
  }, 240_000);

  it("a card's hold kept beside a deposit in hand: the return slip counts as kept only what came out of the deposit in hand", async () => {
    // 3,000.00 in hand and a hold of 2,000.00 on a card. The rental is paid
    // from the card's hold; the 3,000.00 go back whole. The slip says: taken
    // 3,000.00, kept nothing, held afterwards 0.00.
    const both = await shop("drawn-hold", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    });
    const order = await makeOrder(both);
    await addCharge(both, order, { total: 200000, groups: [[700, 200000]] });
    const inHand = await deposit(both, order, "deposit_in", 300000, { received_at: T1 });
    const onCard = await deposit(both, order, "deposit_hold", 200000, { method: "card" });
    await deposit(both, order, "deposit_capture", 200000, {
      deposit_source_id: onCard.payment_id,
    });
    await deposit(both, order, "deposit_out", 300000, {
      deposit_source_id: inHand.payment_id,
      received_at: T3,
    });
    const all = await Promise.all((await papers(order)).map((p) => drawn(both, p.id)));
    expect(all.map((p) => p.kind)).toEqual([
      "deposit_slip",
      "tax_invoice",
      "deposit_return_slip",
    ]);
    expect(all[2].content).toMatchObject({
      deposit_held_after: 0,
      deposit_return: { taken: 300000, kept: [], returned_earlier: 0 },
    });
    expect(brokenChecks(both)).toEqual([]);
  }, 120_000);

  it("a deposit taken before papers were on has no slip, and giving it back makes none: nothing fails, nothing is missing, and it stands in no later slip's sums", async () => {
    const early = await createTenant("drawn-early", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    });
    tenants.push(early);
    const order = await makeOrder(early);
    // 1,000.00 taken while papers were off.
    const before = await deposit(early, order, "deposit_in", 100000, { received_at: T1 });
    openSwitch(early);
    taken(
      await saveSettings(early.members.owner.db, early, {
        ...SELLER,
        vat_registered: true,
        switch_on: true,
      }),
    );
    // 2,000.00 more, now with a slip.
    const after = await deposit(early, order, "deposit_in", 200000);
    // The old 1,000.00 go back: saved, and no paper for it.
    const backOld = await deposit(early, order, "deposit_out", 100000, {
      deposit_source_id: before.payment_id,
    });
    expect(backOld.payment_id).toBeTruthy();
    // The 2,000.00 go back: a return slip that knows only its own deposit.
    await deposit(early, order, "deposit_out", 200000, {
      deposit_source_id: after.payment_id,
      received_at: T3,
    });
    const all = await Promise.all((await papers(order)).map((p) => drawn(early, p.id)));
    expect(all.map((p) => p.kind)).toEqual(["deposit_slip", "deposit_return_slip"]);
    expect(all[0].content.deposit_held_after).toBe(200000);
    expect(all[1].content).toMatchObject({
      deposit_slip_numbers: [{ number: all[0].number, amount: 200000 }],
      deposit_held_after: 0,
      deposit_return: { taken: 200000, kept: [], returned_earlier: 0 },
    });
    const read = await orderDocuments(early.members.staff.db, early, order);
    expect(read.payments?.filter((p) => p.paper === "missing")).toEqual([]);
    expect((await papersList(early.members.manager.db, early)).missing).toEqual([]);
  }, 120_000);

  it("two deposits on one order: the return slip names both slips with their amounts; kept money whose charge was removed later has no name", async () => {
    const two = await shop("drawn-two-slips", {
      country: "TH",
      currency: "THB",
      locale: "en-TH",
      timezone: "Asia/Bangkok",
    });
    const order = await makeOrder(two);
    const first = await deposit(two, order, "deposit_in", 100000, { received_at: T1 });
    const second = await deposit(two, order, "deposit_in", 200000);
    // 500.00 kept for a late return, 300.00 for a lost helmet.
    const late = await addCharge(two, order, { kind: "late_return", total: 50000 });
    await deposit(two, order, "deposit_capture", 50000, { deposit_source_id: first.payment_id });
    await addCharge(two, order, { kind: "addition", total: 30000 });
    await deposit(two, order, "deposit_capture", 30000, { deposit_source_id: second.payment_id });
    await deposit(two, order, "deposit_out", 50000, { deposit_source_id: first.payment_id });
    const slipsOf = async () =>
      (await Promise.all((await papers(order)).map((p) => drawn(two, p.id)))).filter((p) =>
        p.kind.startsWith("deposit"),
      );
    const [one, other, back] = await slipsOf();
    expect(back.content).toMatchObject({
      deposit_slip_numbers: [
        { number: one.number, amount: 100000 },
        { number: other.number, amount: 200000 },
      ],
      deposit_held_after: 170000,
      deposit_return: {
        taken: 300000,
        kept: [
          { charge: "other", title: "Late return", amount: 50000 },
          { charge: "item", title: null, amount: 30000 },
        ],
        returned_earlier: 0,
      },
    });
    // The late-return charge is removed; the rest goes back.
    sqlValue(`update platform.order_charges set status = 'void' where id = '${late}';`);
    await deposit(two, order, "deposit_out", 170000, {
      deposit_source_id: second.payment_id,
      received_at: T3,
    });
    const last = (await slipsOf())[3];
    expect(last.content).toMatchObject({
      deposit_held_after: 0,
      deposit_return: {
        taken: 300000,
        kept: [
          { charge: "item", title: null, amount: 30000 },
          { charge: null, title: null, amount: 50000 },
        ],
        returned_earlier: 50000,
      },
    });
  }, 120_000);

  it("a deposit whose slip is still missing: giving it back is saved, its return slip waits for the slip and never names another deposit's slip instead", async () => {
    const wait = await shop("drawn-slip-first", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    });
    const order = await makeOrder(wait);
    // 2,000.00 taken, with its slip.
    await deposit(wait, order, "deposit_in", 200000, { received_at: T1 });
    // 1,000.00 more while the order's name can't be printed: no slip.
    sqlValue(`
      insert into platform.order_buyers (tenant_id, order_id, name)
      values ('${wait.id}', '${order}', 'Иван');`);
    const second = await deposit(wait, order, "deposit_in", 100000);
    sqlValue(`update platform.order_buyers set name = 'Ivan' where order_id = '${order}';`);
    // The 1,000.00 go back. Saved; no return slip yet.
    const back = await deposit(wait, order, "deposit_out", 100000, {
      deposit_source_id: second.payment_id,
      received_at: T3,
    });
    expect((await papers(order)).map((p) => p.kind)).toEqual(["DP"]);
    // The button makes the slip first, then the return slip, which names both.
    taken(await makeMissing(wait.members.staff.db, wait, back.payment_id));
    const all = await Promise.all((await papers(order)).map((p) => drawn(wait, p.id)));
    expect(all.map((p) => p.kind)).toEqual([
      "deposit_slip",
      "deposit_slip",
      "deposit_return_slip",
    ]);
    expect(all[2].content).toMatchObject({
      deposit_slip_numbers: [
        { number: all[0].number, amount: 200000 },
        { number: all[1].number, amount: 100000 },
      ],
      deposit_held_after: 200000,
      deposit_return: { taken: 300000, kept: [], returned_earlier: 0 },
    });
    expect(brokenChecks(wait)).toEqual([]);
  }, 120_000);

  it("the ledger's kinds with no sort of their own are 'other' with a title in our words, Thai on a Thai paper", async () => {
    const titles = async (locale: string) => {
      const tenant = await shop(`drawn-sorts-${locale.slice(0, 2)}`, {
        country: "TH",
        currency: "THB",
        locale,
        timezone: "Asia/Bangkok",
      });
      const order = await makeOrder(tenant);
      for (const kind of ["booking", "extension", "addition", "swap", "late_return", "cancellation_fee"])
        await addCharge(tenant, order, { kind, total: 10700, groups: [[700, 10700]] });
      await pay(tenant, order, 6 * 10700);
      const [row] = await papers(order);
      return (await drawn(tenant, row.id)).content.lines.map((l) => [l.charge, l.title]);
    };
    expect(await titles("en-TH")).toEqual([
      ["rental", null],
      ["extension", null],
      ["item", null],
      ["other", "Vehicle swap"],
      ["other", "Late return"],
      ["other", "Cancellation fee"],
    ]);
    expect(await titles("th-TH")).toEqual([
      ["rental", null],
      ["extension", null],
      ["item", null],
      ["other", "เปลี่ยนรถ"],
      ["other", "คืนล่าช้า"],
      ["other", "ค่าธรรมเนียมการยกเลิก"],
    ]);
  }, 120_000);
});

describe("the database's checks of a paper are the drawing's", () => {
  /** What the drawing says of a text: unprintable() first, then textProblem(). */
  const drawingSays = (text: string, most: number) => {
    const problem = textProblem(text, most)?.code ?? "";
    if (problem === "too_long") return problem;
    if (unprintable(text).length > 0) return "unprintable";
    return problem;
  };

  it("every letter there is: the database and the font agree on which can be printed, and which show nothing", () => {
    // Every code point the database does not call unprintable, with its answer.
    const out = sqlValue(`
      select string_agg(cp::text || ':' || coalesce(problem, ''), ',' order by cp)
      from (
        select cp, platform_private.paper_text_problem(chr(cp), 9) as problem
        from generate_series(1, 196607) cp
        where cp not between 55296 and 57343
      ) t
      where problem is distinct from 'unprintable';`);
    const ours: string[] = [];
    for (let cp = 1; cp <= 196607; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const says = drawingSays(String.fromCodePoint(cp), 9);
      if (says !== "unprintable") ours.push(`${cp}:${says}`);
    }
    expect(out.split(",")).toEqual(ours);
    expect(ours.length).toBeGreaterThan(500);
  }, 240_000);

  it("whole texts: blank, marks, joined letters and lengths get the same answer", () => {
    const texts = [
      "Anna Sampleson",
      "สมชาย ใจดี",
      " ",
      "\t\n ",
      "\u200b\u200b",
      "\u00a0\u3000",
      "\u0e49\u0e48",
      "a\u0301",
      "e\u0301\u0302\u0303\u0304",
      "e\u0301\u0302\u0303\u0304\u0308",
      "ก\u0e49\u0e49\u0e49\u0e49",
      "ก\u0e49\u0e49\u0e49\u0e49\u0e49",
      "ก\u0e49\u0e49\u200d\u0e49\u0e49\u0e49",
      "นํ้า",
      "Иван",
      "山田",
      "A\u0000B".replace("\u0000", "\u0007"),
      "x".repeat(300),
      "x".repeat(301),
      "ก".repeat(301),
      "Line one\r\nLine two",
      "‰".repeat(41),
    ];
    for (const text of texts) {
      const quoted = `U&'${[...text]
        .map((c) => `\\+${c.codePointAt(0)!.toString(16).padStart(6, "0")}`)
        .join("")}'`;
      expect(
        sqlValue(
          `select coalesce(platform_private.paper_text_problem(${quoted}, 300), '');`,
        ),
        JSON.stringify(text),
      ).toBe(drawingSays(text, limits.name));
    }
  });

  it("VAT: what the ledger's own sum says for a rate and an amount is what the drawing takes, and one unit beside it is refused", async () => {
    const sums = await shop("drawn-vat", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    });
    const order = await makeOrder(sums);
    await addCharge(sums, order, { total: 10700, groups: [[700, 10700]] });
    await pay(sums, order, 10700);
    const [row] = await papers(order);
    const paper = (await readPaper(sums, row.id)) as DrawnPaper;
    // Amounts around every rounding edge, and some at random, at four rates.
    const pairs: [number, number][] = [];
    let seed = 20350305;
    const next = (most: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * most) + 1;
    };
    for (const rate of [700, 1000, 1, 2500]) {
      for (let gross = 1; gross <= 220; gross++) pairs.push([gross, rate]);
      for (let i = 0; i < 80; i++) pairs.push([next(99_999_999_999), rate]);
    }
    const out = sqlValue(`
      select string_agg(
        (platform_private.payment_vat(jsonb_build_array(jsonb_build_object(
          'rate_bp', p.rate, 'gross', p.gross))) -> 0 ->> 'vat'), ',' order by p.n)
      from unnest(array[${pairs.map((p) => p[0]).join(",")}]::bigint[],
        array[${pairs.map((p) => p[1]).join(",")}]::integer[]) with ordinality p(gross, rate, n);`);
    const vats = out.split(",").map(Number);
    expect(vats.length).toBe(pairs.length);
    const withVat = (gross: number, rate: number, vat: number) => ({
      ...paper,
      total: gross,
      content: {
        ...paper.content,
        lines: [{ ...paper.content.lines[0], amount: gross, rates: [rate] }],
        rate_groups: [{ rate_bp: rate, gross, net: gross - vat, vat }],
      },
    });
    const taken = (value: unknown) => {
      try {
        parsePaper(value);
        return true;
      } catch {
        return false;
      }
    };
    for (const [i, [gross, rate]] of pairs.entries()) {
      expect(taken(withVat(gross, rate, vats[i])), `${gross} at ${rate}`).toBe(true);
      expect(taken(withVat(gross, rate, vats[i] + 1)), `${gross} at ${rate}, +1`).toBe(false);
      if (vats[i] > 0)
        expect(taken(withVat(gross, rate, vats[i] - 1)), `${gross} at ${rate}, -1`).toBe(false);
    }
  }, 120_000);

  it("a currency's decimals are the platform's own, in the database, in the drawing and in the core", () => {
    const codes = [
      ...new Set([
        ...Intl.supportedValuesOf("currency"),
        ..."AFN ALL BIF CLP COP DJF GNF HUF IDR IQD IRR ISK JPY KMF KPW KRW LAK LBP MGA MMK PKR PYG RWF SLL SOS SYP UGX VND VUV XAF XOF XPF YER BHD JOD KWD LYD OMR TND THB USD EUR".split(
          " ",
        ),
      ]),
    ].sort();
    const out = sqlValue(`
      select string_agg(c || ':' || platform_private.currency_exponent(c), ',' order by c collate "C")
      from unnest(array[${codes.map((c) => `'${c}'`).join(",")}]) c;`);
    expect(out.split(",")).toEqual(codes.map((c) => `${c}:${currencyDecimals(c)}`));
    expect(codes.map((c) => currencyDecimals(c))).toEqual(codes.map((c) => currencyExponent(c)));
  });

  it("a footer is frozen into a paper only after our server has measured it: three printed lines at most, a fourth is saved and stands on no paper", async () => {
    const three = "Thank you for riding with us.\nOpen every day, 08:00 to 20:00.\nwww.example.com";
    const wide = await shop(
      "drawn-footer",
      { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" },
      { footer: three },
    );
    const footerOf = async () => {
      const order = await makeOrder(wide);
      await addCharge(wide, order, { total: 10700, groups: [[700, 10700]] });
      await pay(wide, order, 10700);
      const [row] = await papers(order);
      return (await drawn(wide, row.id)).content.seller.footer;
    };
    const measured = () =>
      sqlValue(
        `select footer_measured from platform.document_settings where tenant_id = '${wide.id}';`,
      );
    expect(measured()).toBe("t");
    expect(await footerOf()).toBe(three);

    // Four lines: saved as typed, the measuring says no, nothing is marked,
    // and the next paper is made, without a footer.
    const four = `${three}\nA fourth line.`;
    expect(await saveFooter(wide, four)).toMatchObject({
      saved: { ok: true },
      problems: ["too_many_lines"],
      marked: null,
    });
    expect(measured()).toBe("f");
    expect(await footerOf()).toBeNull();
    // One line too long for three printed lines is the same.
    expect((await saveFooter(wide, "word ".repeat(99).trim())).problems).toEqual([
      "too_many_lines",
    ]);
    expect(await footerOf()).toBeNull();

    // The mark is for the server alone, and only for the very text saved.
    const short = "Thank you!";
    expect((await saveSettings(wide.members.owner.db, wide, { footer: short })).data).toMatchObject({
      ok: true,
    });
    expect(measured()).toBe("f");
    for (const who of ["owner", "manager", "staff"] as const)
      expect(await markFooter(short, wide, wide.members[who].db), who).toEqual({ error: "42501" });
    expect(await markFooter("Thank you", wide)).toEqual({ ok: false, reason: "footer_changed" });
    expect(measured()).toBe("f");
    expect(await footerOf()).toBeNull();
    expect(await markFooter(short, wide)).toEqual({ ok: true });
    expect(await footerOf()).toBe(short);
    // Saving the same footer again keeps the mark; a changed one loses it.
    await saveSettings(wide.members.owner.db, wide, { footer: short });
    expect(measured()).toBe("t");
    await saveSettings(wide.members.owner.db, wide, { footer: `${short} ` });
    expect(measured()).toBe("t");
    await saveSettings(wide.members.owner.db, wide, { footer: "Thanks!" });
    expect(measured()).toBe("f");
    // Blank is none; letters the font hasn't are refused when saved.
    expect((await saveFooter(wide, " \n ")).saved).toMatchObject({ ok: true });
    expect(
      sqlValue(`select footer is null from platform.document_settings where tenant_id = '${wide.id}';`),
    ).toBe("t");
    expect((await saveFooter(wide, "谢谢")).saved).toEqual({
      ok: false,
      reason: "unprintable",
      field: "footer",
    });
    // Every footer the measuring lets through is drawn.
    for (const footer of ["ขอบคุณที่ใช้บริการ\n\nThank you", "x".repeat(200), "‰".repeat(100)]) {
      const sent = await saveFooter(wide, footer);
      if (sent.problems.length === 0) expect(await footerOf(), footer).toBe(footer);
      else expect(await footerOf(), footer).toBeNull();
    }
  }, 240_000);

  it("a name of 301 letters or of one space is never stored for a paper; a blank one that is there counts as none", async () => {
    const strict = await shop("drawn-names", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    });
    const customer = { id: await createCustomer(strict.id, "Anna Sampleson") };
    const order = await orderOf(strict, customer.id);
    const buyer = (name: string) =>
      sql(`
        insert into platform.order_buyers (tenant_id, order_id, customer_id, name)
        values ('${strict.id}', '${order}', '${customer.id}', '${name}')
        on conflict (tenant_id, order_id) do update set name = excluded.name;`).failed;
    expect(buyer("x".repeat(301))).toContain("order_buyers_name_check");
    expect(buyer(" ")).toContain("order_buyers_name_check");
    expect(buyer("x".repeat(200))).toBe("");
    // Only signs that show nothing: the paper takes the customer's own name.
    expect(buyer("\u200b\u200b")).toBe("");
    await addCharge(strict, order, { total: 10700, groups: [[700, 10700]] });
    await pay(strict, order, 10700);
    const [row] = await papers(order);
    expect((await drawn(strict, row.id)).content.buyer.name).toBe("Anna Sampleson");
    // A name in Chinese letters is stored as typed. The payment is saved; the
    // paper is not made and says why, on the order and on the Papers page;
    // with a name the paper can print it is made, with the payment's date.
    const guest = { id: await createCustomer(strict.id, "山田太郎") };
    const theirs = await orderOf(strict, guest.id);
    await addCharge(strict, theirs, { total: 10700, groups: [[700, 10700]] });
    const paid = await pay(strict, theirs, 10700);
    expect(await papers(theirs)).toEqual([]);
    const staff = strict.members.staff.db;
    expect(
      (await orderDocuments(staff, strict, theirs)).payments?.map((p) => p.paper),
    ).toEqual(["missing"]);
    expect((await papersList(strict.members.manager.db, strict)).missing).toEqual([
      expect.objectContaining({ payment_id: paid.payment_id }),
    ]);
    expect((await makeMissing(staff, strict, paid.payment_id)).data).toEqual({
      ok: false,
      reason: "paper_failed",
      why: "paper_name_unprintable",
    });
    sqlValue(`
      insert into platform.order_buyers (tenant_id, order_id, customer_id, name)
      values ('${strict.id}', '${theirs}', '${guest.id}', 'Yamada Taro');`);
    taken(await makeMissing(staff, strict, paid.payment_id));
    const [late] = await papers(theirs);
    expect((await drawn(strict, late.id)).content.buyer.name).toBe("Yamada Taro");
    expect(late.doc_date).toBe("2035-03-05");

    // The rule itself, for a text that got past the tables: too long makes
    // no paper (it is never shortened), blank is none, the longest is kept.
    expect(
      sql(`select platform_private.paper_text(repeat('x', 301), 300, 'paper_name_unprintable');`)
        .failed,
    ).toContain("paper_text_too_long");
    expect(sqlValue(`select platform_private.paper_text(' ', 300, 'e') is null;`)).toBe("t");
    expect(
      sqlValue(`select platform_private.paper_text(repeat('x', 300), 300, 'e') = repeat('x', 300);`),
    ).toBe("t");
    // The seller's own details: unprintable or unfit is refused when saved.
    const owner = strict.members.owner.db;
    expect((await saveSettings(owner, strict, { legal_name: "山田レンタル" })).data).toEqual({
      ok: false,
      reason: "unprintable",
      field: "legal_name",
    });
    expect((await saveSettings(owner, strict, { branch: "Branch 2" })).data).toEqual({
      ok: false,
      reason: "branch_unfit",
    });
    expect((await saveSettings(owner, strict, { branch: "00002" })).data).toMatchObject({ ok: true });
  }, 120_000);
});
