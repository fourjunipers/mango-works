/**
 * "Credit card": a payment taken on the bank's terminal on the counter, and
 * its refund (migration 20270101003700; card-payments.md, chapter 15).
 *
 * A way of its own, `terminal`. Not `card`, which stays what a provider has
 * confirmed and what staff can't record. Three rules, all in the database:
 *   - no deposit is ever `terminal`;
 *   - a refund by `terminal` names one payment;
 *   - that payment was taken by `terminal`.
 * It is not cash: no figure of the drawer has it.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parsePaper } from "../../lib/papers/check";
import { drawPaper } from "../../lib/papers/draw";
import {
  closeRequest,
  middayZone,
  thb,
  type CloseAnswer,
  type Preview,
} from "./cash-clock";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  type TestTenant,
} from "./helpers";
import {
  addCharge,
  asStaff,
  ledger,
  makeOrder,
  money,
  payments,
  serverPays,
  taken,
} from "./ledger";
import { figures, paperOf, papersOf, switchOn } from "./papers";
import { dates, rowsOf, summary, summed } from "./sales";

const PLACE = {
  country: "TH",
  currency: "THB",
  locale: "th-TH",
  timezone: middayZone(),
};
const TAXED = (baht: number) => ({
  total: thb(baht),
  groups: [[700, thb(baht)] as [number, number]],
});

let shop: TestTenant;
let trace: TestTenant;

beforeAll(async () => {
  shop = await createTenant("credit-card", PLACE);
  trace = await createTenant("credit-card-trace", PLACE);
}, 120_000);
afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(trace);
}, 120_000);

const staffDb = (tenant = shop) => tenant.members.staff.db;
const ownerDb = (tenant = shop) => tenant.members.owner.db;

/** Staff at the counter. */
const pays = (order: string, baht: number, method: string, tenant = shop) =>
  asStaff(staffDb(tenant), "record_payment", tenant, {
    order_id: order,
    amount: thb(baht),
    method,
  });
const refunds = (
  order: string,
  baht: number,
  more: Record<string, unknown>,
  tenant = shop,
) =>
  asStaff(ownerDb(tenant), "record_refund", tenant, {
    order_id: order,
    amount: thb(baht),
    ...more,
  });
const refused = { code: "22023", message: "invalid_request" };

/** An order over 1,000 baht, paid that way, with 300 of credit. */
async function withCredit(method: string) {
  const order = await makeOrder(shop);
  await addCharge(shop, order, TAXED(1000));
  const paid =
    method === "card"
      ? await serverPays(shop, order, thb(1000), { method })
      : taken(await pays(order, 1000, method));
  await addCharge(shop, order, { kind: "difference", ...TAXED(-300) });
  return { order, paid: paid.payment_id };
}
const refundRows = async (order: string) =>
  (await payments(order))
    .filter((p) => p.kind === "refund")
    .map((p) => [p.method, p.amount, p.refunds_payment_id]);

describe("taking a payment", () => {
  it("staff record one by terminal; it pays the charge as cash does", async () => {
    const order = await makeOrder(shop);
    await addCharge(shop, order, TAXED(3600));
    expect((await pays(order, 3600, "terminal")).data).toMatchObject({
      ok: true,
      kind: "payment",
      amount: thb(3600),
      placed: thb(3600),
      balance: 0,
    });
    expect((await payments(order)).map((p) => [p.kind, p.method, p.source])).toEqual([
      ["payment", "terminal", "staff"],
    ]);
  });

  it("more than is open is refused, as by any way", async () => {
    const order = await makeOrder(shop);
    await addCharge(shop, order, TAXED(100));
    expect((await pays(order, 101, "terminal")).data).toMatchObject({
      ok: false,
      reason: "overpayment",
      open: thb(100),
    });
  });

  it.each(["card", "promptpay", "deposit", "gold"])(
    "staff still can't record one by %s",
    async (method) => {
      const order = await makeOrder(shop);
      await addCharge(shop, order, TAXED(100));
      expect((await pays(order, 100, method)).error).toMatchObject(refused);
      expect(await payments(order)).toEqual([]);
    },
  );
});

describe("giving it back", () => {
  it("on the terminal, naming its payment", async () => {
    const { order, paid } = await withCredit("terminal");
    taken(await refunds(order, 300, { method: "terminal", payment_id: paid }));
    expect(await refundRows(order)).toEqual([["terminal", thb(300), paid]]);
    expect((await money(shop, order)).credit).toBe(0);
  });

  it("in cash is still possible", async () => {
    const { order, paid } = await withCredit("terminal");
    taken(await refunds(order, 300, { method: "cash" }));
    expect(await refundRows(order)).toEqual([["cash", thb(300), paid]]);
  });

  it("on the terminal without a payment named: refused, nothing written", async () => {
    const { order } = await withCredit("terminal");
    expect((await refunds(order, 300, { method: "terminal" })).error).toMatchObject(refused);
    expect(await refundRows(order)).toEqual([]);
  });

  it.each(["cash", "transfer", "other", "card"])(
    "on the terminal of a payment taken by %s: invalid_payment, nothing written",
    async (method) => {
      const { order, paid } = await withCredit(method);
      expect(
        (await refunds(order, 300, { method: "terminal", payment_id: paid })).data,
      ).toEqual({ ok: false, reason: "invalid_payment" });
      expect(await refundRows(order)).toEqual([]);
    },
  );

  it("the server is held to the same", async () => {
    const { order, paid } = await withCredit("cash");
    const asked = {
      order_id: order,
      amount: thb(300),
      method: "terminal",
      source: "system",
      received_at: new Date().toISOString(),
    };
    const call = (more = {}) =>
      ledger(serviceClient(), "record_refund", shop, { ...asked, ...more });
    expect((await call()).error).toMatchObject(refused);
    expect((await call({ payment_id: paid })).data).toEqual({
      ok: false,
      reason: "invalid_payment",
    });
    expect(await refundRows(order)).toEqual([]);
  });

  it("never more than that payment has left", async () => {
    const { order, paid } = await withCredit("terminal");
    expect(
      (await refunds(order, 1001, { method: "terminal", payment_id: paid })).data,
    ).toEqual({ ok: false, reason: "refund_exceeds_payment", left: thb(1000) });
  });

  it("the same key again answers the first refund, once; by another way it is key_reused", async () => {
    const { order, paid } = await withCredit("terminal");
    const asked = {
      method: "terminal",
      payment_id: paid,
      idempotency_key: randomUUID(),
    };
    const first = taken(await refunds(order, 200, asked));
    expect((await refunds(order, 200, asked)).data).toMatchObject({
      repeat: true,
      payment_id: first.payment_id,
    });
    expect((await refunds(order, 200, { ...asked, method: "cash" })).error).toMatchObject({
      code: "22023",
      message: "key_reused",
    });
    expect(await refundRows(order)).toHaveLength(1);
  });
});

describe("never a deposit", () => {
  const deposit = (order: string, more: Record<string, unknown>) =>
    asStaff(staffDb(), "record_deposit", shop, {
      order_id: order,
      amount: thb(3000),
      ...more,
    });

  it("not taken by staff, not given back", async () => {
    const order = await makeOrder(shop);
    expect(
      (await deposit(order, { kind: "deposit_in", method: "terminal" })).error,
    ).toMatchObject(refused);
    const held = taken(await deposit(order, { kind: "deposit_in", method: "cash" }));
    expect(
      (
        await deposit(order, {
          kind: "deposit_out",
          method: "terminal",
          deposit_source_id: held.payment_id,
        })
      ).error,
    ).toMatchObject(refused);
    expect((await payments(order)).map((p) => p.kind)).toEqual(["deposit_in"]);
  });

  it.each(["deposit_in", "deposit_hold"])("not by the server: %s", async (kind) => {
    const order = await makeOrder(shop);
    const called = await ledger(serviceClient(), "record_deposit", shop, {
      order_id: order,
      kind,
      amount: thb(3000),
      method: "terminal",
      source: "system",
      received_at: new Date().toISOString(),
    });
    expect(called.error).toMatchObject(refused);
    expect(await payments(order)).toEqual([]);
  });

  it("the table itself refuses one, whoever writes it", async () => {
    const order = await makeOrder(shop);
    const row = (kind: string, method: string) =>
      sql(`begin;
        insert into platform.payments
          (tenant_id, order_id, kind, method, amount, currency, source, received_at, deposit_covers)
        values ('${shop.id}', '${order}', '${kind}', '${method}', 1, 'THB', 'system', now(),
          ${kind === "payment" ? "null" : 1});
        rollback;`).failed;
    expect(row("deposit_in", "cash")).toBe("");
    expect(row("payment", "terminal")).toBe("");
    for (const kind of ["deposit_in", "deposit_hold"])
      expect(row(kind, "terminal"), kind).toContain("payments_terminal_check");
  });
});

describe("the sales reports", () => {
  it("take it as a filter; a way that is none is still refused", async () => {
    const asked = dates("2026-01-01", "2026-12-31", "2025-01-01", "2025-12-31");
    const by = (method: string) => summary(shop, { ...asked, method });
    expect((await by("terminal")).data).toMatchObject({ ok: true });
    await expect(rowsOf(shop, { ...asked, method: "terminal" })).resolves.toBeDefined();
    expect((await by("gold")).error).toMatchObject(refused);
    await expect(rowsOf(shop, { ...asked, method: "gold" })).rejects.toThrow("invalid_request");
  });
});

describe("3,600 by Credit card, 500 of it given back on the terminal", () => {
  it("the day's cash close, the Sales list, the tax invoice and the credit note", async () => {
    await switchOn(trace);
    const order = await makeOrder(trace);
    await addCharge(trace, order, TAXED(3600));
    const paid = taken(await pays(order, 3600, "terminal", trace)).payment_id;
    await addCharge(trace, order, { kind: "difference", ...TAXED(-500) });
    const back = taken(
      await refunds(order, 500, { method: "terminal", payment_id: paid }, trace),
    ).payment_id;
    // Beside it, 200.00 in cash: the drawer has that and nothing else.
    const other = await makeOrder(trace);
    await addCharge(trace, other, TAXED(200));
    const cash = taken(await pays(other, 200, "cash", trace)).payment_id;

    // The cash close.
    const call = async <T>(name: string, more: Record<string, unknown>) => {
      const { data, error } = await staffDb(trace).rpc(
        name as never,
        { p_tenant_id: trace.id, ...more } as never,
      );
      if (error) throw new Error(error.message);
      return data as unknown as T;
    };
    const shown = await call<Preview>("cash_close_preview", {
      p_location_id: trace.locationId,
    });
    expect(shown.figures).toMatchObject({ cash_in: thb(200), cash_refunds: 0 });
    expect(shown.other_takings).toEqual([
      { method: "terminal", received: thb(3600), refunded: thb(500), undone: 0 },
    ]);
    const closed = await call<CloseAnswer>("close_cash", {
      p_close: closeRequest(shown, trace.locationId, thb(1200), {
        opening_float: thb(1000),
      }),
    });
    expect(closed).toMatchObject({
      ok: true,
      expected_cash: thb(1200),
      difference: 0,
    });

    // The Sales page and its list.
    const today = shown.today;
    const asked = dates(today, today, "2025-01-01", "2025-01-01");
    const sales = await summed(trace, asked);
    expect(sales.totals).toMatchObject({ sales: thb(3300), deposits: 0 });
    expect(sales.by_method).toEqual([
      { method: "cash", received: thb(200), refunded: 0, undone: 0, net: thb(200) },
      { method: "terminal", received: thb(3600), refunded: thb(500), undone: 0, net: thb(3100) },
    ]);
    const { rows } = await rowsOf(trace, { ...asked, method: "terminal" });
    expect(
      rows.map((r) => [r.payment_id, r.line, r.method, r.sales, r.vat]).sort((a, b) =>
        String(a[1]).localeCompare(String(b[1])),
      ),
    ).toEqual([
      [paid, "payment", "terminal", thb(3600), thb(235.51)],
      [back, "refund", "terminal", -thb(500), -thb(32.71)],
    ]);

    // The papers.
    const invoice = await paperOf(paid);
    const note = await paperOf(back);
    expect(figures(invoice)).toEqual({
      kind: "TI",
      total: thb(3600),
      before_vat: thb(3364.49),
      vat: thb(235.51),
    });
    expect(figures(note)).toEqual({
      kind: "CN",
      total: thb(500),
      before_vat: thb(467.29),
      vat: thb(32.71),
    });
    expect(note.corrects_document_id).toBe(invoice.id);
    for (const paper of [invoice, note])
      expect(paper.content.payment).toMatchObject({ method: "terminal" });
    expect(await papersOf(cash)).toHaveLength(1);

    // Both can be read and drawn as the app does it.
    for (const { id } of [invoice, note]) {
      const { data } = await staffDb(trace).rpc(
        "document_view" as never,
        { p_tenant_id: trace.id, p_document_id: id } as never,
      );
      const read = (data as unknown as { paper: unknown }).paper;
      expect(parsePaper(read).content.payment?.method).toBe("terminal");
      const pdf = await drawPaper(read, { test: true, copy: false });
      expect(Buffer.from(pdf.slice(0, 5)).toString("latin1")).toBe("%PDF-");
    }
  });

  it("the tax invoice is that of the same payment in cash, but for the way", async () => {
    const [card, cash] = await Promise.all(
      ["terminal", "cash"].map(async (method) => {
        const order = await makeOrder(trace);
        await addCharge(trace, order, TAXED(3600));
        return paperOf(taken(await pays(order, 3600, method, trace)).payment_id);
      }),
    );
    expect(figures(card)).toEqual(figures(cash));
    expect(card.content.lines).toEqual(cash.content.lines);
    expect(card.content.rate_groups).toEqual(cash.content.rate_groups);
    expect(card.content.payment).toMatchObject({ method: "terminal" });
  });
});
