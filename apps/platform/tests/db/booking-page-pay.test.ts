/**
 * Paying when booking, in the database (migration 20270101003970): what a shop
 * may choose, the hold of 45 minutes, what is asked for, the limits of held
 * bikes, and the two doors found by the booking's key.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { roles } from "@/lib/roles";
import { newPhone, onlineBike, pageOn, show, shown, tenOClock, THAI, withBookingSecret, written } from "./booking-page";
import { afresh, payBook, pays, ranOut, shopOf, stands, stop, takesShare, tenSecondsLater } from "./booking-page-pay";
import { answerOf, call, sha256 } from "./files";
import { createTenant, deleteTenant, sqlValue, type Db, type TestTenant } from "./helpers";
import { brokenInvariants } from "./ledger";
import { level, openAccount, paid, redLines, server as books, standing, statusOf, sumsOf, withPaymentsSecret, type Page } from "./payment-books";
import { pagesOf } from "./payment-engine";

vi.setConfig({ testTimeout: 60_000 });
withBookingSecret();
withPaymentsSecret();

let shop: TestTenant;
let bare: TestTenant;
let bike: string;
beforeAll(async () => {
  [shop, bare] = await Promise.all([createTenant("page-pay", THAI), createTenant("page-pay-b", THAI)]);
  pageOn(shop);
  pageOn(bare);
  takesShare(shop);
  // Some tests book a bike for good; ten more are held at the same time.
  bike = (await onlineBike(shop, 24)).id;
}, 180_000);
beforeEach(() => {
  afresh(shop);
  pays(shop, "share");
});
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await Promise.all([deleteTenant(shop), deleteTenant(bare)]);
});

const SENT = { methods: ["card"], title: "Booking", return_to: "http://x/a", back_to: "http://x/b", locale: "en" };
/** The payment page our server opens for a booking, with nobody at the provider. */
async function openPage(orderId: string, share_bp = 1000): Promise<Page> {
  const answer = answerOf(
    await books("open_payment_page", {
      p_tenant_id: shop.id, p_order_id: orderId, p_ask: { kind: "payment", part: "share", share_bp, sent: SENT },
    }),
  ) as { ok: boolean; reason?: string; page: Page };
  if (!answer.ok) throw new Error(answer.reason);
  return answer.page;
}
const minutesHeld = (orderId: string) =>
  Number(sqlValue(`select extract(epoch from hold_expires_at - clock_timestamp()) / 60 from platform.orders where id = '${orderId}';`));

describe("what a shop may choose (16)", () => {
  const save = async (db: Db, tenant: TestTenant, p_settings: unknown) => {
    const { data, error } = await call(db, "save_online_booking", { p_tenant_id: tenant.id, p_settings });
    return error ? `${error.code} ${error.message}` : data;
  };
  const chosen = (tenant: TestTenant) =>
    sqlValue(`select pay_now || ' ' || coalesce(pay_share_bp::text, '-') from platform.online_booking_settings where tenant_id = '${tenant.id}';`);

  it("a percentage or everything, and back; what isn't sent stays", async () => {
    const owner = shop.members.owner.db;
    expect(await save(owner, shop, { pay_now: "share", pay_share_bp: 1000 })).toMatchObject({ pay_now: "share", pay_share_bp: 1000 });
    await save(owner, shop, { cancel_text: "Free until noon." });
    expect(chosen(shop)).toBe("share 1000");
    expect(await show(shop.slug)).toMatchObject({ shop: { pay_share_bp: 1000 }, limits: { days: 30, bikes: 2 } });
    await save(shop.members.manager.db, shop, { pay_now: "all" });
    expect(chosen(shop)).toBe("all -");
    expect(await show(shop.slug)).toMatchObject({ shop: { pay_share_bp: 10000 } });
    await save(owner, shop, { pay_now: "nothing" });
    expect(chosen(shop)).toBe("nothing -");
    const nothing = await show(shop.slug);
    expect(nothing).toMatchObject({ limits: { days: 14, bikes: 2 } });
    expect(nothing.shop).not.toHaveProperty("pay_share_bp");
  });

  it("not without a payment account, nor with one that was ended", async () => {
    const owner = bare.members.owner.db;
    for (const wish of [{ pay_now: "share", pay_share_bp: 1000 }, { pay_now: "all" }])
      expect(await save(owner, bare, wish)).toContain("no_payment_account");
    openAccount(bare);
    await save(owner, bare, { pay_now: "all" });
    expect(chosen(bare)).toBe("all -");
    sqlValue(`update platform_private.payment_accounts set ended_at = now() where tenant_id = '${bare.id}';`);
    expect(await save(owner, bare, { pay_now: "share", pay_share_bp: 1000 })).toContain("no_payment_account");
    expect(await save(owner, bare, { pay_now: "nothing" })).toMatchObject({ pay_now: "nothing" });
  });

  it("refuses what the screen never sends", async () => {
    for (const wrong of [
      { pay_now: "share" }, { pay_now: "share", pay_share_bp: null }, { pay_now: "share", pay_share_bp: 99 },
      { pay_now: "share", pay_share_bp: 9901 }, { pay_now: "share", pay_share_bp: 1000.5 }, { pay_now: "share", pay_share_bp: "10%" },
      { pay_now: "all", pay_share_bp: 1000 }, { pay_now: "nothing", pay_share_bp: 1000 }, { pay_share_bp: 1000 }, { pay_now: 5 },
    ])
      expect(await save(shop.members.owner.db, shop, wrong), JSON.stringify(wrong)).toContain("22023");
    expect(chosen(shop)).toBe("share 1000");
  });

  it("whether there is an account: told to the owner and the manager, of their own shop", async () => {
    const asked = async (db: Db, tenant: TestTenant) => {
      const { data, error } = await call(db, "can_take_payments", { p_tenant_id: tenant.id });
      return error ? error.code : data;
    };
    for (const role of roles)
      expect(await asked(shop.members[role].db, shop), role).toBe(role === "owner" || role === "manager" ? true : "42501");
    expect(await asked(bare.members.owner.db, bare)).toBe(false);
    expect(await asked(bare.members.owner.db, shop)).toBe("42501");
  });
});

describe("a booking that is to be paid", () => {
  it("is held for 45 minutes whatever the shop's holds last, and its bike with it (17)", async () => {
    for (const own of [5, 15, 60]) {
      afresh(shop);
      sqlValue(`update platform.tenants set hold_minutes = ${own} where id = '${shop.id}';`);
      const before = await shown(shop, bike, tenOClock(20), tenOClock(25));
      const made = await payBook(shop, bike);
      expect(made).toMatchObject({
        ok: true, code: expect.any(String),
        pay: { tenant_id: shop.id, order_id: made.orderId, share_bp: 1000, currency: "THB" },
      });
      expect(statusOf(made.orderId)).toBe("new");
      const left = minutesHeld(made.orderId);
      expect(left, `the shop's own: ${own}`).toBeGreaterThan(44);
      expect(left).toBeLessThanOrEqual(45);
      expect(
        sqlValue(`select count(*) from platform.reservations r join platform.orders o on o.id = r.booking_id
          where o.id = '${made.orderId}' and r.state = 'held' and r.hold_expires_at = o.hold_expires_at;`),
      ).toBe("1");
      expect(await shown(shop, bike, tenOClock(20), tenOClock(25))).toBe(before! - 1);
      // The job that ends holds leaves it alone, and takes it when its time is over.
      sqlValue(`select platform_private.release_expired_holds();`);
      expect(statusOf(made.orderId)).toBe("new");
      ranOut(`o.id = '${made.orderId}'`);
      expect(await shown(shop, bike, tenOClock(20), tenOClock(25))).toBe(before);
    }
  });

  it("asks 160 of 1,600 and 1,185 of 11,850 (18)", async () => {
    for (const [total, asked] of [[160_000, 16_000], [1_185_000, 118_500], [155_500, 15_600], [155_400, 15_500]]) {
      afresh(shop);
      const { orderId } = await payBook(shop, bike, { total });
      expect((await openPage(orderId)).amount).toBe(asked);
    }
  });

  it("160 paid: it stands, with one payment; 100 paid: it stands, with a red line (19)", async () => {
    const good = await payBook(shop, bike);
    const page = await openPage(good.orderId);
    expect(await level(page, standing(page, { payments: [paid(16_000)] }))).toMatchObject({ order_status: "booked" });
    expect(sumsOf(good.orderId)).toEqual([["payment", 16_000]]);
    expect(redLines(good.orderId)).toEqual([]);
    expect(await stands(shop, good.key)).toMatchObject({
      state: "booked", code: good.code, bikes: 1, total: "160000", paid: "16000", deposit: "0",
      from: expect.stringMatching(/T10:00$/), to: expect.stringMatching(/T10:00$/),
    });

    const less = await payBook(shop, bike);
    const second = await openPage(less.orderId);
    await level(second, standing(second, { payments: [paid(10_000)] }));
    expect(statusOf(less.orderId)).toBe("booked");
    expect(redLines(less.orderId)).toEqual(["wrong_amount"]);
    expect(await stands(shop, less.key)).toMatchObject({ state: "booked", total: "160000", paid: "10000" });
  });

  it("the same key again: the same booking to pay; ended: said so; paid: look", async () => {
    const [key, fingerprint] = [randomUUID(), sha256("a")];
    const repeat = async (print = fingerprint) => (await show(shop.slug, { repeat: { key, fingerprint: print } })).repeat;
    const made = await payBook(shop, bike, { key, fingerprint });
    const same = { code: made.code, pay: made.pay };
    expect(await repeat()).toEqual(same);
    expect(await payBook(shop, bike, { key, fingerprint })).toMatchObject({ ok: true, repeat: true, ...same });
    expect(await repeat(sha256("b"))).toEqual({ other: true });
    // A setting changed meanwhile changes nothing that is under way.
    pays(shop, "all");
    expect(await repeat()).toEqual(same);
    const page = await openPage(made.orderId);
    await level(page, standing(page, { payments: [paid(16_000)] }));
    expect(await repeat()).toEqual({ look: true });

    pays(shop, "share");
    const other = randomUUID();
    await payBook(shop, bike, { key: other, fingerprint });
    expect(await stop(shop, other)).toEqual({ ok: true });
    expect((await show(shop.slug, { repeat: { key: other, fingerprint } })).repeat).toEqual({ ended: true });
  });

  it("a share of less than half a baht is nothing to pay: confirmed at once, within the limits of a free booking", async () => {
    pays(shop, "share", 100);
    const phone = newPhone();
    for (let n = 0; n < 2; n++) {
      const made = await payBook(shop, bike, { total: 4_900, customer: { phone } });
      expect(made.pay).toBeUndefined();
      expect(statusOf(made.orderId)).toBe("booked");
      expect(await stands(shop, made.key)).toMatchObject({ state: "booked", paid: "0" });
    }
    const before = written(shop);
    expect(await payBook(shop, bike, { total: 4_900, customer: { phone } })).toMatchObject({ ok: false, reason: "limit" });
    expect(written(shop)).toBe(before);
  });

  it("no account any more: no bike is held for what nobody can pay", async () => {
    // An account can't be ended while a page is open there (payment_account_in_use()).
    sqlValue(`update platform_private.payment_pages
        set state = 'expired', asked_at = now(), provider_ref = coalesce(provider_ref, id::text)
        where tenant_id = '${shop.id}' and (state is null or state in ('awaiting_customer', 'processing'));
      update platform_private.payment_accounts set ended_at = now() where tenant_id = '${shop.id}';`);
    const before = written(shop);
    expect(await payBook(shop, bike)).toMatchObject({ ok: false, reason: "no_payments" });
    expect(written(shop)).toBe(before);
    openAccount(shop);
  });

  it("up to 30 days; where nothing is paid, 14 as before, and confirmed at once", async () => {
    expect(await payBook(shop, bike, { length: 31 })).toMatchObject({ ok: false, reason: "too_long" });
    expect(await payBook(shop, bike, { length: 30 })).toMatchObject({ ok: true });
    pays(shop, "nothing");
    expect(await payBook(shop, bike, { length: 15 })).toMatchObject({ ok: false, reason: "too_long" });
    const made = await payBook(shop, bike, { length: 14 });
    expect(made.pay).toBeUndefined();
    expect(statusOf(made.orderId)).toBe("booked");
  });
});

describe("the limits of held bikes (20)", () => {
  it("one for a phone number; paid, it takes nobody's place", async () => {
    const customer = { phone: newPhone() };
    const first = await payBook(shop, bike, { customer });
    const before = written(shop);
    expect(await payBook(shop, bike, { customer })).toMatchObject({ ok: false, reason: "limit" });
    expect(written(shop)).toBe(before);
    const page = await openPage(first.orderId);
    await level(page, standing(page, { payments: [paid(16_000)] }));
    const second = await payBook(shop, bike, { customer });
    expect(second.ok).toBe(true);
    // Held by the clock: over is over, before any job has been.
    ranOut(`o.id = '${second.orderId}'`);
    expect((await payBook(shop, bike, { customer })).ok).toBe(true);
  });

  it("three at a time from one address, ten started a day", async () => {
    const address = sha256(randomUUID());
    const made = [];
    for (let n = 0; n < 3; n++) made.push(await payBook(shop, bike, { address }));
    expect(made.map((m) => m.ok)).toEqual([true, true, true]);
    expect(await payBook(shop, bike, { address })).toMatchObject({ ok: false, reason: "limit" });
    expect(await stop(shop, made[0].key)).toEqual({ ok: true });
    for (let n = 3; n < 10; n++) {
      const next = await payBook(shop, bike, { address });
      expect(next.ok, `number ${n + 1}`).toBe(true);
      await stop(shop, next.key);
    }
    expect(await payBook(shop, bike, { address })).toMatchObject({ ok: false, reason: "limit" });
    expect((await payBook(shop, bike)).ok).toBe(true);
  });

  it("ten at a time in one shop", async () => {
    for (let n = 0; n < 10; n++) expect(await payBook(shop, bike), `number ${n + 1}`).toMatchObject({ ok: true });
    expect(await payBook(shop, bike)).toMatchObject({ ok: false, reason: "limit" });
  });

  it("while the shop's ten are full, the orders list can say so: to who sees orders, and only then", async () => {
    const asked = async (db: Db, tenant = shop) => {
      const { data, error } = await call(db, "booking_page_full", { p_tenant_id: tenant.id });
      return error ? error.code : data;
    };
    const { owner, manager, staff, mechanic, driver } = shop.members;
    const made = [];
    for (let n = 0; n < 9; n++) made.push(await payBook(shop, bike));
    expect(await asked(owner.db)).toBeNull();
    made.push(await payBook(shop, bike));
    for (const { db } of [owner, manager, staff]) expect(await asked(db)).toBe(10);
    for (const { db } of [mechanic, driver, bare.members.owner]) expect(await asked(db)).toBe("42501");
    // Off, or nothing asked: there is no such limit.
    pageOn(shop, { on: false });
    expect(await asked(owner.db)).toBeNull();
    pageOn(shop);
    pays(shop, "nothing");
    expect(await asked(owner.db)).toBeNull();
    pays(shop, "share");
    expect(await asked(owner.db)).toBe(10);
    await stop(shop, made[0].key);
    expect(await asked(owner.db)).toBeNull();
  });
});

describe("what the customer was shown", () => {
  it("another share by now, or none, or one where there was none: nothing is written", async () => {
    const before = written(shop);
    for (const [now, share] of [["share", 5000], ["share", null], ["nothing", 1000], ["all", 1000]] as const) {
      pays(shop, now);
      expect(await payBook(shop, bike, { share }), `${now} ${share}`).toMatchObject({ ok: false, reason: "share_changed" });
    }
    expect(written(shop)).toBe(before);
  });
});

describe("letting go (21)", () => {
  it("frees the bike at once, also when pressed twice", async () => {
    const free = await shown(shop, bike, tenOClock(20), tenOClock(25));
    const made = await payBook(shop, bike);
    expect(await shown(shop, bike, tenOClock(20), tenOClock(25))).toBe(free! - 1);
    expect(await stop(shop, made.key)).toEqual({ ok: true });
    expect(await stop(shop, made.key)).toEqual({ ok: true });
    expect(await shown(shop, bike, tenOClock(20), tenOClock(25))).toBe(free);
    expect(
      sqlValue(`select status || ' ' || cancelled_by || ' ' || cancel_reason from platform.orders where id = '${made.orderId}';`),
    ).toBe("canceled customer customer_request");
    expect(await stands(shop, made.key)).toMatchObject({ state: "not_paid" });
  });

  it("not while somebody can pay, not while the bank is at it, not once it is paid", async () => {
    const made = await payBook(shop, bike);
    const page = await openPage(made.orderId);
    expect(await stop(shop, made.key)).toEqual({ ok: false, reason: "open", page_id: page.page_id });
    await level(page, standing(page));
    expect(await stop(shop, made.key)).toEqual({ ok: false, reason: "open", page_id: page.page_id });
    await level(page, standing(page, { state: "processing" }));
    expect(await stop(shop, made.key)).toEqual({ ok: false, reason: "checking" });
    expect(await stands(shop, made.key)).toMatchObject({ state: "checking" });
    expect(statusOf(made.orderId)).toBe("new");
    await level(page, standing(page, { payments: [paid(16_000)] }));
    expect(await stop(shop, made.key)).toEqual({ ok: false, reason: "paid" });
    expect(statusOf(made.orderId)).toBe("booked");
  });

  it("the page expired with nothing paid: said so while the hold still runs, and let go", async () => {
    const made = await payBook(shop, bike);
    const page = await openPage(made.orderId);
    await level(page, standing(page, { state: "expired" }));
    expect(await stands(shop, made.key)).toMatchObject({ state: "not_paid" });
    expect(await stop(shop, made.key)).toEqual({ ok: true });
  });

  it("never a booking that was confirmed with nothing to pay", async () => {
    pays(shop, "nothing");
    const made = await payBook(shop, bike);
    expect(await stop(shop, made.key)).toEqual({ ok: false, reason: "paid" });
    expect(statusOf(made.orderId)).toBe("booked");
  });
});

describe("how it stands (22)", () => {
  it("an unknown key, another shop's, a code, one older than a day: the same answer, from both doors", async () => {
    const made = await payBook(shop, bike);
    const nobody = { ok: false, reason: "not_found" };
    expect(await stands(shop, made.key)).toMatchObject({ ok: true, state: "waiting" });
    for (const [where, key] of [[shop, randomUUID()], [bare, made.key], [{ slug: "nobody-here" }, made.key]] as const) {
      expect(await stands(where, key)).toEqual(nobody);
      expect(await stop(where, key)).toEqual(nobody);
    }
    expect((await call(shop.members.owner.db, "booking_page_standing", {})).error).not.toBeNull();
    sqlValue(`update platform_private.booking_page_requests set created_at = now() - interval '24 hours 1 minute' where key = '${made.key}';`);
    expect(await stands(shop, made.key)).toEqual(nobody);
    expect(await stop(shop, made.key)).toEqual(nobody);
    expect(statusOf(made.orderId)).toBe("new");
  });

  it("the provider is asked once in ten seconds for one key, and only while a page is open", async () => {
    const made = await payBook(shop, bike);
    expect((await stands(shop, made.key)).look).toBeUndefined();
    const page = await openPage(made.orderId);
    const turns = await Promise.all(Array.from({ length: 6 }, () => stands(shop, made.key)));
    expect(turns.map((t) => t.look).filter(Boolean)).toEqual([page.page_id]);
    tenSecondsLater(made.key);
    expect((await stands(shop, made.key)).look).toBe(page.page_id);
  });

  it("paid after the hold ended: too late, with what was paid; canceled later by the shop: canceled", async () => {
    const late = await payBook(shop, bike);
    const page = await openPage(late.orderId);
    ranOut(`o.id = '${late.orderId}'`);
    expect(await stands(shop, late.key)).toMatchObject({ state: "asking" });
    await level(page, standing(page, { payments: [paid(16_000, { paidAt: new Date().toISOString() })] }));
    expect(redLines(late.orderId)).toEqual(["paid_too_late"]);
    expect(await stands(shop, late.key)).toEqual({ ok: true, state: "too_late", code: late.code, paid: "16000" });

    const kept = await payBook(shop, bike);
    const own = await openPage(kept.orderId);
    await level(own, standing(own, { payments: [paid(16_000)] }));
    const { error } = await call(shop.members.owner.db, "cancel_order", { p_tenant_id: shop.id, p_order_id: kept.orderId });
    expect(error).toBeNull();
    expect(await stands(shop, kept.key)).toMatchObject({ state: "canceled", code: kept.code });
    expect(pagesOf(kept.orderId)).toHaveLength(1);
  });

  it("the page switched off meanwhile: who is paying still learns how it stands", async () => {
    const made = await payBook(shop, bike);
    pageOn(shop, { on: false });
    expect(await stands(shop, made.key)).toMatchObject({ state: "waiting" });
    expect(await stop(shop, made.key)).toEqual({ ok: true });
    pageOn(shop);
  });

  it("the shop's name and place for who has a key, also while the page is off; nobody else learns it", async () => {
    const made = await payBook(shop, bike);
    const on = await shopOf(shop, made.key);
    const read = await show(shop.slug);
    expect(on).toEqual({
      ok: true,
      shop: { name: (read.shop as { name: string }).name, currency: "THB" },
      place: read.place,
    });
    pageOn(shop, { on: false });
    expect(await shopOf(shop, made.key)).toEqual(on);
    for (const [where, key] of [[shop, randomUUID()], [bare, made.key]] as const)
      expect(await shopOf(where, key)).toEqual({ ok: false, reason: "not_found" });
    pageOn(shop);
  });

  it("nothing was paid yet: only once the provider has said so; then with what our server needs to go on", async () => {
    const made = await payBook(shop, bike);
    const page = await openPage(made.orderId);
    // Its turn to ask, and no answer yet: we don't know.
    const first = await stands(shop, made.key);
    expect(first).toMatchObject({ state: "asking", look: page.page_id });
    expect(first).not.toHaveProperty("pay");
    expect(await stands(shop, made.key)).toMatchObject({ state: "asking" });
    await level(page, standing(page));
    expect(await stands(shop, made.key)).toMatchObject({ state: "waiting", pay: made.pay });
    // The bank is at it: only now "don't pay again".
    await level(page, standing(page, { state: "processing" }));
    expect(await stands(shop, made.key)).toMatchObject({ state: "checking" });
  });

  it("booked is only an order that is booked: a draft, a request and an archived one aren't", async () => {
    pays(shop, "nothing");
    const free = await payBook(shop, bike);
    pays(shop, "share");
    const paidOne = await payBook(shop, bike);
    const page = await openPage(paidOne.orderId);
    await level(page, standing(page, { payments: [paid(16_000)] }));
    for (const { orderId, key } of [free, paidOne]) {
      expect(await stands(shop, key)).toMatchObject({ state: "booked" });
      for (const status of ["draft", "requested", "archived"]) {
        const set = (to: string) =>
          sqlValue(`begin; set local session_replication_role = replica;
            update platform.orders set status = '${to}' where id = '${orderId}'; commit;`);
        set(status);
        expect(await stands(shop, key), status).toMatchObject({ state: "changed" });
        set("booked");
      }
    }
  });

  it("one that nothing was asked for, canceled by the shop: canceled, not 'not paid'", async () => {
    pays(shop, "nothing");
    const made = await payBook(shop, bike);
    await call(shop.members.owner.db, "cancel_order", { p_tenant_id: shop.id, p_order_id: made.orderId });
    expect(await stands(shop, made.key)).toMatchObject({ state: "canceled", code: made.code });
  });
});
