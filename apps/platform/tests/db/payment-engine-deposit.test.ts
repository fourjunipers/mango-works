/**
 * The fourth join: the payment engine (20270101003950) asks for the deposit
 * by the deposit rule's own number (20270101003740), and the payment books'
 * holds (20270101003760) write the rows that rule needs. Amounts in satang.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lookAtPage } from "@/lib/payments/look";
import { openPaymentPage } from "@/lib/payments/open";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { answer, between, customer, pickUp, vehicle } from "./order-status";
import { at, level, openAccount, pageOf, redLines, withPaymentsSecret } from "./payment-books";
import { deposit, engineOn, newWorld, opened, refOf, standingOf, type TestEngine, type World } from "./payment-engine";
import { swapUnit } from "./rental-changes";

const CLICK = 200_000;
const CB = 500_000;
let shop: TestTenant;
let account: string;
let world: World;
let engine: TestEngine;
let click: { id: string; units: string[] };
let cb: { id: string; units: string[] };

withPaymentsSecret();
beforeAll(async () => {
  shop = await createTenant("engine-deposit", { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" });
  account = openAccount(shop);
  [click, cb] = await Promise.all([vehicle(shop, 8), vehicle(shop, 8)]);
  sqlValue(`insert into platform.pricing_settings (tenant_id, currency, deposit_mode) values ('${shop.id}', 'THB', 'per_product')
      on conflict (tenant_id) do update set deposit_mode = excluded.deposit_mode;
    insert into platform.product_pricing (tenant_id, product_id, product_type, currency, deposit)
      values ('${shop.id}', '${click.id}', 'vehicle', 'THB', ${CLICK}), ('${shop.id}', '${cb.id}', 'vehicle', 'THB', ${CB})
      on conflict (product_id) do update set deposit = excluded.deposit;`);
}, 120_000);
afterAll(async () => {
  await deleteTenant(shop);
});
beforeEach(() => {
  world = newWorld();
  engine = engineOn(world);
});

/** A counter order of one bike, 6,000.00, with the bike's deposit on its line. */
async function book(product: { id: string; units: string[] }, asks: number) {
  const { start, end } = between(-10, 60 * 72);
  const unit = product.units.shift()!;
  const times = { period_start: start.toISOString(), period_end: end.toISOString() };
  const made = (await answer(
    shop.members.staff.db.rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        customer_id: await customer(shop),
        lines: [{
          product_id: product.id, location_id: shop.locationId, quantity: 1, unit_ids: [unit],
          starts_at: times.period_start, ends_at: times.period_end,
        }],
        charges: [{
          kind: "booking", priced_at: new Date().toISOString(), total: 600_000, tax_total: 0, deposit: asks,
          rate_groups: [], snapshot: { non_taxable: 600_000 },
          lines: [{
            rental: 0, kind: "period", product_id: product.id, product_type: "vehicle", ...times,
            amount: 600_000, deposit: asks,
          }],
        }],
      } as never,
    }) as never,
  )) as unknown as { ok: boolean; order_id: string; lines: { rental_id: string }[] };
  expect(made.ok, JSON.stringify(made)).toBe(true);
  return { orderId: made.order_id, rentalId: made.lines[0].rental_id, unit };
}

/** The customer places the hold on the page, and the books hear it. */
async function placed(orderId: string, amount: number): Promise<string> {
  const page = await opened(engine, deposit(shop, orderId));
  expect(page.amount).toBe(amount);
  world.customer.pays(refOf(page.pageId), { method: "card" });
  expect(await lookAtPage(engine, page.pageId)).toMatchObject({ ok: true, state: "held" });
  return page.pageId;
}

/** Seven days on, the bank has let it go: the provider's answer then, dated a minute ago. */
async function runsOut(pageId: string) {
  const now = await standingOf(engine, account, refOf(pageId));
  const hold = now.hold!;
  const gone = { ...now, state: "ran_out", hold: { ...hold, letGo: { amount: hold.amount, at: at(-1), why: "ran_out" } } };
  expect(await level((await pageOf(pageId)) as never, gone as never)).toMatchObject({ ok: true, state: "ran_out" });
}

const entries = (orderId: string) =>
  JSON.parse(
    sqlValue(`select coalesce(jsonb_agg(jsonb_build_array(p.kind, p.amount, p.deposit_covers) order by p.kind), '[]')
      from platform.payments p where p.order_id = '${orderId}' and p.kind like 'deposit%';`),
  ) as unknown;
const askAgain = (orderId: string) => openPaymentPage(engine, deposit(shop, orderId), { waitsMs: [] });

describe("what was held once is not asked for again", () => {
  it("a hold of 2,000.00 that the bank let go after 7 days, the same bike: nothing to pay", async () => {
    const { orderId } = await book(click, CLICK);
    await runsOut(await placed(orderId, CLICK));
    expect(await askAgain(orderId)).toEqual({ ok: false, reason: "nothing_to_pay" });
  });

  it("then the bike is changed for one with 5,000.00: a page over 3,000.00", async () => {
    const { orderId, rentalId, unit } = await book(click, CLICK);
    await runsOut(await placed(orderId, CLICK));
    // A bike is changed while it is out.
    const out = await answer(pickUp(shop.members.staff.db, shop, orderId) as never);
    expect(out.ok, JSON.stringify(out)).toBe(true);
    const swapped = await answer(
      swapUnit(shop.members.staff.db, shop, orderId, rentalId, {
        unit_id: cb.units.shift()!, was_unit_id: unit, same_price: true, deposit_more: CB - CLICK,
      }) as never,
    );
    expect(swapped.ok, JSON.stringify(swapped)).toBe(true);
    expect((await opened(engine, deposit(shop, orderId))).amount).toBe(CB - CLICK);
  });

  it('"No deposit" by the pencil: nothing to pay', async () => {
    const { orderId } = await book(click, CLICK);
    const set = await answer(
      shop.members.manager.db.rpc("set_order_deposit" as never, {
        p_tenant_id: shop.id, p_order_id: orderId, p_request: { key: randomUUID(), mode: "none" },
      } as never) as never,
    );
    expect(set.ok, JSON.stringify(set)).toBe(true);
    expect(await askAgain(orderId)).toEqual({ ok: false, reason: "nothing_to_pay" });
  });
});

describe("the books' holds carry the deposit rule's number", () => {
  it("placed: covers the 5,000.00; taken in part and the rest let go: those rows carry none", async () => {
    const { orderId } = await book(cb, CB);
    const pageId = await placed(orderId, CB);
    expect(entries(orderId)).toEqual([["deposit_hold", CB, CB]]);
    world.dashboard.takeFromHold(refOf(pageId), 290_000);
    expect(await lookAtPage(engine, pageId)).toMatchObject({ ok: true, state: "taken" });
    expect(entries(orderId)).toEqual([
      ["deposit_capture", 290_000, null],
      ["deposit_hold", CB, CB],
      ["deposit_release", 210_000, null],
    ]);
    expect(redLines(orderId)).toEqual([]);
  });

  it("placed and run out: the hold still covers, the release carries none", async () => {
    const { orderId } = await book(click, CLICK);
    await runsOut(await placed(orderId, CLICK));
    expect(entries(orderId)).toEqual([["deposit_hold", CLICK, CLICK], ["deposit_release", CLICK, null]]);
    expect(redLines(orderId)).toEqual([]);
  });
});
