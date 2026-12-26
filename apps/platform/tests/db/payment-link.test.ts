/**
 * The payment link (migration 20270101003980, lib/payments/link.ts): an
 * address of ours that lives until it is paid, at most 30 days, and opens a
 * fresh page of the provider with each press. Every press reads the order
 * anew; one living link for each order; never two payable pages.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { askHoldStep } from "@/lib/payments/card-hold";
import { backFromLink, closeStalePages, readLink } from "@/lib/payments/link";
import { lookAtPage } from "@/lib/payments/look";
import { openPaymentPage } from "@/lib/payments/open";
import { runPaymentWork } from "@/lib/payments/work";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { addCharge, makeOrder, money, serverPays } from "./ledger";
import { archiveOrder, between, cancel, minutes, order, pickUp, returnRental, vehicle } from "./order-status";
import { booked, openAccount, redLines, server, sumsOf, withPaymentsSecret } from "./payment-books";
import { HELD, heldOrder } from "./card-hold";
import { all, deposit, engineOn, newWorld, opened, pagesOf, refOf, standingOf, type TestEngine, type World } from "./payment-engine";
import { daysPass, endsOf, link, makes, minutePasses, payable, press, seen, visitor, withdraws } from "./payment-link";
import { extendRental, extension } from "./rental-changes";

const THAI = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
const DAY = 24 * 60;
let shop: TestTenant;
let other: TestTenant;
let account: string;
let world: World;
let engine: TestEngine;

withPaymentsSecret();
beforeAll(async () => {
  [shop, other] = await Promise.all([createTenant("pay-link", THAI), createTenant("pay-link-none", THAI)]);
  account = openAccount(shop);
});
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
});
beforeEach(() => {
  world = newWorld();
  engine = engineOn(world);
});

const face = (secret: string, who = visitor()) => readLink(engine, secret, who);
/** Closed by itself at the provider, as when its 31 minutes are over. */
const runsOut = async (orderId: string) => {
  const { provider_ref } = pagesOf(orderId).at(-1)!;
  await world.paymentsFor({ provider: "pretend", account }).closePage(provider_ref!);
};
const standing = async (pageId: string) => (await standingOf(engine, account, refOf(pageId))).state;

describe("the timer", () => {
  it("closes a page nobody closed: money noted at the counter, and the app told nobody", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    await press(engine, secret);
    await serverPays(shop, orderId, 300_000);
    expect(payable(orderId)).toEqual([300_000]);
    await runPaymentWork(engine);
    expect(payable(orderId)).toEqual([]);
    expect(await face(secret)).toMatchObject({ state: "nothing" });
  });
});

describe("how long it lives", () => {
  it("pressed on day 1 and again on day 20: a fresh page each time, and paid on day 20", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    const first = await press(engine, secret);
    expect(first).toMatchObject({ ok: true, address: expect.stringContaining("https://pretend.invalid/") });
    await runsOut(orderId);
    daysPass(orderId, 20);
    expect(await face(secret)).toMatchObject({ state: "pay", amount: 300_000 });
    const second = await press(engine, secret);
    expect(second.ok && first.ok && second.address !== first.address).toBe(true);
    expect(payable(orderId)).toEqual([300_000]);
    const page = pagesOf(orderId).at(-1)!;
    world.customer.pays(page.provider_ref!, { method: "promptpay" });
    await lookAtPage(engine, page.id);
    expect(await face(secret)).toMatchObject({ state: "paid" });
    expect(sumsOf(orderId)).toEqual([["payment", 300_000]]);
    expect(endsOf(orderId)).toEqual(["paid"]);
    expect(redLines(orderId)).toEqual([]);
  });

  it("30 days, and not a day more: on day 31 it asks for a new link, and opens nothing", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret, ends_at } = await link(shop, orderId);
    expect(Math.round((Date.parse(ends_at) - Date.now()) / 60_000 / DAY)).toBe(30);
    daysPass(orderId, 29);
    expect(await face(secret)).toMatchObject({ state: "pay" });
    daysPass(orderId, 2);
    expect(await face(secret)).toMatchObject({ state: "over", amount: null });
    expect(await press(engine, secret)).toEqual({ ok: false, reason: "look_again" });
    expect(pagesOf(orderId)).toEqual([]);
    expect((await seen(shop, orderId)).link).toBeNull();
    // A new one can be made, and the old one stays over.
    const next = await link(shop, orderId);
    expect(next.secret).not.toBe(secret);
    expect(endsOf(orderId)).toEqual(["expired", null]);
  });

  it("paid in part at the counter in between: the next press asks for the rest, on one page", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    await press(engine, secret);
    const old = pagesOf(orderId)[0];
    await serverPays(shop, orderId, 100_000);
    expect(await face(secret)).toMatchObject({ state: "pay", amount: 200_000 });
    expect((await press(engine, secret)).ok).toBe(true);
    expect(await standing(old.id)).toBe("canceled");
    expect(payable(orderId)).toEqual([200_000]);
  });

  it("the rental extended in between: the page stays, and then the rest is asked; a fixed amount is the same", async () => {
    const { id: product } = await vehicle(shop);
    const now = Date.now();
    const [from, to, later] = [minutes(60, now), minutes(DAY, now), minutes(2 * DAY, now)];
    const o = await order(shop, [{ product, from, to }], { charge: 300_000 });
    const before = (await money(shop, o.orderId)).open;
    const { secret } = await link(shop, o.orderId);
    await press(engine, secret);
    const { data } = await extendRental(shop.members.staff.db, shop, o.orderId, o.rentalIds[0], {
      ends_at: later.toISOString(),
      was_ends_at: to.toISOString(),
      charges: extension(product, to, later, 50_000),
    });
    expect(data, JSON.stringify(data)).toMatchObject({ ok: true });
    const open = (await money(shop, o.orderId)).open;
    expect(open).toBe(before + 50_000);
    // What a press opens now is what the page says: the one that is open.
    expect(await face(secret)).toMatchObject({ state: "pay", amount: before });
    await press(engine, secret);
    expect(payable(o.orderId)).toEqual([before]);
    await runsOut(o.orderId);
    await backFromLink(engine, secret, null);
    expect(await face(secret)).toMatchObject({ state: "pay", amount: open });
    await press(engine, secret);
    expect(payable(o.orderId)).toEqual([open]);
    const fixed = await link(shop, o.orderId, { part: "amount", amount: 20_000 });
    await addCharge(shop, o.orderId, { kind: "extension", total: 40_000 });
    expect(await face(fixed.secret)).toMatchObject({ state: "pay", amount: 20_000 });
  });

  it("paid at the counter in full, then a month falls due: nothing to pay, and then the month", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    await serverPays(shop, orderId, 300_000);
    expect(await face(secret)).toEqual({ state: "nothing", shop: expect.any(String), amount: null, currency: "THB" });
    expect(await press(engine, secret)).toEqual({ ok: false, reason: "look_again" });
    await addCharge(shop, orderId, { kind: "period", total: 250_000 });
    expect(await face(secret)).toMatchObject({ state: "pay", amount: 250_000 });
  });

  it("withdrawn: over at once, its page is closed, and it says nothing of money", async () => {
    const orderId = await booked(shop, 300_000);
    const { id, secret } = await link(shop, orderId);
    await press(engine, secret);
    expect(await withdraws(shop, id)).toMatchObject({ ok: true });
    expect(await face(secret)).toEqual({ state: "over", shop: expect.any(String), amount: null, currency: null });
    expect(await press(engine, secret)).toEqual({ ok: false, reason: "look_again" });
    expect(await closeStalePages(engine, { tenantId: shop.id, orderId })).toBe(1);
    expect(payable(orderId)).toEqual([]);
    expect(await withdraws(shop, id)).toMatchObject({ ok: true });
    expect(endsOf(orderId)).toEqual(["withdrawn"]);
  });

  it("the order canceled: nothing to pay, its page is closed, and a restored order needs a new link", async () => {
    const { id: product } = await vehicle(shop);
    const { start: from, end: to } = between(DAY, 2 * DAY);
    const o = await order(shop, [{ product, from, to }], { charge: 300_000 });
    const { secret } = await link(shop, o.orderId);
    await press(engine, secret);
    const canceled = await cancel(shop.members.staff.db, shop, o.orderId);
    expect(canceled.data, JSON.stringify(canceled)).toMatchObject({ ok: true });
    expect(await face(secret)).toMatchObject({ state: "nothing", amount: null });
    expect(await press(engine, secret)).toEqual({ ok: false, reason: "look_again" });
    expect(await closeStalePages(engine, { tenantId: shop.id, orderId: o.orderId })).toBe(1);
    expect(payable(o.orderId)).toEqual([]);
    expect(endsOf(o.orderId)).toEqual(["order_closed"]);
    expect(await makes(shop, o.orderId)).toMatchObject({ ok: false, reason: "order_closed" });
  });

  it("the order archived: the link ends with it", async () => {
    const bike = await vehicle(shop);
    const o = await order(shop, [{ product: bike.id, from: minutes(-60), to: minutes(DAY) }], { charge: 300_000 });
    const { orderId } = o;
    const staff = shop.members.staff.db;
    expect((await pickUp(staff, shop, orderId)).data).toMatchObject({ ok: true });
    expect((await returnRental(staff, shop, orderId, o.rentalIds[0])).data).toMatchObject({ ok: true });
    const { secret } = await link(shop, orderId);
    await serverPays(shop, orderId, 300_000);
    const { data } = await archiveOrder(shop.members.owner.db, shop, orderId);
    expect(data, JSON.stringify(data)).toMatchObject({ ok: true });
    expect(await face(secret)).toMatchObject({ state: "nothing" });
    expect(endsOf(orderId)).toEqual(["order_closed"]);
  });
});

describe("how much", () => {
  it("everything, a percentage, an amount: never above what is open, never the deposit", async () => {
    const orderId = await makeOrder(shop);
    await addCharge(shop, orderId, { total: 130_000, deposit: 500_000 });
    expect(await link(shop, orderId)).toMatchObject({ amount: 130_000 });
    expect(await link(shop, orderId, { part: "share", share_bp: 5000 })).toMatchObject({ amount: 65_000 });
    expect(await link(shop, orderId, { part: "amount", amount: 130_000 })).toMatchObject({ amount: 130_000 });
    expect(await makes(shop, orderId, { part: "amount", amount: 130_001 })).toMatchObject({
      ok: false, reason: "overpayment", open: 130_000,
    });
    // The refused one ended nothing.
    expect(endsOf(orderId)).toEqual(["replaced", "replaced", null]);
    for (const bad of [{ part: "deposit" }, { part: "amount", amount: 0 }, { part: "amount", amount: -5 },
      { part: "amount", amount: 1.5 }, { part: "share", share_bp: 0 }, { part: "share", share_bp: 10_001 },
      { part: "open", amount: 5 }, {}])
      expect(await makes(shop, orderId, bad), JSON.stringify(bad)).toMatchObject({ ok: false, reason: "bad_input" });
  });

  it("a fixed amount taken at the counter meanwhile is not asked for a second time", async () => {
    const orderId = await booked(shop, 1_000_000);
    const { secret } = await link(shop, orderId, { part: "amount", amount: 300_000 });
    await serverPays(shop, orderId, 100_000);
    expect(await face(secret)).toMatchObject({ state: "pay", amount: 200_000 });
    await serverPays(shop, orderId, 200_000);
    expect(await face(secret)).toMatchObject({ state: "nothing" });
    // Asked again for the same 3,000.00: a new link that asks for all of it.
    expect(await link(shop, orderId, { part: "amount", amount: 300_000 })).toMatchObject({ amount: 300_000 });
  });

  it("a fixed amount is never more than is open", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId, { part: "amount", amount: 300_000 });
    await addCharge(shop, orderId, { kind: "early_return", total: -120_000 });
    const { open } = await money(shop, orderId);
    expect(open).toBe(180_000);
    expect(await face(secret)).toMatchObject({ amount: 180_000 });
    await press(engine, secret);
    expect(payable(orderId)).toEqual([180_000]);
  });
});

describe("one living link", () => {
  it("closed and opened again: the same link, for whoever asks the same", async () => {
    const orderId = await booked(shop, 300_000);
    const first = await link(shop, orderId);
    expect(await link(shop, orderId)).toEqual(first);
    expect((await seen(shop, orderId)).link).toEqual(first);
    expect((await makes(shop, orderId, { part: "open" }, shop.members.owner.db)).link).toEqual(first);
  });

  it("a new one ends the old one: the old address asks for a new link, its page is closed", async () => {
    const orderId = await booked(shop, 300_000);
    const old = await link(shop, orderId);
    await press(engine, old.secret);
    const next = await link(shop, orderId, { part: "amount", amount: 100_000 });
    expect(await face(old.secret)).toMatchObject({ state: "over", amount: null });
    expect(await closeStalePages(engine, { tenantId: shop.id, orderId })).toBe(1);
    await press(engine, next.secret);
    expect(payable(orderId)).toEqual([100_000]);
    expect(await press(engine, old.secret)).toEqual({ ok: false, reason: "look_again" });
    expect(payable(orderId)).toEqual([100_000]);
  });

  it("paid on the old link's page, which the new link took over: both say paid, once in the books", async () => {
    const orderId = await booked(shop, 300_000);
    const old = await link(shop, orderId);
    await press(engine, old.secret);
    const next = await link(shop, orderId, { part: "amount", amount: 300_000 });
    await press(engine, next.secret);
    expect(pagesOf(orderId)).toHaveLength(1);
    expect(await closeStalePages(engine, { tenantId: shop.id, orderId })).toBe(0);
    const [page] = pagesOf(orderId);
    world.customer.pays(page.provider_ref!, { method: "card" });
    await lookAtPage(engine, page.id);
    expect((await face(old.secret))?.state).toBe("paid");
    expect((await face(next.secret))?.state).toBe("paid");
    expect(sumsOf(orderId)).toEqual([["payment", 300_000]]);
    expect(await withdraws(shop, next.id)).toMatchObject({ ok: true, link: { state: "paid" } });
  });
});

describe("the customer comes back", () => {
  it("paid: the return itself looks, and says so", async () => {
    const orderId = await booked(shop, 300_000);
    const { id, secret } = await link(shop, orderId);
    await press(engine, secret);
    world.customer.pays(refOf(pagesOf(orderId)[0].id), { method: "promptpay" });
    expect(await backFromLink(engine, secret, visitor())).toMatchObject({ state: "paid" });
    expect((await seen(shop, orderId, id)).link).toMatchObject({ state: "paid" });
  });

  it("the bank is at it: checking, and no press opens another page", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    await press(engine, secret);
    world.customer.paysSlowly(refOf(pagesOf(orderId)[0].id), "promptpay");
    expect(await backFromLink(engine, secret, visitor())).toMatchObject({ state: "checking" });
    expect(await press(engine, secret)).toEqual({ ok: false, reason: "checking" });
    expect(pagesOf(orderId)).toHaveLength(1);
  });

  it("gone back without paying: the same page again", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    const first = await press(engine, secret);
    expect(await backFromLink(engine, secret, visitor())).toMatchObject({ state: "pay", amount: 300_000 });
    expect(await press(engine, secret)).toEqual(first);
  });

  it("another amount than was asked: written, with its red line", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    await press(engine, secret);
    world.customer.pays(refOf(pagesOf(orderId)[0].id), { method: "card", amount: 100_000 });
    await backFromLink(engine, secret, visitor());
    expect(redLines(orderId)).toContain("wrong_amount");
  });

  it("paid after the link was withdrawn, before its page was closed: in the books, and it says paid", async () => {
    const orderId = await booked(shop, 300_000);
    const { id, secret } = await link(shop, orderId);
    await press(engine, secret);
    await withdraws(shop, id);
    world.customer.pays(refOf(pagesOf(orderId)[0].id), { method: "card" });
    await closeStalePages(engine, { tenantId: shop.id, orderId });
    expect(sumsOf(orderId)).toEqual([["payment", 300_000]]);
    expect(await face(secret)).toMatchObject({ state: "paid" });
  });
});

describe("who may, and what a stranger learns", () => {
  it("no link for a draft, for an order that is only held, or with nothing open", async () => {
    const orderId = await booked(shop, 300_000);
    for (const status of ["draft", "new"]) {
      sqlValue(`update platform.orders set status = '${status}',
        hold_expires_at = ${status === "new" ? "now() + interval '1 hour'" : "null"} where id = '${orderId}';`);
      expect(await makes(shop, orderId), status).toMatchObject({ ok: false, reason: "reserve_first" });
      expect(await seen(shop, orderId), status).toMatchObject({ available: false });
    }
    expect(await makes(shop, await booked(shop, 0))).toMatchObject({ ok: false, reason: "nothing_to_pay" });
  });

  it("booked, and a draft again while the link is out: over for good; reserved again, a new link", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    await press(engine, secret);
    sqlValue(`update platform.orders set status = 'draft' where id = '${orderId}';`);
    expect(await face(secret)).toMatchObject({ state: "over", amount: null });
    expect(await press(engine, secret)).toEqual({ ok: false, reason: "look_again" });
    expect(await closeStalePages(engine, { tenantId: shop.id, orderId })).toBeLessThanOrEqual(1);
    expect(payable(orderId)).toEqual([]);
    sqlValue(`update platform.orders set status = 'booked' where id = '${orderId}';`);
    expect(await face(secret)).toMatchObject({ state: "over", amount: null });
    expect(await press(engine, secret)).toEqual({ ok: false, reason: "look_again" });
    expect((await seen(shop, orderId)).link).toBeNull();
    const next = await link(shop, orderId);
    expect(next.secret).not.toBe(secret);
    expect(await face(next.secret)).toMatchObject({ state: "pay", amount: 300_000 });
  });

  it("canceled, and booked again: the old link asks for a new one, and never says there is nothing to pay", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    sqlValue(`update platform.orders set status = 'canceled', cancel_reason = 'other', cancelled_by = 'shop' where id = '${orderId}';`);
    expect(await face(secret)).toMatchObject({ state: "nothing" });
    sqlValue(`update platform.orders set status = 'booked', cancel_reason = null, cancelled_by = null where id = '${orderId}';`);
    expect(await face(secret)).toMatchObject({ state: "over", amount: null });
  });

  it("a shop without a payment account: nothing there, and no link", async () => {
    const orderId = await booked(other, 300_000);
    expect(await seen(other, orderId)).toMatchObject({ ok: true, available: false, link: null });
    expect(await makes(other, orderId)).toMatchObject({ ok: false, reason: "no_account" });
  });

  it("only who takes money makes or withdraws one, and only for their own shop", async () => {
    const orderId = await booked(shop, 300_000);
    const made = await link(shop, orderId);
    for (const db of [shop.members.mechanic.db, shop.members.driver.db, other.members.owner.db]) {
      expect(await makes(shop, orderId, { part: "open" }, db)).toEqual({ ok: false, reason: "not_allowed" });
      expect(await withdraws(shop, made.id, db)).toEqual({ ok: false, reason: "not_allowed" });
      expect(await seen(shop, orderId, null, db)).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(await makes(other, orderId, { part: "open" })).toMatchObject({ ok: false, reason: "not_found" });
    expect(await withdraws(other, made.id)).toMatchObject({ ok: false, reason: "not_found" });
    expect(endsOf(orderId)).toEqual([null]);
  });

  it("whoever has the link sees the shop, the amount and Pay, and nothing else; 64 random characters", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    const name = sqlValue(`select name from platform.tenants where id = '${shop.id}';`);
    expect(await face(secret)).toEqual({ state: "pay", shop: name, amount: 300_000, currency: "THB" });
    await press(engine, secret);
    const sent = sqlValue(`select sent::text from platform_private.payment_pages where order_id = '${orderId}';`);
    const [code, number] = sqlValue(`select code || '|' || coalesce(number::text, '-') from platform.orders where id = '${orderId}';`).split("|");
    expect(sent).not.toContain(secret);
    expect(sent).not.toContain(code);
    expect(sent).not.toContain(orderId);
    expect(JSON.parse(sent)).toMatchObject({ title: name });
    expect(number).toBeTruthy();
  });

  it("a secret that is none: over, without a shop, and the door needs the server's secret", async () => {
    const none = "0".repeat(64);
    expect(await face(none)).toEqual({ state: "over", shop: null, amount: null, currency: null });
    expect(await face("x")).toEqual({ state: "over", shop: null, amount: null, currency: null });
    expect(await press(engine, none)).toEqual({ ok: false, reason: "look_again" });
    for (const [fn, args] of [["payment_link_look", { p_link_secret: none, p_what: "open", p_address: visitor() }], ["payment_links_stale", {}]] as const)
      expect((await server(fn, args, "f".repeat(64))).error?.code, fn).toBe("42501");
  });

  it("nobody reads the links' tables, whatever their role", () => {
    for (const role of ["anon", "authenticated", "service_role"])
      for (const table of ["payment_links", "payment_link_pages"])
        expect(sql(`set role ${role}; select 1 from platform_private.${table};`).failed, `${role} ${table}`)
          .toMatch(/permission denied/);
  });
});

describe("pages of others", () => {
  it("a link with nothing to pay closes no page that is not a link's", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId, { part: "amount", amount: 100_000 });
    await serverPays(shop, orderId, 100_000);
    const counter = await opened(engine, all(shop, orderId));
    expect(await press(engine, secret)).toEqual({ ok: false, reason: "look_again" });
    expect(await closeStalePages(engine, { tenantId: shop.id, orderId })).toBe(0);
    expect(await standing(counter.pageId)).toBe("awaiting_customer");
  });

  it("the timer's own round finds a stale page without being told the order", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    await press(engine, secret);
    await serverPays(shop, orderId, 300_000);
    expect(await closeStalePages(engine)).toBeGreaterThanOrEqual(1);
    expect(payable(orderId)).toEqual([]);
  });
});

describe("a page is never closed because more is open", () => {
  const stale = (orderId: string) => closeStalePages(engine, { tenantId: shop.id, orderId });

  it("5,000 on its way by PromptPay, a helmet for 100 added: the page stays, and then the link asks for 100", async () => {
    const orderId = await booked(shop, 500_000);
    const { id, secret } = await link(shop, orderId);
    const first = await press(engine, secret);
    await addCharge(shop, orderId, { kind: "extension", total: 10_000 });
    expect(await stale(orderId)).toBe(0);
    await runPaymentWork(engine);
    expect(payable(orderId)).toEqual([500_000]);
    // Pressed again meanwhile: the same page, and the amount shown is that page's.
    expect(await face(secret)).toMatchObject({ state: "pay", amount: 500_000 });
    expect(await press(engine, secret)).toEqual(first);
    world.customer.pays(refOf(pagesOf(orderId)[0].id), { method: "promptpay" });
    expect(await backFromLink(engine, secret, visitor())).toMatchObject({ state: "pay", amount: 10_000, partPaid: true });
    expect((await seen(shop, orderId, id)).link).toMatchObject({ state: "pay", amount: 10_000 });
    expect(endsOf(orderId)).toEqual([null]);
    await press(engine, secret);
    expect(payable(orderId)).toEqual([10_000]);
    world.customer.pays(refOf(pagesOf(orderId)[1].id), { method: "promptpay" });
    expect(await backFromLink(engine, secret, visitor())).toMatchObject({ state: "paid" });
    expect(sumsOf(orderId)).toEqual([["payment", 10_000], ["payment", 500_000]].reverse());
    expect(endsOf(orderId)).toEqual(["paid"]);
    expect(redLines(orderId)).toEqual([]);
  });

  it("a part paid from it, then withdrawn: it asks for a new link, and doesn't say that all is paid", async () => {
    const orderId = await booked(shop, 500_000);
    const { id, secret } = await link(shop, orderId);
    await press(engine, secret);
    await addCharge(shop, orderId, { kind: "extension", total: 10_000 });
    world.customer.pays(refOf(pagesOf(orderId)[0].id), { method: "card" });
    await backFromLink(engine, secret, visitor());
    await withdraws(shop, id);
    expect(await face(secret)).toMatchObject({ state: "over" });
  });

  it.each([
    ["money noted at the counter", async (orderId: string) => serverPays(shop, orderId, 100_000)],
    ["the price lowered", async (orderId: string) => addCharge(shop, orderId, { kind: "early_return", total: -100_000 })],
    ["the order a draft again", async (orderId: string) => sqlValue(`update platform.orders set status = 'draft' where id = '${orderId}';`)],
    ["the link withdrawn", async (orderId: string) => withdraws(shop, (await seen(shop, orderId)).link!.id)],
  ])("closed when it could take too much: %s", async (_why, happens) => {
    const orderId = await booked(shop, 500_000);
    const { secret } = await link(shop, orderId);
    await press(engine, secret);
    await happens(orderId);
    expect(await stale(orderId)).toBe(1);
    expect(payable(orderId)).toEqual([]);
  });

  it("more added and then cash noted: closed only when less is open than it asks for", async () => {
    const orderId = await booked(shop, 500_000);
    const { secret } = await link(shop, orderId);
    await press(engine, secret);
    await addCharge(shop, orderId, { kind: "extension", total: 10_000 });
    await serverPays(shop, orderId, 10_000);
    expect(await stale(orderId)).toBe(0);
    await serverPays(shop, orderId, 1);
    expect(await stale(orderId)).toBe(1);
  });

  it("a smaller page of an older link is not the new link's", async () => {
    const orderId = await booked(shop, 500_000);
    const old = await link(shop, orderId, { part: "amount", amount: 100_000 });
    await press(engine, old.secret);
    const next = await link(shop, orderId);
    expect(await face(next.secret)).toMatchObject({ amount: 500_000 });
    await press(engine, next.secret);
    expect(payable(orderId)).toEqual([500_000]);
  });
});

describe("a hold on a card, and the link", () => {
  it("Pay while the deposit's card page is open: that page stays, and the customer tries again later", async () => {
    const orderId = await makeOrder(shop);
    await addCharge(shop, orderId, { total: 290_000, deposit: HELD });
    const { secret } = await link(shop, orderId);
    const hold = await opened(engine, deposit(shop, orderId));
    expect(await press(engine, secret)).toEqual({ ok: false, reason: "later" });
    expect(await standing(hold.pageId)).toBe("awaiting_customer");
    expect(pagesOf(orderId)).toHaveLength(1);
    // The card is held: now the link opens.
    world.customer.pays(refOf(hold.pageId), { method: "card" });
    await lookAtPage(engine, hold.pageId);
    expect((await press(engine, secret)).ok).toBe(true);
  });

  it("the card asked for at the counter: closes the link's page, but not while the bank is at it", async () => {
    const order = async () => {
      const orderId = await makeOrder(shop);
      await addCharge(shop, orderId, { total: 290_000, deposit: HELD });
      await press(engine, (await link(shop, orderId)).secret);
      return { orderId, page: pagesOf(orderId)[0] };
    };
    const one = await order();
    expect((await openPaymentPage(engine, deposit(shop, one.orderId))).ok).toBe(true);
    expect(await standing(one.page.id)).toBe("canceled");
    const two = await order();
    world.customer.paysSlowly(refOf(two.page.id), "promptpay");
    expect(await openPaymentPage(engine, deposit(shop, two.orderId))).toMatchObject({ ok: false, reason: "being_paid" });
    expect(pagesOf(two.orderId)).toHaveLength(1);
  });

  it("Keep while the link's page is open: the link is named; withdrawn and closed, Keep goes", async () => {
    const hold = await heldOrder(engine, world, shop);
    const made = await link(shop, hold.orderId);
    await press(engine, made.secret);
    const db = shop.members.owner.db as never;
    const wish = { what: "keep", orderId: hold.orderId, pageId: hold.pageId, amount: 290_000, shown: { held: HELD, open: 290_000 } } as const;
    expect(await askHoldStep(engine, db, shop.id, wish)).toEqual({ ok: false, reason: "link_page_open", linkId: made.id });
    await withdraws(shop, made.id);
    await closeStalePages(engine, { tenantId: shop.id, orderId: hold.orderId });
    expect(await askHoldStep(engine, db, shop.id, wish)).toMatchObject({ ok: true, what: "keep" });
  });

  it("Keep while a page of the counter's is open: as before, though a link is out", async () => {
    const hold = await heldOrder(engine, world, shop);
    await link(shop, hold.orderId);
    await opened(engine, all(shop, hold.orderId));
    const wish = { what: "keep", orderId: hold.orderId, pageId: hold.pageId, amount: 290_000, shown: { held: HELD, open: 290_000 } } as const;
    expect(await askHoldStep(engine, shop.members.owner.db as never, shop.id, wish)).toMatchObject({ ok: false, reason: "page_open" });
  });
});

describe("not without end", () => {
  const look = (secret: string, what: string, address: string | null) =>
    engine.doors.link(secret, what as "open", address);
  const times = async (n: number, run: () => Promise<{ ok: boolean }>) => {
    for (let i = 0; i < n; i += 1) expect((await run()).ok, `${i + 1}`).toBe(true);
  };
  const WAIT = { ok: false, reason: "wait" };

  it("Pay: 10 times a minute for each link, from wherever; another link goes, and a minute later this one", async () => {
    const [a, b] = await Promise.all([1, 2].map(async () => (await link(shop, await booked(shop, 300_000))).secret));
    await times(10, () => look(a, "pay", visitor()));
    expect(await look(a, "pay", visitor())).toEqual(WAIT);
    expect(await press(engine, a)).toEqual({ ok: false, reason: "wait" });
    expect(await face(a)).toMatchObject({ state: "pay" });
    expect((await press(engine, b)).ok).toBe(true);
    minutePasses();
    expect((await press(engine, a)).ok).toBe(true);
  });

  it("Pay: 30 times a minute for each internet address, over all links", async () => {
    const me = visitor();
    const links = await Promise.all([1, 2, 3, 4].map(async () => (await link(shop, await booked(shop, 300_000))).secret));
    for (const secret of links.slice(0, 3)) await times(10, () => look(secret, "pay", me));
    expect(await press(engine, links[3], me)).toEqual({ ok: false, reason: "wait" });
    expect(pagesOf(sqlValue(`select order_id from platform_private.payment_links where secret = '${links[3]}';`))).toEqual([]);
    expect((await press(engine, links[3])).ok).toBe(true);
  });

  it("opening: 60 times a minute for each internet address, guesses too; it says nothing of the link then", async () => {
    const me = visitor();
    const { secret } = await link(shop, await booked(shop, 300_000));
    await times(30, () => look(secret, "open", me));
    for (let i = 0; i < 30; i += 1) expect(await look(visitor(), "open", me)).toEqual({ ok: false, reason: "not_found" });
    expect(await face(secret, me)).toEqual({ state: "wait", shop: null, amount: null, currency: null });
    expect(await face(secret)).toMatchObject({ state: "pay" });
    // Our own second look counts nothing; a look that doesn't say who asks is refused.
    expect((await look(secret, "again", null)).ok).toBe(true);
    for (const [what, address] of [["open", null], ["pay", ""], ["again", me], ["x", me], ["open", "203.0.113.7"]] as const)
      await expect(look(secret, what, address), `${what} ${address}`).rejects.toThrow();
  });
});
