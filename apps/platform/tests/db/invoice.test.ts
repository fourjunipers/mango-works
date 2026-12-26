/**
 * The invoice (documents-and-emails.md, part 2.4; migration 20270101003820):
 * a bill for what is open on an order now. It equals the order's own money,
 * is never changed, and the order says when it no longer fits.
 *
 * Amounts are satang; the shop is in Bangkok.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parsePaper } from "../../lib/papers/check";
import { drawPaper } from "../../lib/papers/draw";
import { deleteCustomer, giveBackDeposit, giveOrder, takeDeposit } from "./customer-delete";
import { mergeInto, person } from "./customer-merge";
import { createTenant, deleteTenant, serviceClient, sql, sqlValue, type TestTenant } from "./helpers";
import { billed, invoices, issueInvoice, orderInvoices, orderSummary, shown } from "./invoices";
import { addCharge, asStaff, type ChargeInput, makeOrder, money, setChargeStatus, taken } from "./ledger";
import {
  BANGKOK, brokenChecks, COMPANY, COMPANY_ON_PAPER, makeMissing, nextNumber, orderBuyer,
  orderDocuments, papers, papersList, saveBuyer, saveFooter, shopPapers, switchOn,
} from "./papers";

let shop: TestTenant;
let other: TestTenant;
let off: TestTenant;

beforeAll(async () => {
  [shop, other, off] = await Promise.all([
    createTenant("invoice", BANGKOK), createTenant("invoice-b", BANGKOK), createTenant("invoice-off", BANGKOK),
  ]);
  await switchOn(shop);
  await switchOn(other);
}, 240_000);
afterAll(async () => {
  if (shop) expect(brokenChecks(shop)).toEqual([]);
  for (const tenant of [shop, other, off]) await deleteTenant(tenant);
}, 240_000);

const staff = () => shop.members.staff.db;
const VAT7 = (total: number): ChargeInput => ({ total, groups: [[700, total]] });
/** An order of a new customer with these charges. */
async function order(charges: ChargeInput[], status = "booked", tenant = shop) {
  const id = await makeOrder(tenant, status);
  giveOrder(id, await person(tenant, { full_name: "Anna Example" }));
  for (const charge of charges) await addCharge(tenant, id, charge);
  return id;
}
const pay = async (id: string, amount: number, tenant = shop) =>
  taken(await asStaff(tenant.members.staff.db, "record_payment", tenant, { order_id: id, amount, method: "cash" }));
const today = (zone = "Asia/Bangkok") => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
const year = () => Number(today().slice(0, 4));
const states = async (id: string) => (await shown(staff(), shop, id)).invoices.map((i) => i.state);

/** The paper as the app reads it passes the drawing's check, and is drawn. */
async function drawn(documentId: string, tenant = shop) {
  const { data } = await tenant.members.staff.db.rpc("document_view" as never, {
    p_tenant_id: tenant.id, p_document_id: documentId,
  } as never);
  const read = (data as unknown as { paper: unknown }).paper;
  const paper = parsePaper(read);
  expect((await drawPaper(read, { test: true, copy: false })).length).toBeGreaterThan(2_000);
  return paper;
}

describe("one invoice worked out by hand", () => {
  // Rental 1,500.00 and a helmet 300.00 with 7% VAT in them, delivery 200.00
  // without: 2,000.00. Paid 500.00: 1,500.00 open. Deposit asked 3,000.00,
  // 1,000.00 of it taken: 2,000.00 to pay, 1,000.00 held.
  it("lists what the order costs, what is paid, what is open, until when, and the deposit apart", async () => {
    const id = await order([
      { ...VAT7(150000), deposit: 300000, due_at: "2035-03-01T18:00:00Z" },
      { ...VAT7(30000), kind: "addition" },
      { total: 20000, kind: "addition" },
    ]);
    await pay(id, 50000);
    await takeDeposit(shop, id, 100000);
    const inv = await billed(staff(), shop, id);
    expect(inv).toMatchObject({
      kind: "INV", code: `INV-${year()}-${String(inv.number).padStart(5, "0")}`, doc_date: today(), total: 150000,
      currency: "THB", status: "issued", payment_id: null, created_by: shop.members.staff.id,
    });
    const { content } = inv;
    expect(content.lines.map((l) => l.amount)).toEqual([150000, 30000, 20000]);
    expect(content.rate_groups).toEqual([
      { rate_bp: 700, gross: 180000, net: 168224, vat: 11776 },
      { rate_bp: null, gross: 20000, net: 20000, vat: 0 },
    ]);
    const [ti] = (await papers(id)).filter((p) => p.kind === "TI");
    expect(content.bill).toMatchObject({
      order_total: 200000, paid: 50000, due: 150000, credit: 0,
      deposit: { held: 100000, due: 200000 },
      papers: [{ number: ti!.code, date: ti!.doc_date, total: 50000 }],
    });
    // The 500.00 paid the helmet and the delivery, which were due at once: the
    // rental is what is open, and its day is the shop's (01:00 on 2 March).
    expect(content.bill.due_on).toBe("2035-03-02");
    expect(content.payment).toBeNull();
    expect((await drawn(inv.id)).total).toBe(150000);
  });
  it("is due by the oldest charge still open; one with no day was due when it was made", async () => {
    const id = await order([{ ...VAT7(150000), due_at: "2035-03-01T03:00:00Z" }, VAT7(30000)]);
    expect((await billed(staff(), shop, id)).content.bill.due_on).toBe(today());
  });
});

describe("it equals the order's own money", () => {
  const cases: [string, () => Promise<string>][] = [
    ["nothing paid", () => order([VAT7(150000)])],
    ["a credit on it", () => order([VAT7(150000), { kind: "difference", total: -50000, groups: [[700, -50000]] }])],
    ["several rates and none", () => order([VAT7(9999), { total: 3333, groups: [[1000, 1111]] }, { total: 1, groups: [[700, 1]] }])],
    ["a voided charge left out", async () => {
      const id = await order([VAT7(150000)]);
      await setChargeStatus(await addCharge(shop, id, VAT7(70000)), "void");
      return id;
    }],
    ["a refund that opened it again", async () => {
      const id = await order([VAT7(150000)]);
      await pay(id, 150000);
      taken(await asStaff(shop.members.owner.db, "record_refund", shop, { order_id: id, amount: 50000, method: "cash" }));
      return id;
    }],
    ["part of the deposit kept, the rest back", async () => {
      const id = await order([VAT7(150000)]);
      const slip = await takeDeposit(shop, id, 100000);
      taken(await asStaff(shop.members.owner.db, "record_deposit", shop, {
        order_id: id, kind: "deposit_capture", deposit_source_id: slip, amount: 40000,
      }));
      await giveBackDeposit(shop, id, slip, 60000);
      return id;
    }],
    ["forty charges of an odd satang", () => order(Array.from({ length: 40 }, () => VAT7(107)))],
    ["an archived order with money open", () => order([VAT7(150000)], "archived")],
  ];
  it.each(cases)("%s", async (_, make) => {
    const id = await make();
    const now = await money(shop, id);
    const inv = await billed(staff(), shop, id);
    const { bill, lines } = inv.content;
    expect(inv.total).toBe(now.open - now.credit);
    expect(bill.due).toBe(now.balance);
    expect(bill.paid).toBe(now.paid);
    expect(bill.order_total).toBe(now.charges.filter((c) => c.status !== "void").reduce((a, c) => a + c.total, 0));
    expect(lines.reduce((a, l) => a + l.amount, 0)).toBe(bill.order_total);
    await drawn(inv.id);
  });
  it("names a credit note with a minus", async () => {
    const id = await order([VAT7(150000)]);
    await pay(id, 150000);
    taken(await asStaff(shop.members.owner.db, "record_refund", shop, { order_id: id, amount: 50000, method: "cash" }));
    expect((await billed(staff(), shop, id)).content.bill.papers.map((p) => p.total)).toEqual([150000, -50000]);
  });
});

describe("the order changed afterwards", () => {
  it("fits, then says so when something is added, and a new one can be made; none is changed", async () => {
    const id = await order([VAT7(150000)]);
    const first = await billed(staff(), shop, id);
    expect(await shown(staff(), shop, id)).toMatchObject({
      ok: true, on: true, may_make: false, why_not: "same",
      invoices: [{ document_id: first.id, code: first.code, total: 150000, currency: "THB", state: "current" }],
    });
    await addCharge(shop, id, { ...VAT7(30000), kind: "addition" });
    expect(await shown(staff(), shop, id)).toMatchObject({ may_make: true, why_not: null, invoices: [{ state: "changed" }] });
    const second = await billed(staff(), shop, id);
    expect(second.number).toBe(first.number + 1);
    expect(second.total).toBe(180000);
    expect((await shown(staff(), shop, id)).invoices.map((i) => [i.code, i.state])).toEqual([
      [second.code, "current"], [first.code, "replaced"],
    ]);
    expect((await invoices(id))[0]).toEqual(first);
  });
  it("a part payment changes it; paid in full, nothing is open", async () => {
    const id = await order([VAT7(150000)]);
    await billed(staff(), shop, id);
    await pay(id, 50000);
    expect(await states(id)).toEqual(["changed"]);
    await pay(id, 100000);
    expect(await shown(staff(), shop, id)).toMatchObject({
      may_make: false, why_not: "nothing_open", invoices: [{ state: "settled" }],
    });
  });
  it("a deposit taken since, and a buyer's new address, change it too", async () => {
    const id = await order([VAT7(150000)]);
    await billed(staff(), shop, id);
    await takeDeposit(shop, id, 100000);
    expect(await states(id)).toEqual(["changed"]);
    await billed(staff(), shop, id);
    expect((await saveBuyer(staff(), shop, id, COMPANY)).data?.ok).toBe(true);
    expect(await states(id)).toEqual(["changed", "replaced"]);
    expect((await billed(staff(), shop, id)).content.buyer).toEqual(COMPANY_ON_PAPER);
  });
  it("the shop's own new address is no change of the order, but a new one can be made", async () => {
    const own = await createTenant("invoice-seller", BANGKOK);
    try {
      await switchOn(own);
      const id = await order([VAT7(150000)], "booked", own);
      await billed(own.members.staff.db, own, id);
      sqlValue(`update platform.document_settings set address = '100 New Road, Bangkok' where tenant_id = '${own.id}';`);
      expect(await shown(own.members.staff.db, own, id)).toMatchObject({ may_make: true, invoices: [{ state: "current" }] });
      const second = await billed(own.members.staff.db, own, id);
      expect(second.content.seller.address).toBe("100 New Road, Bangkok");
    } finally {
      await deleteTenant(own);
    }
  });
  it("pressed again with nothing changed, it is the same invoice", async () => {
    const id = await order([VAT7(150000)]);
    const first = await billed(staff(), shop, id);
    const again = await issueInvoice(shop.members.owner.db, shop, id);
    expect(again.data).toMatchObject({ ok: true, repeat: true, document_id: first.id, code: first.code });
    expect(await invoices(id)).toHaveLength(1);
  });
});

describe("no invoice", () => {
  const refused = async (id: string, reason: string, tenant = shop, db = tenant.members.staff.db) => {
    const before = nextNumber(tenant, "INV", year());
    expect((await issueInvoice(db, tenant, id)).data).toMatchObject({ ok: false, reason });
    expect(await invoices(id)).toEqual([]);
    // A refusal takes no number.
    expect(nextNumber(tenant, "INV", year())).toBe(before);
  };
  it("nothing is open", async () => {
    const id = await order([VAT7(150000)]);
    await pay(id, 150000);
    await refused(id, "nothing_open");
    await refused(await order([]), "nothing_open");
  });
  it("only the deposit is to pay: a deposit is no sale", async () =>
    refused(await order([{ total: 0, deposit: 300000 }]), "nothing_open"));
  it("a draft", async () => refused(await order([VAT7(150000)], "draft"), "order_draft"));
  it("a hold that ran out; one that still runs gets its bill", async () => {
    const id = await order([VAT7(150000)]);
    sqlValue(`update platform.orders set status = 'new', hold_expires_at = now() - interval '1 minute' where id = '${id}';`);
    await refused(id, "hold_expired");
    sqlValue(`update platform.orders set hold_expires_at = now() + interval '1 hour' where id = '${id}';`);
    expect((await billed(staff(), shop, id)).total).toBe(150000);
  });
  it("nobody to make it out to", async () => {
    const id = await makeOrder(shop);
    await addCharge(shop, id, VAT7(150000));
    await refused(id, "customer_needed");
    expect((await saveBuyer(staff(), shop, id, COMPANY)).data?.ok).toBe(true);
    expect((await billed(staff(), shop, id)).content.buyer.name).toBe(COMPANY.name);
  });
  it("Moto Mangos' own order", async () => {
    const id = await order([VAT7(150000)]);
    sql(`update platform.orders set channel = 'marketplace' where id = '${id}';`);
    await refused(id, "marketplace");
  });
  it("papers are off", async () => refused(await order([VAT7(150000)], "booked", off), "papers_off", off));
  it("VAT on the order of a shop that is not registered for it", async () => {
    const own = await createTenant("invoice-novat", BANGKOK);
    try {
      await switchOn(own, { registered: false });
      const id = await order([VAT7(150000)], "booked", own);
      const { data } = await issueInvoice(own.members.staff.db, own, id);
      expect(data).toMatchObject({ ok: false, reason: "paper_failed", why: "paper_vat_unregistered" });
      const plain = await order([{ total: 150000 }], "booked", own);
      expect((await billed(own.members.staff.db, own, plain)).total).toBe(150000);
    } finally {
      await deleteTenant(own);
    }
  });
  it("mechanics, drivers and another shop: nothing made, nothing read", async () => {
    const id = await order([VAT7(150000)]);
    await billed(staff(), shop, id);
    const people = [shop.members.mechanic.db, shop.members.driver.db, other.members.owner.db];
    for (const db of people)
      for (const fn of [issueInvoice, orderInvoices, orderSummary])
        expect((await fn(db, shop, id)).data).toEqual({ ok: false, reason: "not_allowed" });
    // Another shop's own door, this shop's order.
    for (const fn of [issueInvoice, orderInvoices, orderSummary])
      expect((await fn(other.members.owner.db, other, id)).data).toEqual({ ok: false, reason: "not_found" });
    expect(await invoices(id)).toHaveLength(1);
  });
  it("owner, manager and staff may", async () => {
    for (const who of ["owner", "manager", "staff"] as const)
      expect((await billed(shop.members[who].db, shop, await order([VAT7(150000)]))).created_by).toBe(shop.members[who].id);
  });
});

describe("it is no paper of the money's", () => {
  it("is in no figure, no payment is missing a paper for it, and it can't be made again as a tax paper", async () => {
    const id = await order([VAT7(150000)]);
    const inv = await billed(staff(), shop, id);
    const read = await orderDocuments(staff(), shop, id);
    expect(read.payments).toEqual([]);
    const { data } = await shop.members.owner.db.rpc("reissue_document" as never, {
      p_tenant_id: shop.id, p_document_id: inv.id, p_request: { buyer: {} },
    } as never);
    expect((data as unknown as { ok?: boolean } | null)?.ok ?? false).toBe(false);
    const list = await papersList(shop.members.manager.db, shop, { kind: "INV" });
    expect(list.documents?.map((d) => d.code)).toContain(inv.code);
  });
  it("a company that withholds tax can be sent a bill first, and be marked afterwards", async () => {
    const id = await order([VAT7(150000)]);
    expect((await saveBuyer(staff(), shop, id, COMPANY)).data?.ok).toBe(true);
    await billed(staff(), shop, id);
    expect((await orderBuyer(staff(), shop, id)).data).toMatchObject({ may_withhold: true });
    expect((await saveBuyer(staff(), shop, id, { withholds_tax: true })).data).toMatchObject({ ok: true, withholds_tax: true });
    // The mark is on no bill, and a marked order still gets one.
    await addCharge(shop, id, VAT7(10000));
    expect((await billed(staff(), shop, id)).total).toBe(160000);
  });
  it("a paper of money still stops the mark", async () => {
    const id = await order([VAT7(150000)]);
    await pay(id, 50000);
    expect((await orderBuyer(staff(), shop, id)).data).toMatchObject({ may_withhold: false });
    expect((await saveBuyer(staff(), shop, id, { withholds_tax: true })).data).toMatchObject({ ok: false, reason: "has_papers" });
  });
});

describe("the footer", () => {
  it("is on it, but not one that names a receipt or a tax invoice", async () => {
    const own = await createTenant("invoice-footer", BANGKOK);
    try {
      await switchOn(own);
      const footers: [string, boolean][] = [
        ["Tax\nInvoice on request", false],
        ["Thank you!", true], ["Keep this RECEIPT.", false], ["ใบเสร็จรับเงินฉบับนี้", false],
        ["Your tax  invoice is valid.", false], ["ใบกำกับภาษีฉบับนี้", false],
      ];
      for (const [footer, stays] of footers) {
        expect((await saveFooter(own, footer)).marked).toBeTruthy();
        const id = await order([VAT7(150000)], "booked", own);
        const inv = await billed(own.members.staff.db, own, id);
        expect(inv.content.seller.footer, footer).toBe(stays ? footer : null);
        await drawn(inv.id, own);
      }
    } finally {
      await deleteTenant(own);
    }
  });
});

describe("Delete customer and a merge (the plan's section 8)", () => {
  const archive = (id: string) =>
    sqlValue(`update platform.orders set status = 'archived', archived_at = now() where id = '${id}';`);
  /** An invoice to a company, then paid; the order is over. */
  async function done(customer: string) {
    const id = await makeOrder(shop);
    giveOrder(id, customer);
    await addCharge(shop, id, VAT7(150000));
    expect((await saveBuyer(staff(), shop, id, COMPANY)).data?.ok).toBe(true);
    const inv = await billed(staff(), shop, id);
    await pay(id, 150000);
    archive(id);
    return { id, inv };
  }
  const checkErased = async (id: string, inv: Awaited<ReturnType<typeof billed>>) => {
    const [is] = await invoices(id);
    expect(is!.erased_at).not.toBeNull();
    expect(is!.content).toEqual({
      ...inv.content,
      buyer: { ...inv.content.buyer, address: null, tax_id: null, branch: null, passport_encrypted: null },
    });
    expect(is!.total).toBe(inv.total);
    await drawn(inv.id);
  };
  it("a delete takes the address and the tax ID, the name stays", async () => {
    const customer = await person(shop);
    const { id, inv } = await done(customer);
    expect(await deleteCustomer(shop, customer)).toMatchObject({ ok: true });
    await checkErased(id, inv);
    expect(await shown(staff(), shop, id)).toMatchObject({ may_make: false, invoices: [{ state: "settled" }] });
  });
  it("a merge leaves it as it was made; a delete of the kept customer takes its details", async () => {
    const [keep, merge] = [await person(shop), await person(shop)];
    const { id, inv } = await done(merge);
    expect(await mergeInto(shop, keep, merge)).toMatchObject({ ok: true });
    expect((await invoices(id))[0]).toEqual(inv);
    expect(await deleteCustomer(shop, keep)).toMatchObject({ ok: true });
    await checkErased(id, inv);
  });
});

describe("the order summary", () => {
  it("names both papers of two part payments, and has no number and is not stored", async () => {
    const id = await order([VAT7(150000)]);
    await pay(id, 50000);
    await pay(id, 100000);
    const made = await papers(id);
    const { data } = await orderSummary(staff(), shop, id);
    expect(data).toMatchObject({ ok: true });
    const paper = parsePaper((data as unknown as { paper: unknown }).paper);
    expect(paper).toMatchObject({ kind: "order_summary", number: null, total: 150000 });
    expect(paper.content.bill).toMatchObject({ order_total: 150000, paid: 150000, due: 0, credit: 0, due_on: null });
    expect(paper.content.bill!.papers.map((p) => p.number).sort()).toEqual(made.map((p) => p.code).sort());
    await drawPaper(paper, { test: true, copy: false });
    expect(await papers(id)).toEqual(made);
  });
  it("none of a draft, of an order that costs nothing, or while papers are off", async () => {
    for (const [id, reason, tenant] of [
      [await order([VAT7(150000)], "draft"), "order_draft", shop],
      [await order([]), "nothing_on_it", shop],
      [await order([VAT7(150000)], "booked", off), "papers_off", off],
    ] as const)
      expect((await orderSummary(tenant.members.staff.db, tenant, id)).data).toEqual({ ok: false, reason });
  });
});

it("another shop's invoices are never read from the table", async () => {
  const id = await order([VAT7(150000)]);
  await billed(staff(), shop, id);
  const { data } = await other.members.owner.db.from("documents" as never).select("id").eq("tenant_id", shop.id);
  expect(data ?? []).toEqual([]);
  expect((await shopPapers(shop)).some((p) => p.kind === "INV")).toBe(true);
  expect((await serviceClient().from("documents" as never).select("id").eq("order_id", id)).data).toHaveLength(1);
  expect(await makeMissing(staff(), shop, id)).toMatchObject({ data: { ok: false } });
});
