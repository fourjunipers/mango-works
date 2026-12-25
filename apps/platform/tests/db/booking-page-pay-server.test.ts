/**
 * Paying when booking from end to end below the screens (table C.2 of the
 * plan): bookFromPage(), standingOf() and stopPaying() through the real doors,
 * with the payment engine and the pretend provider behind them.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bookFromPage, choiceOf, readPage, timeOfWall,
  type PageAnswer, type PageBooking, type PageDeps, type PageDoors, type WallTimes,
} from "@mango/booking/booking-page";
import { payAgain, payNow, standingOf, stopPaying } from "@mango/booking/page-pay";
import { payingWith } from "@/lib/booking-page-pay";
import { lookAtPage } from "@/lib/payments/look";
import { runPaymentWork } from "@/lib/payments/work";
import { extra, newPhone, onlineBike, pageOn, SECRET, shown, tenOClock, THAI, withBookingSecret } from "./booking-page";
import { afresh, pays, ranOut, takesShare, tenSecondsLater } from "./booking-page-pay";
import { anonClient, createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { brokenInvariants } from "./ledger";
import { redLines, rowsOf, statusOf, sumsOf, withPaymentsSecret } from "./payment-books";
import { engineOn, newWorld, pagesOf, refOf, type TestEngine, type World } from "./payment-engine";

vi.setConfig({ testTimeout: 60_000 });
withBookingSecret();
withPaymentsSecret();

let shop: TestTenant;
let account: string;
let click: string;
let extras: string[];
let world: World;
let engine: TestEngine;
let deps: PageDeps;
let looks: number;
beforeAll(async () => {
  shop = await createTenant("page-pay-server", THAI);
  pageOn(shop);
  account = takesShare(shop);
  sqlValue(`insert into platform.pricing_settings (tenant_id, currency, deposit_mode)
    values ('${shop.id}', 'THB', 'per_product')
    on conflict (tenant_id) do update set deposit_mode = excluded.deposit_mode;`);
  // The bookings that are paid keep their bikes.
  click = (await onlineBike(shop, 24)).id;
  extras = [await extra(shop, click, { cover: true, amount: 10_000 }), await extra(shop, click, { amount: 20_000 })];
}, 120_000);
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});
beforeEach(() => {
  afresh(shop);
  pays(shop, "share");
  world = newWorld();
  engine = engineOn(world);
  const pay = payingWith(engine);
  looks = 0;
  deps = {
    secret: SECRET,
    doors: anonClient().schema("public") as unknown as PageDoors,
    pay: { ...pay, look: (id) => ((looks += 1), pay.look(id)) },
  };
});

const wall = (days: number) => `${new Date(tenOClock(days).getTime() + 7 * 3_600_000).toISOString().slice(0, 10)}T10:00`;
const week: WallTimes = { from: wall(20), to: wall(25) };
/** Click 125, 5 days, cover, delivery: ฿1,600, deposit ฿2,000. */
const ask = (more: Partial<PageBooking> = {}): PageBooking => ({
  shop: shop.slug,
  key: randomUUID(),
  times: week,
  bike: click,
  bikes: 1,
  extras,
  seen: "160000",
  seenNow: "16000",
  address: `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.1`,
  customer: { name: "Anna Berg", phone: newPhone(), email: "anna@example.test", hotel: "Hotel Lotus", language: "en" },
  ...more,
});
const orderOf = (key: string) =>
  sqlValue(`select id from platform.orders where tenant_id = '${shop.id}' and idempotency_key = '${key}';`);
const held = () => sqlValue(`select count(*) from platform.orders where tenant_id = '${shop.id}' and status = 'new' and hold_expires_at > now();`);
const free = () => shown(shop, click, tenOClock(20), tenOClock(25));
const standsNow = (key: string) => {
  tenSecondsLater(key);
  return standingOf(shop.slug, key, deps);
};
async function sent(request: PageBooking) {
  const answer = await bookFromPage(request, deps);
  if (!("pay" in answer)) throw new Error(JSON.stringify(answer));
  const orderId = orderOf(request.key);
  const [page] = pagesOf(orderId).slice(-1);
  return { key: request.key, orderId, address: answer.pay, page, ref: refOf(page.id) };
}

describe("paid", () => {
  it("row 1: 160 by PromptPay: booked, 1,440 left, 3,440 due at pickup", async () => {
    const { key, orderId, address, page, ref } = await sent(ask());
    expect(address).toContain("https://pretend.invalid/");
    expect(page.amount).toBe(16_000);
    const way = sqlValue(`select (g.sent ->> 'title') || ' ' || (g.sent ->> 'return_to') || ' ' || (g.sent ->> 'back_to') || ' ' || (g.sent ->> 'methods')
      from platform_private.payment_pages g where g.id = '${page.id}';`);
    expect(way).toMatch(/^Booking [A-Z0-9]+ http:\/\/localhost:3200\/book\/\S+&paid=\S+ http:\/\/localhost:3200\/book\/\S+&stop=\S+ /);
    expect(way).toContain('["promptpay", "card"]');
    for (const typed of ["Anna", "anna@", "Lotus", "%2B49"]) expect(way).not.toContain(typed);
    expect(await standsNow(key)).toMatchObject({ state: "waiting" });
    world.customer.pays(ref, { method: "promptpay" });
    expect(await standsNow(key)).toEqual({
      state: "booked", code: expect.any(String), bike: expect.any(String), bikes: 1, from: week.from, to: week.to,
      total: "160000", now: "16000", rest: "144000", deposit: "200000", bring: "344000",
    });
    expect(rowsOf(orderId)).toMatchObject([["payment", 16_000, expect.any(String), "promptpay", "provider"]]);
  });

  it("row 2: everything: nothing left but the deposit", async () => {
    pays(shop, "all");
    const { key, page, ref } = await sent(ask({ seenNow: "160000" }));
    expect(page.amount).toBe(160_000);
    world.customer.pays(ref, { method: "card" });
    expect(await standsNow(key)).toMatchObject({ state: "booked", now: "160000", rest: "0", bring: "200000" });
  });

  it("row 3: nothing: booked at once, no payment page", async () => {
    pays(shop, "nothing");
    const request = ask({ seenNow: undefined });
    expect(await bookFromPage(request, deps)).toEqual({ ok: true, code: expect.any(String) });
    expect(statusOf(orderOf(request.key))).toBe("booked");
    expect(pagesOf(orderOf(request.key))).toEqual([]);
  });

  it("row 4: 100 where 160 was asked: booked, 1,500 left, and a red line", async () => {
    const { key, orderId, ref } = await sent(ask());
    world.customer.pays(ref, { method: "card", amount: 10_000 });
    expect(await standsNow(key)).toMatchObject({ state: "booked", now: "10000", rest: "150000" });
    expect(redLines(orderId)).toEqual(["wrong_amount"]);
  });

  it("row 5: paid twice: booked, both written, and a red line", async () => {
    const { key, orderId, page, ref } = await sent(ask());
    world.customer.pays(ref, { method: "card" });
    await standsNow(key);
    world.customer.pays(ref, { method: "card", allTheSame: true });
    await lookAtPage(engine, page.id);
    expect(sumsOf(orderId)).toEqual([["payment", 16_000], ["payment", 16_000]]);
    expect(redLines(orderId)).toEqual(["paid_twice"]);
    expect(await standsNow(key)).toMatchObject({ state: "booked" });
  });

  it("row 8: the phone is closed after paying: the timer books it", async () => {
    const { orderId, ref } = await sent(ask());
    world.customer.pays(ref, { method: "promptpay" });
    await runPaymentWork(engine);
    expect(statusOf(orderId)).toBe("booked");
  });

  it("what the page shows is what is asked, for every total", async () => {
    for (const total of [160_000, 155_500, 155_400, 155_450, 1_185_000, 4_999, 5_000, 1])
      for (const bp of [100, 1000, 3333, 9900])
        expect(payNow(String(total), bp, "THB"), `${total} ${bp}`).toBe(
          sqlValue(`select least(${total}, (round(${total}::numeric * ${bp} / 10000 / 100) * 100)::bigint);`),
        );
    const time = timeOfWall(week, THAI.timezone);
    const read = (await readPage(shop.slug, { time }, deps))!;
    expect(choiceOf(read, time, { bike: click, bikes: 1 }, new Date())!.sets.at(-1)).toEqual({
      total: "160000", deposit: "200000", now: "16000", rest: "144000", bring: "344000",
    });
  });
});

describe("not paid", () => {
  it("row 6: Back: the page is closed first, then the bike is free", async () => {
    const before = await free();
    const { key, orderId, page, ref } = await sent(ask());
    expect(await free()).toBe(before! - 1);
    expect(await stopPaying(shop.slug, key, deps)).toBe("stopped");
    expect(pagesOf(orderId)).toMatchObject([{ id: page.id, state: "canceled" }]);
    expect(statusOf(orderId)).toBe("canceled");
    expect(await free()).toBe(before);
    expect(await standsNow(key)).toEqual({ state: "not_paid" });
    expect(() => world.customer.pays(ref, { method: "card" })).toThrow();
  });

  it("Back in the moment it was paid: nothing is canceled, and it is booked", async () => {
    const { key, orderId, ref } = await sent(ask());
    world.customer.pays(ref, { method: "card" });
    expect(await stopPaying(shop.slug, key, deps)).toBe("look");
    expect(statusOf(orderId)).toBe("booked");
    expect(await standsNow(key)).toMatchObject({ state: "booked" });
  });

  it("Back while the provider doesn't answer: nothing is let go", async () => {
    const { key, orderId } = await sent(ask());
    world.faults.next("standing", "line_cut_before");
    expect(await stopPaying(shop.slug, key, deps)).toBe("look");
    expect(statusOf(orderId)).toBe("new");
  });

  it("row 7: the phone is closed: the page ends, then the hold, and the bike is free", async () => {
    const before = await free();
    const { key, orderId } = await sent(ask());
    world.clock.minutesPass(32);
    await runPaymentWork(engine);
    expect(await standsNow(key)).toEqual({ state: "not_paid" });
    ranOut(`o.id = '${orderId}'`);
    sqlValue(`select platform_private.release_expired_holds(); select platform_private.close_expired_holds_on_orders(500, '${shop.id}');`);
    expect(sqlValue(`select status || ' ' || cancel_reason from platform.orders where id = '${orderId}';`)).toBe("canceled expired");
    expect(await free()).toBe(before);
    expect(await standsNow(key)).toEqual({ state: "not_paid" });
    expect(sumsOf(orderId)).toEqual([]);
  });

  it("row 9: the bank is not done: checking, Back changes nothing, then booked", async () => {
    const { key, orderId, ref } = await sent(ask());
    world.customer.paysSlowly(ref, "promptpay");
    expect(await standsNow(key)).toEqual({ state: "checking", code: expect.any(String) });
    expect(await stopPaying(shop.slug, key, deps)).toBe("look");
    expect(statusOf(orderId)).toBe("new");
    world.bank.confirms(ref);
    expect(await standsNow(key)).toMatchObject({ state: "booked", now: "16000" });
  });

  it("rows 10 and 11: heard, or paid, after the hold ended: too late, the money written, a red line", async () => {
    for (const [line, paysFirst] of [["heard_too_late", true], ["paid_too_late", false]] as const) {
      afresh(shop);
      const { key, orderId, ref } = await sent(ask());
      if (paysFirst) {
        world.customer.pays(ref, { method: "promptpay" });
        ranOut(`o.id = '${orderId}'`);
        // The hold ended a moment ago, after the payment.
        sqlValue(`update platform_private.payment_pages set held_until = now() + interval '1 minute' where order_id = '${orderId}';`);
      } else {
        ranOut(`o.id = '${orderId}'`);
        world.customer.pays(ref, { method: "promptpay" });
      }
      expect(await standsNow(key)).toEqual({ state: "too_late", code: expect.any(String), now: "16000" });
      expect(sumsOf(orderId)).toEqual([["payment", 16_000]]);
      expect(redLines(orderId)).toEqual([line]);
      expect(statusOf(orderId)).toBe("canceled");
    }
  });
});

describe("back without having paid", () => {
  it("Go to payment: the same page of the same booking; once paid: look", async () => {
    const { key, orderId, address, ref } = await sent(ask());
    const again = () => payAgain({ shop: shop.slug, key, language: "en" }, deps);
    tenSecondsLater(key);
    expect(await again()).toEqual({ ok: true, pay: address });
    expect(pagesOf(orderId)).toHaveLength(1);
    world.customer.pays(ref, { method: "card" });
    tenSecondsLater(key);
    expect(await again()).toEqual({ ok: true, look: key });
    expect(statusOf(orderId)).toBe("booked");
  });

  it("the provider doesn't answer: we don't say that nothing was paid", async () => {
    const { key } = await sent(ask());
    world.faults.next("standing", "line_cut_before");
    expect(await standsNow(key)).toEqual({ state: "asking", code: expect.any(String) });
    expect(await standsNow(key)).toEqual({ state: "waiting", code: expect.any(String) });
  });
});

describe("a second try (24)", () => {
  it("lets go of the first and holds a new one: never two held for one browser", async () => {
    const customer = ask().customer;
    const first = await sent(ask({ customer }));
    const second = await sent(ask({ customer, before: first.key }));
    expect(statusOf(first.orderId)).toBe("canceled");
    expect(pagesOf(first.orderId)).toMatchObject([{ state: "canceled" }]);
    expect(statusOf(second.orderId)).toBe("new");
    expect(held()).toBe("1");
  });

  it("the first was paid after all: no second one, and the customer sees the first", async () => {
    const first = await sent(ask());
    world.customer.pays(first.ref, { method: "card" });
    const again = ask({ before: first.key });
    expect(await bookFromPage(again, deps)).toEqual({ ok: true, look: first.key });
    expect(orderOf(again.key)).toBe("");
    expect(statusOf(first.orderId)).toBe("booked");
  });

  it("row 12: the bike went meanwhile: the first is let go, and there is no second", async () => {
    const last = (await onlineBike(shop, 1)).id;
    const one = (more: Partial<PageBooking>) => ask({ bike: last, extras: [], seen: "130000", seenNow: "13000", ...more });
    const first = await sent(one({}));
    await stopPaying(shop.slug, first.key, deps);
    await sent(one({}));
    const again = one({ before: first.key });
    expect(await bookFromPage(again, deps)).toEqual({ ok: false, reason: "taken" });
    expect(orderOf(again.key)).toBe("");
  });

  it("row 13: a second unpaid one from the same phone number, from another browser", async () => {
    const { customer } = ask();
    await sent(ask({ customer }));
    expect(await bookFromPage(ask({ customer }), deps)).toEqual({ ok: false, reason: "ask" });
  });

  it("row 15: the price moved: nothing is held", async () => {
    const request = ask({ seen: "150000" });
    expect(await bookFromPage(request, deps)).toEqual({ ok: false, reason: "price", total: "160000", now: "16000" });
    expect(orderOf(request.key)).toBe("");
  });

  it("what is paid now moved: 160 was shown and the shop asks nothing, or half, or anything where nothing was shown", async () => {
    const before = held();
    for (const [shown, set, now] of [
      ["16000", () => pays(shop, "nothing"), undefined],
      ["16000", () => pays(shop, "share", 5000), "80000"],
      [undefined, () => pays(shop, "share"), "16000"],
      ["16000", () => pays(shop, "all"), "160000"],
    ] as const) {
      set();
      const request = ask({ seenNow: shown });
      expect(await bookFromPage(request, deps)).toEqual({ ok: false, reason: "price", total: "160000", ...(now ? { now } : {}) });
      expect(orderOf(request.key)).toBe("");
      expect(await bookFromPage({ ...request, seenNow: now }, deps)).toMatchObject({ ok: true });
      afresh(shop);
    }
    expect(held()).toBe(before);
  });

  it("the shop changes it between our reading and our writing: the same answer, and nothing is booked", async () => {
    let changed = false;
    const doors: PageDoors = {
      rpc: (fn, args) => {
        if (fn === "book_from_page" && !changed) {
          changed = true;
          pays(shop, "nothing");
        }
        return deps.doors!.rpc(fn, args);
      },
    };
    const request = ask();
    expect(await bookFromPage(request, { ...deps, doors })).toEqual({ ok: false, reason: "price", total: "160000" });
    expect(changed).toBe(true);
    expect(orderOf(request.key)).toBe("");
  });
});

describe("no answer", () => {
  it("row 16: the provider doesn't answer: the same key again is the same order and the same page", async () => {
    const request = ask();
    world.faults.next("openPage", ...(Array<"line_cut_before">(3).fill("line_cut_before")));
    const first: PageAnswer = await bookFromPage(request, deps);
    expect(first).toEqual({ ok: false, reason: "no_page" });
    const orderId = orderOf(request.key);
    const [page] = pagesOf(orderId);
    expect(statusOf(orderId)).toBe("new");
    let again = await bookFromPage(request, deps);
    for (let n = 0; n < 4 && !again.ok; n++) again = await bookFromPage(request, deps);
    expect(again).toMatchObject({ ok: true, pay: expect.any(String) });
    expect(pagesOf(orderId).map((p) => p.id)).toEqual([page.id]);
    expect(held()).toBe("1");
  });

  it("no engine on this site: a shop that takes payment holds no bike", async () => {
    const request = ask();
    expect(await bookFromPage(request, { ...deps, pay: null })).toEqual({ ok: false, reason: "ask" });
    expect(orderOf(request.key)).toBe("");
  });

  it("26: however often the screen asks, the provider is asked once in ten seconds", async () => {
    const { key } = await sent(ask());
    for (let n = 0; n < 5; n++) await standingOf(shop.slug, key, deps);
    await Promise.all(Array.from({ length: 5 }, () => standingOf(shop.slug, key, deps)));
    expect(looks).toBe(1);
    await standsNow(key);
    expect(looks).toBe(2);
    expect(account).toMatch(/^acct_/);
  });
});
