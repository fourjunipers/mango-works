/**
 * The booking page from end to end below the screens: readPage(), bikesOf(),
 * choiceOf() and bookFromPage() (@mango/booking/booking-page) through the real
 * doors (migration 20270101003900). What the page shows is what gets booked.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bikesOf,
  bookFromPage,
  choiceOf,
  readPage,
  timeOfWall,
  type PageAnswer,
  type PageBooking,
  type PageDeps,
  type PageDoors,
  type WallTimes,
} from "@mango/booking/booking-page";
import { anonClient, createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import {
  extra,
  forgetToday,
  link,
  newPhone,
  onlineBike,
  pageOn,
  price,
  SECRET,
  tenOClock,
  THAI,
  withBookingSecret,
  written,
} from "./booking-page";

vi.setConfig({ testTimeout: 60_000 });
withBookingSecret();

let shop: TestTenant;
let doors: PageDoors;
let deps: PageDeps;
beforeAll(async () => {
  shop = await createTenant("page-server", THAI);
  pageOn(shop);
  // As Settings › Pricing saves it: each bike's own deposit.
  sqlValue(`insert into platform.pricing_settings (tenant_id, currency, deposit_mode)
    values ('${shop.id}', 'THB', 'per_product')
    on conflict (tenant_id) do update set deposit_mode = excluded.deposit_mode;`);
  doors = anonClient().schema("public") as unknown as PageDoors;
  deps = { secret: SECRET, doors };
}, 120_000);
beforeEach(() => void forgetToday(shop));
afterEach(() => void vi.restoreAllMocks());
afterAll(async () => deleteTenant(shop));

/** "2027-01-20T10:00" at the shop, `days` from today. */
const wall = (days: number, hhmm = "10:00") =>
  `${new Date(tenOClock(days).getTime() + 7 * 3_600_000).toISOString().slice(0, 10)}T${hhmm}`;
const week: WallTimes = { from: wall(20), to: wall(25) };

async function choose(bike: string, times = week, bikes = 1) {
  const time = timeOfWall(times, THAI.timezone);
  const read = (await readPage(shop.slug, { time }, deps))!;
  return { read, time, choice: choiceOf(read, time, { bike, bikes }, new Date()) };
}
const booking = (bike: string, seen: string, more: Partial<PageBooking> = {}): PageBooking => ({
  shop: shop.slug,
  key: randomUUID(),
  times: week,
  bike,
  bikes: 1,
  extras: [],
  seen,
  address: `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.1`,
  customer: { name: "Anna Berg", phone: newPhone(), email: "anna@example.test", hotel: null, language: "en" },
  ...more,
});
const orderOf = (answer: PageAnswer) =>
  sqlValue(`select coalesce(sum(c.total), 0) || ' ' || (select count(*) from platform.rentals n where n.order_id = o.id)
    from platform.orders o left join platform.order_charges c on c.order_id = o.id
    where o.tenant_id = '${shop.id}' and o.code = '${answer.ok ? answer.code : ""}' group by o.id;`);

describe("what is shown is what is booked", () => {
  it("Click 125, 5 days, cover and delivery: ฿1,300 + ฿100 + ฿200, the deposit apart, included helmets for nothing", async () => {
    const bike = (await onlineBike(shop, 2)).id;
    const cover = await extra(shop, bike, { cover: true, amount: 10000 });
    const delivery = await extra(shop, bike, { amount: 20000, where: true });
    const helmet = await extra(shop, bike, { type: "gear", included: 2, max: 2, stock: 4, amount: 5000 });
    const { read, time, choice } = await choose(bike);
    expect(bikesOf(read, time, 1, new Date())?.bikes.find((b) => b.id === bike)?.total).toBe("130000");
    expect(choice).toMatchObject({
      days: 5,
      sets: { 0: { total: "130000", deposit: "200000", bring: "330000" } },
      included: [{ quantity: 2 }],
    });
    expect(choice!.extras.map((e) => [e.id, e.adds, e.hotel])).toEqual(
      expect.arrayContaining([
        [cover, "10000", false],
        [delivery, "20000", true],
      ]),
    );
    expect(choice!.extras).toHaveLength(2);
    expect(choice!.sets.at(-1)).toEqual({ total: "160000", deposit: "200000", bring: "360000" });
    const ask = booking(bike, "160000", { extras: [delivery, cover] });
    expect(await bookFromPage(ask, deps)).toEqual({ ok: false, reason: "hotel" });
    const answer = await bookFromPage({ ...ask, customer: { ...ask.customer, hotel: "Hotel Lotus" } }, deps);
    expect(answer).toEqual({ ok: true, code: expect.any(String) });
    expect(orderOf(answer)).toBe("160000 4");
    expect(
      sqlValue(`select sum(r.quantity) from platform.rentals n join platform.reservations r on r.rental_id = n.id
        where n.product_id = '${helmet}' and n.tenant_id = '${shop.id}';`),
    ).toBe("2");
  });

  it("at most five extras can be ticked: 32 sums, and no more", async () => {
    const bike = (await onlineBike(shop, 1)).id;
    for (let n = 0; n < 7; n++) await extra(shop, bike);
    const { choice } = await choose(bike);
    expect(choice?.extras).toHaveLength(5);
    expect(choice?.sets).toHaveLength(32);
  });

  it("two bikes: twice the bike, and an extra with each", async () => {
    const bike = (await onlineBike(shop, 2)).id;
    const cover = await extra(shop, bike, { cover: true, amount: 10000 });
    const { choice } = await choose(bike, week, 2);
    expect(choice!.sets.map((s) => s.total)).toEqual(["260000", "280000"]);
    const answer = await bookFromPage(booking(bike, "280000", { bikes: 2, extras: [cover] }), deps);
    expect(orderOf(answer)).toBe("280000 3");
  });

  it("two bikes and one delivery: 200, not 400, with the hotel", async () => {
    const bike = (await onlineBike(shop, 2)).id;
    const delivery = await extra(shop, bike, { amount: 20000, where: true });
    const { choice } = await choose(bike, week, 2);
    expect(choice!.extras).toMatchObject([{ id: delivery, adds: "20000", hotel: true }]);
    expect(choice!.sets.map((s) => s.total)).toEqual(["260000", "280000"]);
    const ask = booking(bike, "280000", { bikes: 2, extras: [delivery] });
    expect(await bookFromPage(ask, deps)).toEqual({ ok: false, reason: "hotel" });
    const answer = await bookFromPage({ ...ask, customer: { ...ask.customer, hotel: "Hotel Lotus" } }, deps);
    expect(orderOf(answer)).toBe("280000 3");
    // Without the tick, the same service is one with each bike and asks nothing.
    sqlValue(`update platform.products set asks_where_to = false where id = '${delivery}';`);
    const more = (await onlineBike(shop, 2)).id;
    link(shop, more, delivery, "service");
    const plain = (await choose(more, week, 2)).choice!;
    expect(plain.extras).toMatchObject([{ id: delivery, adds: "40000", hotel: false }]);
    expect(orderOf(await bookFromPage(booking(more, "300000", { bikes: 2, extras: [delivery] }), deps))).toBe("300000 3");
  });

  it("no helmet left: the bike is still booked, and the page doesn't promise one", async () => {
    const bike = (await onlineBike(shop, 2)).id;
    await extra(shop, bike, { type: "gear", included: 2, max: 2, stock: 1, amount: 5000 });
    const { choice } = await choose(bike);
    expect(choice!.included).toEqual([]);
    expect(orderOf(await bookFromPage(booking(bike, choice!.sets[0].total), deps))).toBe("130000 1");
  });

  it("free ones first, the others without a price, one with no price not at all; and never how many", async () => {
    const [none, some, unpriced, short] = await Promise.all([
      onlineBike(shop, 0),
      onlineBike(shop, 3),
      onlineBike(shop, 3, { amount: null }),
      onlineBike(shop, 3),
    ]);
    sqlValue(`update platform.products set min_days_advance = 7 where id = '${short.id}';`);
    const { read, time } = await choose(some.id);
    const shown = bikesOf(read, time, 1, new Date())!;
    const at = (id: string) => shown.bikes.findIndex((b) => b.id === id);
    expect(at(some.id)).toBeLessThan(at(none.id));
    expect(shown.bikes[at(none.id)]).toEqual({ id: none.id, name: expect.any(String), photo: null, total: null });
    expect(shown.bikes[at(short.id)]).toMatchObject({ total: null, minDays: 7 });
    expect(at(unpriced.id)).toBe(-1);
    expect(JSON.stringify(shown)).not.toMatch(/available|stock|"free"/);
    expect(await bookFromPage(booking(unpriced.id, "0"), deps)).toEqual({ ok: false, reason: "ask" });
    expect(await bookFromPage(booking(none.id, "130000"), deps)).toEqual({ ok: false, reason: "taken" });
  });

  it("one hour makes a day more: come back by the pickup's hour and pay a day less", async () => {
    const bike = (await onlineBike(shop, 1)).id;
    const { read, time } = await choose(bike, { from: wall(20), to: wall(25, "11:00") });
    expect(bikesOf(read, time, 1, new Date())).toMatchObject({ days: 6, shorter: { to: wall(25), days: 5 } });
    const exact = await choose(bike);
    expect(bikesOf(exact.read, exact.time, 1, new Date())).toMatchObject({ days: 5, shorter: null });
  });
});

describe("the price the customer saw (cure 3)", () => {
  it("another one now: the new price, nothing booked; accepted, it is booked", async () => {
    const bike = (await onlineBike(shop, 2)).id;
    price(shop, bike, "vehicle", 30000, 200000);
    const before = written(shop);
    const ask = booking(bike, "130000");
    expect(await bookFromPage(ask, deps)).toEqual({ ok: false, reason: "price", total: "150000" });
    expect(written(shop)).toBe(before);
    expect(orderOf(await bookFromPage({ ...ask, seen: "150000" }, deps))).toBe("150000 1");
  });

  it("the browser's total is never the price", async () => {
    const bike = (await onlineBike(shop, 2)).id;
    for (const seen of ["0", "1", "", "-130000", "130000.0", "x"])
      expect(await bookFromPage(booking(bike, seen), deps)).toMatchObject({ reason: "price", total: "130000" });
  });
});

describe("the last bike and a lost answer (cures 4 and 5)", () => {
  it("sent again, also at the same moment: the same code; with another hotel: ask", async () => {
    const bike = (await onlineBike(shop, 1)).id;
    const ask = booking(bike, "130000");
    const answers = await Promise.all([bookFromPage(ask, deps), bookFromPage(ask, deps)]);
    expect(answers[0]).toMatchObject({ ok: true });
    expect(answers[1]).toEqual(answers[0]);
    expect(await bookFromPage(ask, deps)).toEqual(answers[0]);
    expect(
      await bookFromPage({ ...ask, customer: { ...ask.customer, hotel: "Other" } }, deps),
    ).toEqual({ ok: false, reason: "ask" });
    expect(await bookFromPage(booking(bike, "130000"), deps)).toEqual({ ok: false, reason: "taken" });
  });
});

describe("the booking door raises an error", () => {
  it("one that says no (P0001, 22023): ask, and nothing is unsure; any other: thrown, and it may have arrived", async () => {
    const bike = (await onlineBike(shop, 1)).id;
    const answers = (error: { code: string; message: string }) =>
      bookFromPage(booking(bike, "130000"), {
        ...deps,
        doors: { rpc: async (fn, args) => (fn === "book_from_page" ? { data: null, error } : doors.rpc(fn, args)) },
      });
    for (const code of ["P0001", "22023"])
      expect(await answers({ code, message: "bad_input" }), code).toEqual({ ok: false, reason: "ask" });
    expect(await answers({ code: "P0001", message: "charge_rules_changed" })).toEqual({ ok: false, reason: "try_again" });
    expect(await answers({ code: "55P03", message: "" })).toEqual({ ok: false, reason: "try_again" });
    await expect(answers({ code: "XX000", message: "" })).rejects.toMatchObject({ code: "XX000" });
  });
});

describe("what the page never offered", () => {
  it("closed hours, a time in between, too soon, too long, too many, an extra of another bike", async () => {
    const [bike, second] = [(await onlineBike(shop, 5)).id, (await onlineBike(shop, 5)).id];
    const theirs = await extra(shop, second);
    const before = written(shop);
    const tries: [Partial<PageBooking>, string][] = [
      [{ times: { from: wall(20, "08:00"), to: wall(25) } }, "dates"],
      [{ times: { from: wall(20, "18:00"), to: wall(25) } }, "dates"],
      [{ times: { from: wall(20, "10:10"), to: wall(25) } }, "dates"],
      [{ times: { from: wall(-1), to: wall(2) } }, "dates"],
      [{ times: { from: wall(25), to: wall(20) } }, "dates"],
      [{ times: { from: wall(20), to: wall(35) } }, "ask"],
      [{ bikes: 3 }, "ask"],
      [{ bikes: 0 }, "ask"],
      [{ bikes: 1.5 }, "ask"],
      [{ extras: [theirs] }, "ask"],
      [{ bike: randomUUID() }, "ask"],
      [{ shop: "no-such-shop" }, "ask"],
    ];
    for (const [more, reason] of tries)
      expect(await bookFromPage(booking(bike, "130000", more), deps), JSON.stringify(more)).toEqual({
        ok: false,
        reason,
      });
    expect(written(shop)).toBe(before);
  });

  it("a limit says the same as any other: nobody learns that a phone is known", async () => {
    const bike = (await onlineBike(shop, 9)).id;
    const ask = booking(bike, "130000");
    for (let n = 0; n < 2; n++)
      expect(await bookFromPage({ ...ask, key: randomUUID() }, deps)).toMatchObject({ ok: true });
    expect(await bookFromPage({ ...ask, key: randomUUID() }, deps)).toEqual({ ok: false, reason: "ask" });
  });

  it("five from one home, however its newer address ends", async () => {
    const bike = (await onlineBike(shop, 9)).id;
    const from = (end: string) => booking(bike, "130000", { address: `2001:db8:77:4400::${end}` });
    for (let n = 1; n <= 5; n++) expect(await bookFromPage(from(String(n)), deps)).toMatchObject({ ok: true });
    expect(await bookFromPage(from("6"), deps)).toEqual({ ok: false, reason: "ask" });
  });
});

describe("a marked word in every field", () => {
  it("is on the customer, and in no log, no hash table and no answer", async () => {
    const WORD = "quittenbrot";
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const bike = (await onlineBike(shop, 1)).id;
    // Brought to the hotel: without it the hotel would not be passed on at all.
    const extras = [await extra(shop, bike, { amount: 20000, where: true })];
    const customer = {
      name: `${WORD} name`, phone: newPhone(), email: `${WORD}@example.test`, hotel: `${WORD} hotel`, language: "en" as const,
    };
    const answers = [
      await bookFromPage(booking(bike, "1", { extras, customer }), deps),
      await bookFromPage(booking(bike, "150000", { extras, customer }), deps),
      await bookFromPage(booking(bike, "150000", { extras, customer }), deps),
      await bookFromPage(booking(bike, "150000", { extras, customer: { ...customer, email: `${WORD}@` } }), deps).catch(String),
      await bookFromPage(booking(WORD, WORD, { customer, extras: [WORD], key: WORD }), deps).catch(String),
      await readPage(WORD, {}, deps),
    ];
    expect(answers.filter((a) => a && typeof a === "object" && a.ok)).toHaveLength(1);
    expect(JSON.stringify(answers)).not.toContain(WORD);
    expect(JSON.stringify(logs.map((spy) => spy.mock.calls))).not.toContain(WORD);
    expect(sqlValue(`select count(*) from platform.customers where tenant_id = '${shop.id}'
      and full_name = '${WORD} name' and local_address = '${WORD} hotel';`)).toBe("1");
    expect(sqlValue(`select count(*) from platform_private.booking_page_requests r where r::text like '%${WORD}%';`)).toBe("0");
  });
});
