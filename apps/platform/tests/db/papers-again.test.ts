/**
 * Papers, part 1.3 (migration 20270101003650; documents-and-emails.md §5): a
 * paper made again for the right buyer, and original and copy. The traces
 * with figures of the building brief are here.
 *
 * "The new paper copies the old one's frozen content; only the buyer's
 * details change." Money is in satang. Every name is made up.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parsePaper } from "../../lib/papers/check";
import { drawPaper } from "../../lib/papers/draw";
import { giveOrder } from "./customer-delete";
import { person } from "./customer-merge";
import { createTenant, type Db, deleteTenant, serviceClient, sqlValue, type TestTenant } from "./helpers";
import { addCharge, asStaff, brokenInvariants, ledger, makeOrder, money, payments, taken } from "./ledger";
import {
  BANGKOK,
  brokenChecks,
  COMPANY,
  COMPANY_ON_PAPER,
  figures,
  makeMissing,
  markPrinted,
  nextNumber,
  orderBuyer,
  orderDocuments,
  type Paper,
  paperOf,
  papers,
  papersList,
  papersOf,
  reissue,
  reissueWith,
  saveBuyer,
  switchOn,
} from "./papers";

let shop: TestTenant;
let plain: TestTenant;

beforeAll(async () => {
  shop = await createTenant("papers-again", BANGKOK);
  plain = await createTenant("papers-again-plain", BANGKOK);
  await switchOn(shop);
  await switchOn(plain, { registered: false });
}, 240_000);

afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(plain);
}, 240_000);

const rental = async (total: number, name = "Anna Example", tenant = shop, taxed = true) => {
  const order = await makeOrder(tenant);
  await addCharge(tenant, order, { total, groups: taxed ? [[700, total]] : [] });
  giveOrder(order, await person(tenant, { full_name: name }));
  return order;
};
/** A payment or refund by staff, dated now; or by the server, dated as said. */
const move = async (
  fn: "record_payment" | "record_refund",
  order: string,
  amount: number,
  at?: string,
  tenant = shop,
) =>
  taken(
    at
      ? await ledger(serviceClient(), fn, tenant, {
          order_id: order, amount, method: "transfer", source: "system", received_at: at,
        })
      : await asStaff(tenant.members.owner.db, fn, tenant, { order_id: order, amount, method: "cash" }),
  ).payment_id;
const pay = (order: string, amount: number, at?: string, tenant = shop) =>
  move("record_payment", order, amount, at, tenant);
/** The price falls and the money goes back: a credit note. */
const giveBack = async (order: string, amount: number, taxed = true, tenant = shop, at?: string) => {
  await addCharge(tenant, order, {
    kind: "difference", total: -amount, groups: taxed ? [[700, -amount]] : [],
  });
  return move("record_refund", order, amount, at, tenant);
};
const again = async (paper: Paper, more = {}, db: Db = shop.members.manager.db, tenant = shop) => {
  const called = await reissue(db, tenant, paper, more);
  if (called.error) throw new Error(`${called.error.code} ${called.error.message}`);
  return called.data! as NonNullable<typeof called.data> & {
    document_id: string;
    code: string;
    documents: { document_id: string; code: string; kind: string; replaces_document_id: string; replaces_code: string }[];
  };
};
const company = async (order: string, tenant = shop) =>
  expect((await saveBuyer(tenant.members.staff.db, tenant, order, COMPANY)).data?.ok).toBe(true);
/** A paper's content without what may change when it is made again. */
const frozen = ({ content }: Paper) => ({ ...content, buyer: null, corrects: null });
const row = (p: Paper) => ({
  payment_id: p.payment_id, kind: p.kind, year: p.year, doc_date: p.doc_date,
  currency: p.currency, currency_exponent: p.currency_exponent, total: p.total,
});
/** Reads the paper as the app does, checks it and draws it. */
const drawn = async (id: string, tenant = shop, copy = false) => {
  const { data, error } = await tenant.members.staff.db.rpc(
    "document_view" as never,
    { p_tenant_id: tenant.id, p_document_id: id } as never,
  );
  if (error) throw new Error(error.message);
  const seen = data as unknown as { paper: unknown; document: Record<string, unknown> };
  const paper = parsePaper(seen.paper);
  const pdf = await drawPaper(paper, { copy, test: true });
  expect(Buffer.from(pdf).subarray(0, 5).toString()).toBe("%PDF-");
  return { paper, document: seen.document };
};

describe("a paper made again", () => {
  it("TRACE 1. A tax invoice of ฿15,000.00 with a credit note of ฿500.00, made again for a company: both new, the same money, the note names the new number", async () => {
    const order = await rental(1500000);
    const paid = await pay(order, 1500000);
    const back = await giveBack(order, 50000);
    const [oldInvoice, oldNote] = [await paperOf(paid), await paperOf(back)];
    expect(figures(oldInvoice)).toEqual({ kind: "TI", total: 1500000, before_vat: 1401869, vat: 98131 });
    expect(figures(oldNote)).toEqual({ kind: "CN", total: 50000, before_vat: 46729, vat: 3271 });
    const [balance, rows] = [await money(shop, order), await payments(order)];
    const [nextTI, nextCN] = [nextNumber(shop, "TI", oldInvoice.year)!, nextNumber(shop, "CN", oldNote.year)!];

    await company(order);
    const answer = await again(oldInvoice, { reason: "Wrong name" });
    expect(answer).toMatchObject({ ok: true });
    expect(answer.documents.map((d) => [d.kind, d.replaces_document_id, d.replaces_code])).toEqual([
      ["TI", oldInvoice.id, oldInvoice.code],
      ["CN", oldNote.id, oldNote.code],
    ]);

    const all = await papers(order);
    expect(all.length).toBe(4);
    const by = (id: string) => all.find((p) => p.id === id)!;
    const [invoice, note] = answer.documents.map((d) => by(d.document_id));
    expect(answer).toMatchObject({ document_id: invoice.id, code: invoice.code });
    expect([invoice.number, note.number]).toEqual([nextTI, nextCN]);
    expect(invoice.code).toBe(`TI-${oldInvoice.year}-${String(nextTI).padStart(5, "0")}`);

    // Only the buyer changed, and on the note the number it names.
    for (const [now, was] of [[invoice, oldInvoice], [note, oldNote]]) {
      expect(frozen(now)).toEqual(frozen(was));
      expect(row(now)).toEqual(row(was));
      expect(now.content.buyer).toEqual(COMPANY_ON_PAPER);
      expect(was.content.buyer.name).toBe("Anna Example");
      expect(now.status).toBe("issued");
      expect(now.replaces_document_id).toBe(was.id);
      expect(now.created_by).toBe(shop.members.manager.id);
    }
    expect(note.corrects_document_id).toBe(invoice.id);
    expect(note.content.corrects).toEqual({ ...oldNote.content.corrects, number: invoice.code });

    // The old ones keep their numbers and all they say, and are canceled.
    for (const was of [oldInvoice, oldNote]) {
      const { status, ...rest } = by(was.id);
      expect(status).toBe("canceled");
      expect(rest).toMatchObject({ number: was.number, code: was.code, content: was.content, total: was.total });
    }
    const read = await drawn(oldInvoice.id);
    expect(read.paper.status).toBe("canceled");
    expect(read.document).toMatchObject({
      cancel_reason: "Wrong name", canceled_by: shop.members.manager.id, replaced_by_code: invoice.code,
    });
    expect((await drawn(oldNote.id)).document.cancel_reason).toBeNull();
    expect((await drawn(invoice.id)).paper.replaces).toBe(oldInvoice.code);
    expect((await drawn(note.id)).paper.content.corrects!.number).toBe(invoice.code);

    // No money moved, nothing is missing, and both checks hold.
    expect(await money(shop, order)).toEqual(balance);
    expect(await payments(order)).toEqual(rows);
    const seen = await orderDocuments(shop.members.staff.db, shop, order);
    expect(seen.payments!.map((p) => [p.paper, p.code])).toEqual([
      ["made", invoice.code],
      ["made", note.code],
    ]);
    expect((await papersList(shop.members.owner.db, shop)).missing).toEqual([]);
    expect(brokenChecks(shop)).toEqual([]);
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("TRACE 2. A paper of November made again in December is refused, and nothing changes; one of this month's first moment at the order's place is made", async () => {
    const order = await rental(150000);
    // 30 November 2026, 23:58 in Bangkok.
    const old = await paperOf(await pay(order, 150000, "2026-11-30T16:58:00Z"));
    expect(old.doc_date).toBe("2026-11-30");
    await company(order);
    const before = nextNumber(shop, "TI", 2026);
    expect(await again(old)).toEqual({ ok: false, reason: "month_over" });
    expect(await papers(order)).toEqual([old]);
    expect(nextNumber(shop, "TI", 2026)).toBe(before);

    // The month is the place's: its first moment is still the month before in
    // UTC. The moment itself, never later: a payment can't be dated ahead, and
    // this may run in that very minute.
    const first = sqlValue(
      `select to_char(date_trunc('month', now() at time zone 'Asia/Bangkok') at time zone 'Asia/Bangkok' at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');`,
    );
    const next = await rental(150000);
    const paper = await paperOf(await pay(next, 150000, first));
    await company(next);
    expect((await again(paper)).ok).toBe(true);
  });

  it("TRACE 3. A receipt without VAT, from a shop that is not registered: ฿1,500.00 and a refund receipt of ฿500.00, both made again", async () => {
    const order = await rental(150000, "Bea Example", plain, false);
    const paid = await pay(order, 150000, undefined, plain);
    const back = await giveBack(order, 50000, false, plain);
    const [receipt, refund] = [await paperOf(paid), await paperOf(back)];
    expect([figures(receipt), figures(refund)]).toEqual([
      { kind: "RC", total: 150000, before_vat: 150000, vat: 0 },
      { kind: "RF", total: 50000, before_vat: 50000, vat: 0 },
    ]);
    await company(order, plain);
    const answer = await again(receipt, {}, plain.members.owner.db, plain);
    expect(answer.documents.map((d) => d.kind)).toEqual(["RC", "RF"]);
    for (const made of answer.documents) {
      const { paper } = await drawn(made.document_id, plain);
      expect(paper.content.buyer.name).toBe(COMPANY.name);
      expect(paper.content.rate_groups.every((g) => g.vat === 0)).toBe(true);
    }
    expect((await drawn(answer.documents[1].document_id, plain)).paper.content.corrects!.number).toBe(answer.code);
    expect(brokenChecks(plain)).toEqual([]);
  });

  it("three notes, a credit note, a refund receipt and a credit note: all made again, and each names the earlier ones by their new numbers", async () => {
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: 150000, groups: [[700, 150000]] });
    await addCharge(shop, order, { kind: "addition", total: 50000 });
    const paid = await pay(order, 200000);
    const notes = [await giveBack(order, 30000), await giveBack(order, 50000, false), await giveBack(order, 20000)];
    const old = await Promise.all(notes.map(paperOf));
    expect(old.map((p) => p.kind)).toEqual(["CN", "RF", "CN"]);
    // By year and number, whichever kind.
    const earlier = old[2].content.corrects!.earlier;
    expect([...earlier].sort()).toEqual([old[0].code, old[1].code].sort());
    await company(order);
    const answer = await again(await paperOf(paid));
    const code = (was: Paper) => answer.documents.find((d) => d.replaces_document_id === was.id)!.code;
    const all = await papers(order);
    const now = old.map((was) => all.find((p) => p.replaces_document_id === was.id)!);
    expect(now.map((p) => p.content.corrects!.earlier)).toEqual([
      [], [code(old[0])], earlier.map((c) => code(old.find((p) => p.code === c)!)),
    ]);
    expect(now.map((p) => p.content.corrects!.figures)).toEqual(old.map((p) => p.content.corrects!.figures));
    expect(now.map((p) => p.content.corrects!.invoice_left)).toEqual(old.map((p) => p.content.corrects!.invoice_left));
    for (const p of now) await drawn(p.id);

    // A refund after that: its note names the new invoice and the new notes.
    const last = await paperOf(await giveBack(order, 10000));
    expect(last.content.corrects!.number).toBe(answer.code);
    expect([...last.content.corrects!.earlier].sort()).toEqual(old.map(code).sort());
    await drawn(last.id);
    expect(brokenChecks(shop)).toEqual([]);
  });

  it("made again after a cancel, the lines are the old ones", async () => {
    const order = await rental(150000);
    const paper = await paperOf(await pay(order, 150000));
    sqlValue(`update platform.order_charges set status = 'void' where order_id = '${order}';
      update platform.orders set status = 'canceled' where id = '${order}';`);
    await company(order);
    const answer = await again(paper);
    const now = (await papers(order)).find((p) => p.id === answer.document_id)!;
    expect(now.content.lines).toEqual(paper.content.lines);
    expect(now.content.lines[0]).toMatchObject({ kind: "charge", charge: "rental" });
  });

  it("made again twice: the third replaces the second, and pressing on the first names the third", async () => {
    const order = await rental(150000);
    const first = await paperOf(await pay(order, 150000));
    await company(order);
    const second = await again(first);
    await saveBuyer(shop.members.staff.db, shop, order, { name: "Third Example Ltd." });
    const byId = async (id: string) => (await papers(order)).find((p) => p.id === id)!;
    const third = await again(await byId(second.document_id));
    expect(third.ok).toBe(true);
    for (const id of [first.id, second.document_id])
      expect(await again(await byId(id))).toEqual({
        ok: false, reason: "replaced", document_id: third.document_id, code: third.code,
      });
  });

  it("the buyer on it is written exactly as on a paper made at once for the same buyer", async () => {
    const buyers = [
      COMPANY,
      { ...COMPANY, branch: "00012" },
      { name: "Person Example", address: "1 Road\nBangkok", tax_id: null, branch: null },
    ];
    for (const buyer of buyers) {
      const [later, atOnce] = [await rental(100000), await rental(100000)];
      const paper = await paperOf(await pay(later, 100000));
      for (const order of [later, atOnce])
        expect((await saveBuyer(shop.members.staff.db, shop, order, buyer)).data?.ok).toBe(true);
      const made = await again(paper);
      const now = (await papers(later)).find((p) => p.id === made.document_id)!;
      expect(now.content.buyer).toEqual((await paperOf(await pay(atOnce, 100000))).content.buyer);
    }
  });

  it("a paper that is missing is made on the new invoice: a refund whose note failed", async () => {
    const order = await rental(150000);
    const invoice = await paperOf(await pay(order, 150000));
    // The customer's name in letters no paper prints: no note for the refund.
    sqlValue(`update platform.customers set full_name = 'Анна' where id = '${invoice.customer_id}';`);
    const back = await giveBack(order, 50000);
    expect(await papersOf(back)).toEqual([]);
    await company(order);
    const answer = await again(invoice);
    expect(answer.documents.length).toBe(1);
    expect((await makeMissing(shop.members.staff.db, shop, back)).data?.ok).toBe(true);
    const note = await paperOf(back);
    expect(note.content.corrects!.number).toBe(answer.code);
    expect(note.content.buyer).toEqual(COMPANY_ON_PAPER);
  });
});

describe("refused, with nothing changed", () => {
  it("the same buyer; nobody; letters that can't be printed; another buyer than the dialog showed", async () => {
    const order = await rental(150000);
    const paper = await paperOf(await pay(order, 150000));
    expect(await again(paper)).toEqual({ ok: false, reason: "same_buyer" });
    const shown = { name: "Anna Example", address: null, tax_id: null, branch: null };
    await company(order);
    const stale = await reissueWith(shop.members.owner.db, shop, paper.id, { buyer: shown });
    expect(stale.data).toEqual({
      ok: false, reason: "buyer_changed", paper_to: { source: "order", ...COMPANY },
    });
    const walkIn = await makeOrder(shop);
    await addCharge(shop, walkIn, { total: 100000, groups: [[700, 100000]] });
    expect(await again(await paperOf(await pay(walkIn, 100000)))).toEqual({ ok: false, reason: "buyer_missing" });
    const other = await rental(100000);
    const latin = await paperOf(await pay(other, 100000));
    giveOrder(other, await person(shop, { full_name: "Анна" }));
    expect(await again(latin)).toEqual({ ok: false, reason: "unprintable" });
    expect((await papers(order)).map((p) => p.status)).toEqual(["issued"]);
  });

  it("a name too long for a paper: 301, 600 and 601 letters are answered, never an error; 300 are printed", async () => {
    const order = await rental(100000);
    const paper = await paperOf(await pay(order, 100000));
    const read = (await orderBuyer(shop.members.owner.db, shop, order)).data!.paper_to;
    // A customer's name ends at 200 letters today, so the tables' own limit is
    // lifted, in a transaction that is rolled back: the function answers for
    // itself, whatever a later change stores.
    const named = (letters: number) => {
      const request = JSON.stringify({ buyer: { ...(read as object), name: "x".repeat(letters) } });
      const claims = JSON.stringify({ sub: shop.members.owner.id, role: "authenticated" });
      const lines = sqlValue(`
        begin;
        alter table platform.customers drop constraint customers_full_name_check;
        update platform.customers set full_name = repeat('x', ${letters}) where id = '${paper.customer_id}';
        select set_config('request.jwt.claims', '${claims}', true);
        set local role authenticated;
        select 'answer ' || platform.reissue_document('${shop.id}', '${paper.id}', '${request}'::jsonb)::text;
        rollback;`);
      return JSON.parse(lines.split("\n").find((l) => l.startsWith("answer "))!.slice(7));
    };
    for (const letters of [301, 600, 601])
      expect([letters, named(letters)]).toEqual([letters, { ok: false, reason: "too_long" }]);
    expect(named(300)).toMatchObject({ ok: true });
    expect((await papers(order)).map((p) => p.status)).toEqual(["issued"]);
  });

  it("a note follows its invoice, and a deposit's slip is never made again", async () => {
    const order = await rental(150000);
    const invoice = await paperOf(await pay(order, 150000));
    const note = await paperOf(await giveBack(order, 50000));
    const held = taken(
      await asStaff(shop.members.staff.db, "record_deposit", shop, {
        order_id: order, kind: "deposit_in", amount: 300000, method: "cash",
      }),
    ).payment_id;
    await company(order);
    expect(await again(note)).toEqual({
      ok: false, reason: "follows_paper", document_id: invoice.id, code: invoice.code,
    });
    expect(await again(await paperOf(held))).toEqual({ ok: false, reason: "wrong_kind" });
  });

  it("the invoice has the right buyer but its note has another: made again, both alike", async () => {
    const order = await rental(150000);
    await company(order);
    const invoice = await paperOf(await pay(order, 150000));
    await saveBuyer(shop.members.staff.db, shop, order, { name: "Other Example Ltd." });
    await giveBack(order, 50000);
    await company(order);
    const answer = await again(invoice);
    expect(answer.documents.map((d) => d.kind)).toEqual(["TI", "CN"]);
  });

  it("canceled with none in its place (Undo payment, later)", async () => {
    const order = await rental(150000);
    const paper = await paperOf(await pay(order, 150000));
    sqlValue(`update platform.documents set status = 'canceled', canceled_at = now() where id = '${paper.id}';`);
    expect(await again(paper)).toEqual({ ok: false, reason: "canceled" });
  });

  it("owner and manager only; another shop's paper is not there; a request of another shape is 22023", async () => {
    const order = await rental(150000);
    const paper = await paperOf(await pay(order, 150000));
    await company(order);
    for (const role of ["staff", "mechanic", "driver"] as const)
      expect(await again(paper, {}, shop.members[role].db)).toEqual({ ok: false, reason: "not_allowed" });
    const stranger = plain.members.owner.db;
    expect((await reissueWith(stranger, shop, paper.id, { buyer: COMPANY })).data?.reason).toBe("not_allowed");
    expect((await reissueWith(stranger, plain, paper.id, { buyer: COMPANY })).data?.reason).toBe("not_found");
    for (const wrong of [
      {}, { buyer: null }, { buyer: "x" }, { buyer: { nickname: "x" } }, { buyer: { name: 5 } },
      { buyer: {}, reason: 5 }, { buyer: {}, reason: "x".repeat(501) }, { buyer: {}, amount: 5 },
    ])
      expect((await reissueWith(shop.members.owner.db, shop, paper.id, wrong)).error?.code).toBe("22023");
    expect((await papers(order)).map((p) => p.status)).toEqual(["issued"]);
  });

  it("the history of it holds ids and numbers, no detail and no reason", async () => {
    const order = await rental(150000);
    const paper = await paperOf(await pay(order, 150000));
    await company(order);
    await again(paper, { reason: "Typed secret reason" });
    const history = sqlValue(
      `select string_agg(coalesce(before::text, '') || coalesce(after::text, ''), ' ') from platform.audit_events where entity in ('documents', 'order_buyers') and tenant_id = '${shop.id}';`,
    );
    expect(history).toContain('"has_reason": true');
    for (const text of ["secret", COMPANY.name!, COMPANY.tax_id!, "Example Road"])
      expect(history).not.toContain(text);
  });
});

describe("original and copy", () => {
  const paper = async () => {
    const order = await rental(100000);
    return paperOf(await pay(order, 100000));
  };
  const print = async (id: string, role: keyof TestTenant["members"], original = false) => {
    const called = await markPrinted(shop.members[role].db, shop, id, original);
    if (called.error) throw new Error(called.error.message);
    return called.data!;
  };

  it("the first print is the original and is recorded; every later one is a copy; the original again for owner and manager, in the history", async () => {
    const { id, code } = await paper();
    const first = await print(id, "staff");
    expect(first).toMatchObject({ ok: true, print: "original" });
    expect(first.first_printed_at).toBeTruthy();
    for (const role of ["staff", "owner"] as const)
      expect(await print(id, role)).toEqual({ ...first, print: "copy" });
    expect(await print(id, "staff", true)).toEqual({ ok: false, reason: "not_allowed" });
    for (const role of ["owner", "manager"] as const)
      expect(await print(id, role, true)).toEqual({ ...first, print: "original" });
    expect(await print(id, "manager")).toEqual({ ...first, print: "copy" });
    expect(
      sqlValue(`select string_agg(actor::text || ' ' || (after ->> 'code'), ',' order by id) from platform.audit_events where entity = 'documents' and entity_id = '${id}' and action = 'print_original';`),
    ).toBe(`${shop.members.owner.id} ${code},${shop.members.manager.id} ${code}`);
    expect(sqlValue(`select first_printed_by from platform.documents where id = '${id}';`)).toBe(shop.members.staff.id);
    await drawn(id, shop, true);
  });

  it("'the original again' on a paper never printed is its first print", async () => {
    const { id } = await paper();
    expect(await print(id, "owner", true)).toMatchObject({ print: "original" });
    expect(await print(id, "staff")).toMatchObject({ print: "copy" });
    expect(sqlValue(`select count(*) from platform.audit_events where entity_id = '${id}' and action = 'print_original';`)).toBe("0");
  });

  it("a paper made again has an original of its own; the canceled one prints CANCELED and records nothing", async () => {
    const old = await paper();
    await print(old.id, "staff");
    await company(old.order_id);
    const made = await again(old);
    expect(await print(old.id, "owner", true)).toMatchObject({ print: "canceled" });
    expect(await print(made.document_id, "staff")).toMatchObject({ print: "original" });
    const unprinted = await paper();
    await company(unprinted.order_id);
    await again(unprinted);
    expect(await print(unprinted.id, "staff")).toEqual({ ok: true, print: "canceled", first_printed_at: null });
  });

  it("mechanics, drivers and other shops print nothing", async () => {
    const { id } = await paper();
    for (const role of ["mechanic", "driver"] as const)
      expect(await print(id, role)).toEqual({ ok: false, reason: "not_allowed" });
    const stranger = plain.members.owner.db;
    expect((await markPrinted(stranger, shop, id)).data?.reason).toBe("not_allowed");
    expect((await markPrinted(stranger, plain, id)).data?.reason).toBe("not_found");
    expect((await markPrinted(shop.members.staff.db, shop, randomUUID())).data?.reason).toBe("not_found");
    expect(sqlValue(`select first_printed_at is null from platform.documents where id = '${id}';`)).toBe("t");
  });
});
