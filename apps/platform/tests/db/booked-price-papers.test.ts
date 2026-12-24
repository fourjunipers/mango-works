/**
 * The papers of an order whose bike was canceled at the booked price: what
 * the tax invoice and the credit note say is what the order page says, made
 * at once or late with the button, and after the shop's price changed.
 *
 * Two bikes of one product, ฿300 a day, VAT 7% in the prices: A for ten
 * days ฿3,000, B for three days ฿900. All paid, the price goes to ฿350, B is
 * canceled. A vehicle and weeks of its own from 3 June 2030, and a twin one
 * day earlier. Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parsePaper } from "@/lib/papers/check";
import { drawPaper } from "@/lib/papers/draw";
import { changeContext, type ChangeContext } from "@/lib/order-changes";
import { cancelFor } from "@/lib/cancel-rental";
import { confirmCancel, type ConfirmSend } from "@/lib/order-edit-confirm";
import { readOrderView } from "@/lib/order-data";
import { orderViewFrom } from "@/lib/order-view-read";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sqlValue, type TestTenant } from "./helpers";
import { addCharge } from "./ledger";
import { customer, name, vehicle } from "./order-status";
import { BANGKOK, brokenChecks, figures, makeMissing, orderDocuments, paperOf, switchOn } from "./papers";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
const DAY = 86_400_000;
const thb = (baht: number) => Math.round(baht * 100);
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;
const W0 = Date.parse("2030-06-03T03:00:00Z");
let weeks = 0;
const twins = [
  { label: "", d: 1 },
  { label: " (its twin a day earlier)", d: 0 },
];

type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;
async function call(fn: string, args: Record<string, unknown>, db = owner()): Promise<Answer> {
  const { data, error } = await db.rpc(fn as never, args as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}
const send: ConfirmSend = async (fn, args) => (await call(fn, args as never, staff())) as never;
const priced = (product: string, baht: number) =>
  call("save_product_pricing", {
    p_product_id: product,
    p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: "day" },
  });
async function ctxOf(order: string): Promise<ChangeContext> {
  const ctx = await changeContext(staff() as never, shop.id, order);
  if (!("db" in ctx)) throw new Error(JSON.stringify(ctx));
  return ctx;
}

beforeAll(async () => {
  shop = await createTenant("booked-papers", BANGKOK);
  const profile = await call("save_tax_profile", {
    p_tenant_id: shop.id,
    p_profile: { name: name("VAT 700"), rate_bp: 700 },
  });
  await call("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: {
      returning_enabled: false,
      deposit_mode: "none",
      tax_inclusive: true,
      default_tax_profile_id: profile,
    },
  });
  await switchOn(shop);
}, 120_000);
afterAll(async () => {
  try {
    expect(brokenChecks(shop)).toEqual([]);
  } finally {
    await deleteTenant(shop);
  }
}, 120_000);

/** A for ten days, B for three, booked at ฿300 a day. */
async function booked(d: number) {
  const first = W0 + (14 * weeks++ + d) * DAY;
  const bike = await vehicle(shop, 3);
  await priced(bike.id, 300);
  const line = (days: number) => ({
    productId: bike.id,
    quantity: 1,
    start: new Date(first),
    end: new Date(first + days * DAY),
  });
  const made = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: [line(10), line(3)],
    idempotencyKey: randomUUID(),
  } as never);
  if (!made.ok) throw new Error(JSON.stringify(made));
  const [a, b] = sqlValue(
    `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${made.booking_id}';`,
  ).split(",");
  return { id: made.booking_id, product: bike.id, a, b };
}
async function money(fn: "record_payment" | "record_refund", order: string, baht: number, more = {}) {
  return call(
    fn,
    {
      p_tenant_id: shop.id,
      [fn === "record_payment" ? "p_payment" : "p_refund"]: {
        order_id: order,
        amount: thb(baht),
        method: "cash",
        idempotency_key: randomUUID(),
        ...(fn === "record_payment" ? { kind: "payment" } : {}),
        ...more,
      },
    },
  );
}
const paid = async (order: string, baht: number) =>
  (await money("record_payment", order, baht)).payment_id as string;
async function cancelB(o: { id: string; b: string }) {
  const built = await cancelFor(await ctxOf(o.id), o.b);
  if (!built.ok) throw new Error(JSON.stringify(built));
  const done = await confirmCancel(await ctxOf(o.id), o.b, built.shown, send);
  expect(done.answer, JSON.stringify(done.answer)).toMatchObject({ ok: true });
}
/** The order page's own figures. */
async function page(order: string) {
  const read = await readOrderView(shop.id, order, staff() as never);
  if (!read.ok) throw new Error(JSON.stringify(read));
  const view = orderViewFrom(read, new Date());
  return { total: view.totals.total, paid: read.money.paid, credit: read.money.credit, open: read.money.open };
}
const draws = async (payment: string) => {
  const viewed = await call(
    "document_view",
    { p_tenant_id: shop.id, p_document_id: (await paperOf(payment)).id },
    staff(),
  );
  await drawPaper(viewed.paper, { test: true, copy: false });
  return parsePaper(viewed.paper).content;
};
const buyer = (order: string, text: string) =>
  sqlValue(`insert into platform.order_buyers (tenant_id, order_id, name) values ('${shop.id}', '${order}', '${text}')
    on conflict (tenant_id, order_id) do update set name = excluded.name;`);
const missing = async (order: string, payment: string) =>
  (await orderDocuments(staff(), shop, order)).payments!.find((p) => p.payment_id === payment)!.paper;

/** ฿900.00 with 7% in it, as ฿3,900.00's invoice loses it. */
const INVOICE = { kind: "TI", total: 390000, before_vat: 364486, vat: 25514 };
const NOTE = { kind: "CN", total: 90000, before_vat: 84112, vat: 5888 };
/** Before VAT: ฿3,644.86 less ฿841.12 is ฿2,803.74, which is ฿3,000.00 with VAT: A's booked price. */
const FIGURES = { original: 364486, right: 280374, difference: 84112 };

/** Both papers against the order page: A stays at ฿3,000, ฿900 goes back. */
async function agree(o: { id: string }, payment: string, refund: string) {
  expect(figures(await paperOf(payment))).toEqual(INVOICE);
  expect(figures(await paperOf(refund))).toEqual(NOTE);
  // A credit note names the price change, by the charge the money was put on.
  expect((await paperOf(refund)).content.lines).toMatchObject([
    { kind: "charge", charge: "other", title: expect.stringContaining("ปรับราคา"), amount: 90000, rates: [700] },
  ]);
  const invoice = await paperOf(payment);
  expect(invoice.content.lines).toMatchObject([{ kind: "charge", charge: "rental", amount: 390000, rates: [700] }]);
  expect(await draws(payment)).toMatchObject({ corrects: null });
  expect(await draws(refund)).toMatchObject({
    reason: "price_changed",
    corrects: { number: invoice.code, figures: FIGURES },
  });
  const now = await page(o.id);
  expect(now).toEqual({ total: 300000, paid: 300000, credit: 0, open: 0 });
  expect(INVOICE.total - NOTE.total, "the papers come to the page's total").toBe(now.total);
}

describe("the papers of an order whose bike was canceled at the booked price", () => {
  for (const t of twins) {
    it(`made at once: ฿3,900 paid, the price goes to ฿350, B is canceled: A stays ฿3,000 and the credit note is ฿900${t.label}`, async () => {
      const o = await booked(t.d);
      const payment = await paid(o.id, 3900);
      await priced(o.product, 350);
      await cancelB(o);
      expect(await page(o.id)).toEqual({ total: 300000, paid: 390000, credit: 90000, open: 0 });
      const refund = await money("record_refund", o.id, 900, { payment_id: payment });
      await agree(o, payment, refund.payment_id as string);
    });

    it(`both made late with the button, after the cancel and the refund: the same figures${t.label}`, async () => {
      const o = await booked(t.d);
      // A name the papers can't print: no paper is made until it is mended.
      buyer(o.id, "Иван");
      const payment = await paid(o.id, 3900);
      await priced(o.product, 350);
      await cancelB(o);
      const refund = (await money("record_refund", o.id, 900, { payment_id: payment })).payment_id as string;
      expect([await missing(o.id, payment), await missing(o.id, refund)]).toEqual(["missing", "missing"]);
      buyer(o.id, "Ivan");
      await priced(o.product, 400);
      for (const id of [payment, refund])
        expect((await makeMissing(staff(), shop, id)).data).toMatchObject({ ok: true });
      await agree(o, payment, refund);
    });

    it(`paid after the cancel: one invoice, over A's booked ฿3,000${t.label}`, async () => {
      const o = await booked(t.d);
      await priced(o.product, 350);
      await cancelB(o);
      expect(await page(o.id)).toMatchObject({ total: 300000, open: 300000 });
      const paper = await paperOf(await paid(o.id, 3000));
      expect(figures(paper)).toEqual({ kind: "TI", total: 300000, before_vat: 280374, vat: 19626 });
      expect(paper.content.lines).toMatchObject([{ kind: "charge", charge: "rental", amount: 300000 }]);
    });
  }

  it("a refund that names a payment that did not pay for the canceled bike: that one is refused and the right one offered, then taken", async () => {
    const o = await booked(1);
    const first = await paid(o.id, 3900);
    await addCharge(shop, o.id, { kind: "addition", total: thb(4000), groups: [[700, thb(4000)]] });
    const second = await paid(o.id, 4000);
    await priced(o.product, 350);
    await cancelB(o);
    expect(await money("record_refund", o.id, 900, { payment_id: second })).toEqual({
      ok: false,
      reason: "refund_other_payment",
      payment_id: first,
    });
    expect(await page(o.id)).toEqual({ total: 700000, paid: 790000, credit: 90000, open: 0 });
    const taken = await money("record_refund", o.id, 900, { payment_id: first });
    expect(taken).toMatchObject({ ok: true, balance: 0 });
    expect((await paperOf(taken.payment_id as string)).content.corrects).toMatchObject({
      number: (await paperOf(first)).code,
      figures: FIGURES,
    });
  });
});
