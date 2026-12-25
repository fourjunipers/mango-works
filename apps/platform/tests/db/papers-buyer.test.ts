/**
 * Papers, part 1.3 (migration 20270101003230; documents-and-emails.md §8):
 * the buyer of an order's papers. Who may save it, what is refused, what the
 * next paper says; "This customer withholds tax"; and when the details are
 * cleared: when the order goes from one customer to another, but not when it
 * gets its first, and never by a merge.
 *
 * Every person and company is made up.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteCustomer, giveOrder } from "./customer-delete";
import { mergeInto, person } from "./customer-merge";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { addCharge, asStaff, makeOrder, taken } from "./ledger";
import {
  BANGKOK,
  buyerRow,
  COMPANY,
  COMPANY_ON_PAPER,
  orderBuyer,
  orderDocuments,
  paperOf,
  papers,
  saveBuyer,
  switchOn,
} from "./papers";

let shop: TestTenant;
let elsewhere: TestTenant;

beforeAll(async () => {
  shop = await createTenant("papers-buyer", BANGKOK);
  elsewhere = await createTenant("papers-buyer-us", {
    country: "US",
    currency: "USD",
    locale: "en-US",
    timezone: "America/New_York",
  });
  await switchOn(shop);
}, 240_000);

afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(elsewhere);
}, 240_000);

const staff = () => shop.members.staff.db;
/** A rental of ฿1,500.00 with VAT inside, for `customer` or for nobody. */
const rental = async (customer?: string) => {
  const order = await makeOrder(shop);
  await addCharge(shop, order, { total: 150000, groups: [[700, 150000]] });
  if (customer) giveOrder(order, customer);
  return order;
};
const pay = async (order: string, amount = 150000) =>
  taken(
    await asStaff(staff(), "record_payment", shop, { order_id: order, amount, method: "cash" }),
  ).payment_id;
const save = async (order: string, buyer: Record<string, unknown>) => {
  const called = await saveBuyer(staff(), shop, order, buyer);
  if (called.error) throw new Error(`${called.error.code} ${called.error.message}`);
  return called.data!;
};
const reason = async (order: string, buyer: Record<string, unknown>) =>
  (await save(order, buyer)).reason;

describe("saving who the papers are made out to", () => {
  it("before the payment: staff save a company, the form reads it back, and the tax invoice carries it", async () => {
    const anna = await person(shop, { full_name: "Anna Example" });
    const order = await rental(anna);
    expect((await orderBuyer(staff(), shop, order)).data).toEqual({
      ok: true,
      customer_id: anna,
      saved: null,
      withholds_tax: false,
      may_withhold: true,
      may_stop_withholding: true,
      paper_to: {
        source: "customer",
        name: "Anna Example",
        address: null,
        tax_id: null,
        branch: null,
      },
    });
    expect(await save(order, COMPANY)).toEqual({
      ok: true,
      withholds_tax: false,
      paper_to: { source: "order", ...COMPANY },
    });
    expect((await orderBuyer(staff(), shop, order)).data).toMatchObject({
      customer_id: anna,
      saved: COMPANY,
      paper_to: { source: "order", ...COMPANY },
    });
    const paper = await paperOf(await pay(order));
    expect(paper.kind).toBe("TI");
    expect(paper.content.buyer).toEqual(COMPANY_ON_PAPER);
    expect(paper.customer_id).toBe(anna);
  });

  it("after a payment: the paper that is made does not change, the next one carries the company", async () => {
    const order = await rental(await person(shop, { full_name: "Bea Example" }));
    const first = await pay(order, 50000);
    expect((await save(order, COMPANY)).ok).toBe(true);
    expect((await paperOf(first)).content.buyer.name).toBe("Bea Example");
    expect((await paperOf(await pay(order, 100000))).content.buyer).toEqual(COMPANY_ON_PAPER);
  });

  it("a key left out leaves what is saved, null or a blank empties it, and with nothing left the row is gone", async () => {
    const order = await rental(await person(shop, { full_name: "Cleo Example" }));
    await save(order, COMPANY);
    expect((await save(order, { branch: "00007" })).paper_to).toMatchObject({
      name: COMPANY.name,
      branch: "00007",
    });
    expect((await save(order, { address: "  \n ", tax_id: null, branch: null })).paper_to).toEqual({
      source: "order",
      name: COMPANY.name,
      address: null,
      tax_id: null,
      branch: null,
    });
    expect((await save(order, { name: null })).paper_to).toMatchObject({
      source: "customer",
      name: "Cleo Example",
    });
    expect(buyerRow(order)).toBe("");
  });

  it("white space around a text goes, a line end stays in an address and becomes a space in a name", async () => {
    const order = await rental();
    expect(
      (await save(order, { name: " Dana\n Example ", address: " 1 Road\nBangkok " })).paper_to,
    ).toMatchObject({ name: "Dana Example", address: "1 Road\nBangkok" });
  });

  it("a tax ID is checked for its form: 13 digits in Thailand, a foreign one with its country, letters and signs, never looked up", async () => {
    const order = await rental();
    const id = async (tax_id: string) => {
      const answer = await save(order, { name: "Example", tax_id });
      return answer.ok ? (answer.paper_to as { tax_id: string }).tax_id : answer.reason;
    };
    expect(await id("0105559000002")).toBe("0105559000002");
    expect(await id("0-1055-59000-00-2")).toBe("0105559000002");
    expect(await id("0105 559 000 002")).toBe("0105559000002");
    expect(await id("US 12-3456789")).toBe("US 12-3456789");
    expect(await id("DE123456789")).toBe("DE123456789");
    for (const wrong of ["010555900000", "01055590000021", "12-3456789", "1234", "AB1", "?", "ABC_12345", "A".repeat(21)])
      expect([wrong, await id(wrong)]).toEqual([wrong, "tax_id_unfit"]);
    // A shop elsewhere has no rule of 13.
    const abroad = await makeOrder(elsewhere);
    const saved = await saveBuyer(elsewhere.members.staff.db, elsewhere, abroad, {
      name: "Example Inc.",
      tax_id: "12-3456789",
    });
    expect(saved.data).toMatchObject({ ok: true, paper_to: { tax_id: "12-3456789" } });
  });

  it("refused: a branch of another form, details without a name, letters no paper prints; nothing is kept", async () => {
    const order = await rental(await person(shop, { full_name: "Edda Example" }));
    expect(await reason(order, { name: "Example", branch: "7" })).toBe("branch_unfit");
    expect(await reason(order, { name: "Example", branch: "Head office" })).toBe("branch_unfit");
    for (const one of [{ address: "1 Road" }, { tax_id: "0105559000002" }, { branch: "head_office" }])
      expect(await reason(order, one)).toBe("name_missing");
    expect(await save(order, { name: "Анна" })).toEqual({
      ok: false,
      reason: "unprintable",
      field: "name",
    });
    expect(await save(order, { name: "Example", address: "東京" })).toMatchObject({
      reason: "unprintable",
      field: "address",
    });
    expect(buyerRow(order)).toBe("");
    // Thai prints.
    expect((await save(order, { name: "บริษัท ตัวอย่าง จำกัด" })).ok).toBe(true);
  });

  it("a request of another shape is an error, 22023", async () => {
    const order = await rental();
    for (const wrong of [
      { nickname: "x" },
      { name: 5 },
      { withholds_tax: "yes" },
      { withholds_tax: null },
      { customer_id: "nobody" },
      { name: "x".repeat(201) },
      { address: "x".repeat(501) },
      { tax_id: "1".repeat(41) },
      { branch: "1".repeat(61) },
    ])
      expect((await saveBuyer(staff(), shop, order, wrong)).error?.code).toBe("22023");
    // The customer the form showed must be there.
    const { error } = await staff().rpc(
      "save_order_buyer" as never,
      { p_tenant_id: shop.id, p_order_id: order, p_buyer: { name: "x" } } as never,
    );
    expect((error as { code?: string } | null)?.code).toBe("22023");
  });

  it("owner, manager and staff may; a mechanic, a driver and another shop may not, and the server saves for nobody", async () => {
    const order = await rental();
    for (const role of ["owner", "manager", "staff"] as const) {
      expect((await saveBuyer(shop.members[role].db, shop, order, COMPANY)).data?.ok).toBe(true);
      expect((await orderBuyer(shop.members[role].db, shop, order)).data?.ok).toBe(true);
    }
    for (const role of ["mechanic", "driver"] as const) {
      expect((await saveBuyer(shop.members[role].db, shop, order, COMPANY)).data?.reason).toBe("not_allowed");
      expect((await orderBuyer(shop.members[role].db, shop, order)).data).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    }
    const stranger = elsewhere.members.owner.db;
    expect((await saveBuyer(stranger, shop, order, COMPANY)).data?.reason).toBe("not_allowed");
    expect((await orderBuyer(stranger, shop, order)).data?.reason).toBe("not_allowed");
    // This shop's order under the stranger's own shop: not there.
    const crossed = await saveBuyer(stranger, elsewhere, order, COMPANY);
    expect(crossed.data?.reason).toBe("not_found");
    expect((await orderBuyer(stranger, elsewhere, order)).data?.reason).toBe("not_found");
    expect((await orderBuyer(staff(), shop, randomUUID())).data?.reason).toBe("not_found");
  });

  it("the form showed another customer than the order has now: refused, nothing written", async () => {
    const [anna, ben] = [await person(shop), await person(shop)];
    const order = await rental(anna);
    giveOrder(order, ben);
    expect(await reason(order, { ...COMPANY, customer_id: anna })).toBe("customer_changed");
    expect(await reason(order, { ...COMPANY, customer_id: null })).toBe("customer_changed");
    expect(buyerRow(order)).toBe("");
  });

  it("the history of the buyer holds ids only: no name, address, tax ID or branch", async () => {
    const order = await rental(await person(shop, { full_name: "Finn Example" }));
    await save(order, COMPANY);
    await save(order, { name: "Second Example Ltd." });
    await save(order, { name: null, address: null, tax_id: null, branch: null });
    const history = sqlValue(
      `select string_agg(action || coalesce(before::text, '') || coalesce(after::text, ''), ' ') from platform.audit_events where entity = 'order_buyers' and entity_id = '${order}';`,
    );
    expect(history).toContain("insert");
    expect(history).toContain("delete");
    for (const text of ["Example", "Road", COMPANY.tax_id!, "head_office"])
      expect(history).not.toContain(text);
  });
});

describe('"This customer withholds tax"', () => {
  it("ticked before the payment: no paper, and the order says why; once money was taken it stays", async () => {
    const order = await rental();
    expect(await save(order, { ...COMPANY, withholds_tax: true })).toMatchObject({
      ok: true,
      withholds_tax: true,
    });
    // Still to be taken back: no money yet.
    expect((await save(order, { withholds_tax: false })).ok).toBe(true);
    expect((await save(order, { withholds_tax: true })).ok).toBe(true);
    await pay(order);
    expect(await papers(order)).toEqual([]);
    const seen = await orderDocuments(staff(), shop, order);
    expect(seen.no_papers).toBe("withholds_tax");
    expect(seen.payments!.map((p) => p.paper)).toEqual(["withholds_tax"]);
    expect(await reason(order, { withholds_tax: false })).toBe("money_taken");
    expect((await orderBuyer(staff(), shop, order)).data).toMatchObject({
      withholds_tax: true,
      may_stop_withholding: false,
    });
    // The rest can still be saved, and emptied: the tick keeps the row.
    expect((await save(order, { name: null, address: null, tax_id: null, branch: null })).ok).toBe(true);
    expect(buyerRow(order)).toBe("-|-|-|-|t|-");
    expect(await papers(order)).toEqual([]);
  });

  it("refused once the order has a paper, a deposit's slip too", async () => {
    const paid = await rental();
    await pay(paid);
    expect(await reason(paid, { withholds_tax: true })).toBe("has_papers");
    expect((await orderBuyer(staff(), shop, paid)).data).toMatchObject({ may_withhold: false });
    const held = await rental();
    taken(
      await asStaff(staff(), "record_deposit", shop, {
        order_id: held, kind: "deposit_in", amount: 300000, method: "cash",
      }),
    );
    expect(await reason(held, { withholds_tax: true })).toBe("has_papers");
  });

  it("refused once money was taken, papers or not: a payment whose paper is missing", async () => {
    // A name in letters no paper prints: the payment stays, the paper is missing.
    const order = await rental(await person(shop, { full_name: "Анна" }));
    await pay(order);
    expect(await papers(order)).toEqual([]);
    expect((await orderBuyer(staff(), shop, order)).data).toMatchObject({
      withholds_tax: false,
      may_withhold: false,
      may_stop_withholding: false,
    });
    expect(await reason(order, { ...COMPANY, withholds_tax: true })).toBe("money_taken");
    expect(buyerRow(order)).toBe("");
    // The details alone can still be saved.
    expect((await save(order, { ...COMPANY, withholds_tax: false })).ok).toBe(true);
  });
});

describe("another customer on the order clears the buyer; its first customer and a merge don't", () => {
  it("Anna's company is gone when the order goes to Ben, and Ben's tax invoice carries Ben", async () => {
    const [anna, ben] = [await person(shop), await person(shop, { full_name: "Ben Example" })];
    const order = await rental(anna);
    await save(order, COMPANY);
    giveOrder(order, ben);
    expect(buyerRow(order)).toBe("");
    expect((await paperOf(await pay(order))).content.buyer).toMatchObject({
      name: "Ben Example",
      address: null,
      tax_id: null,
      branch: null,
    });
  });

  it("through the order's own function: a draft saved with another customer is cleared; one that gets its first keeps the details, under that customer's id", async () => {
    const [anna, ben] = [await person(shop), await person(shop)];
    const change = async (order: string, customer: string) => {
      const { data, error } = await staff().rpc(
        "save_order" as never,
        { p_tenant_id: shop.id, p_order_id: order, p_request: { customer_id: customer } } as never,
      );
      if (error) throw new Error(error.message);
      expect(data).toMatchObject({ ok: true });
    };
    const first = await rental(anna);
    await save(first, COMPANY);
    await change(first, ben);
    expect(buyerRow(first)).toBe("");
    const second = await rental();
    await save(second, COMPANY);
    await change(second, anna);
    expect(buyerRow(second)).toBe(
      [COMPANY.name, COMPANY.address, COMPANY.tax_id, COMPANY.branch, "f", anna].join("|"),
    );
    expect((await orderBuyer(staff(), shop, second)).data).toMatchObject({
      customer_id: anna,
      saved: COMPANY,
      paper_to: { source: "order", ...COMPANY },
    });
    // They are Anna's now: the next customer doesn't get them.
    await change(second, ben);
    expect(buyerRow(second)).toBe("");
  });

  it("the first customer: the tax invoice carries the company, 'withholds tax' stays ticked, and the details go when that customer is deleted", async () => {
    const [anna, bea] = [await person(shop), await person(shop)];
    const order = await rental();
    await save(order, COMPANY);
    giveOrder(order, anna);
    const paper = await paperOf(await pay(order));
    expect(paper.content.buyer).toEqual(COMPANY_ON_PAPER);
    expect(paper.customer_id).toBe(anna);

    const ticked = await rental();
    await save(ticked, { ...COMPANY, withholds_tax: true });
    giveOrder(ticked, bea);
    expect(buyerRow(ticked)).toBe(
      [COMPANY.name, COMPANY.address, COMPANY.tax_id, COMPANY.branch, "t", bea].join("|"),
    );

    sqlValue(`update platform.orders set status = 'archived', archived_at = now() where id = '${order}';`);
    expect(await deleteCustomer(shop, anna)).toMatchObject({ ok: true });
    expect(buyerRow(order)).toBe("");
  });

  it("the customer is taken off the order: cleared; the same customer written again, or away and back in one step: kept", async () => {
    const [anna, ben] = [await person(shop), await person(shop)];
    const order = await rental(anna);
    await save(order, COMPANY);
    giveOrder(order, anna);
    sqlValue(`begin;
      update platform.orders set customer_id = '${ben}' where id = '${order}';
      update platform.orders set customer_id = '${anna}' where id = '${order}';
      commit;`);
    expect(buyerRow(order)).toContain(COMPANY.name!);
    sqlValue(`update platform.orders set customer_id = null where id = '${order}';`);
    expect(buyerRow(order)).toBe("");
  });

  it("merged, twice over: the details stay and are printed", async () => {
    const [a, b, c] = [await person(shop), await person(shop), await person(shop)];
    const order = await rental(a);
    await save(order, COMPANY);
    expect((await mergeInto(shop, b, a)).ok).toBe(true);
    expect((await mergeInto(shop, c, b)).ok).toBe(true);
    expect(buyerRow(order)).toBe(
      [COMPANY.name, COMPANY.address, COMPANY.tax_id, COMPANY.branch, "f", a].join("|"),
    );
    expect((await paperOf(await pay(order))).content.buyer).toEqual(COMPANY_ON_PAPER);
    // And to another after that: cleared.
    giveOrder(order, await person(shop));
    expect(buyerRow(order)).toBe("");
  });

  it("'withholds tax' stays when money was taken, without the details, and goes when none was", async () => {
    const ben = await person(shop);
    const paid = await rental(await person(shop));
    await save(paid, { ...COMPANY, withholds_tax: true });
    await pay(paid);
    giveOrder(paid, ben);
    expect(buyerRow(paid)).toBe(`-|-|-|-|t|${ben}`);
    const seen = await orderDocuments(staff(), shop, paid);
    expect(seen.payments!.map((p) => p.paper)).toEqual(["withholds_tax"]);

    const unpaid = await rental(await person(shop));
    await save(unpaid, { ...COMPANY, withholds_tax: true });
    giveOrder(unpaid, ben);
    expect(buyerRow(unpaid)).toBe("");
  });

  it("nobody writes the buyer's table directly", async () => {
    const order = await rental();
    const { error } = await shop.members.owner.db
      .from("order_buyers" as never)
      .insert({ tenant_id: shop.id, order_id: order, name: "x" } as never);
    expect((error as { code?: string } | null)?.code).toBe("42501");
  });
});
