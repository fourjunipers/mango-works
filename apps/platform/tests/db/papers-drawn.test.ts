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
 *   platform_private.paper_footer_fits()   the three lines a footer may take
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
  openSwitch,
  papers,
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
    });
    expect(second.content.corrects).toEqual({
      number: invoice.number,
      date: "2035-03-05",
      figures: { original: 112150, difference: 18692, right: 93458 },
      earlier: [note.number],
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
      deposit_slip_number: taken1.number,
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
});

describe("the database's checks of a paper are the drawing's", () => {
  /** What the drawing says of a text: unprintable() first, then textProblem(). */
  const drawingSays = (text: string, most: number) => {
    const problem = textProblem(text, most);
    if (problem?.startsWith("longer")) return "too_long";
    if (unprintable(text).length > 0) return "unprintable";
    return problem === null ? "" : problem === "empty" ? "empty" : "marks";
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

  it("the longest footer the database takes is drawn in three lines; one line more is refused when saved, and by the table", async () => {
    const widest = "‰";
    const full = [widest.repeat(41), widest.repeat(41), widest.repeat(41)].join("\n");
    const wide = await shop(
      "drawn-footer",
      { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" },
      { footer: full },
    );
    const order = await makeOrder(wide);
    await addCharge(wide, order, { total: 10700, groups: [[700, 10700]] });
    await pay(wide, order, 10700);
    const [row] = await papers(order);
    expect((await drawn(wide, row.id)).content.seller.footer).toBe(full);
    // One long line counts as the lines it fills.
    const owner = wide.members.owner.db;
    expect((await saveSettings(owner, wide, { footer: widest.repeat(123) })).data).toMatchObject({
      ok: true,
    });
    for (const footer of ["One\nTwo\nThree\nFour", widest.repeat(124), `${widest.repeat(42)}\nTwo\nThree`])
      expect((await saveSettings(owner, wide, { footer })).data, footer).toEqual({
        ok: false,
        reason: "footer_too_long",
      });
    expect(
      sql(`update platform.document_settings set footer = E'1\\n2\\n3\\n4'
           where tenant_id = '${wide.id}';`).failed,
    ).toContain("document_settings_footer_check");
    // Blank is none.
    expect((await saveSettings(owner, wide, { footer: " \n " })).data).toMatchObject({ ok: true });
    expect(
      sqlValue(`select footer is null from platform.document_settings where tenant_id = '${wide.id}';`),
    ).toBe("t");
  }, 120_000);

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
