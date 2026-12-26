/**
 * The booking page's server side, without a database: the days and times
 * that can be tapped, whose address counts as whose, what a stranger is told,
 * and that nothing typed comes back in an error. With the real doors:
 * apps/platform/tests/db/booking-page-server.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import {
  addressGroup,
  bikesOf,
  bookFromPage,
  canBeTapped,
  choiceOf,
  firstTimes,
  openDays,
  timeOfWall,
  type PageBooking,
  type PageDoors,
  type PageRead,
} from "./booking-page";

const ZONE = "Asia/Bangkok";
// Monday 11 January 2027, 08:10 at the shop.
const now = new Date("2027-01-11T01:10:00Z");
const read = (location: Partial<NonNullable<PageRead["inputs"]>["location"]> = {}): PageRead => ({
  ok: true,
  shop: { name: "Shop", currency: "THB", locale: "th-TH", cancel_text: null },
  place: { address: null, maps_url: null, phone: null, whatsapp: null },
  limits: { bikes: 2, days: 14, months_ahead: 6 },
  vehicles: [],
  extras: [],
  inputs: {
    shop: { currency: "THB", allow_overbooking: false, hold_minutes: 15, buffer_before_minutes: null, buffer_after_minutes: 0 },
    location: {
      id: "place", timezone: ZONE, min_notice_hours: 24, booking_cutoff_minutes: null,
      min_days_advance: null, min_days_walkin: null,
      // Closed on Sundays, half a day on Saturdays.
      hours: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, open: "09:00:00", close: "18:00:00" }))
        .concat([{ weekday: 6, open: "09:15:00", close: "12:45:00" }]),
      closures: [{ start_date: "2027-01-13", end_date: "2027-01-13", repeats_yearly: false }],
      ...location,
    },
    products: [],
  },
  pricing: { settings: null, products: [], seasons: [], extras: [] },
  rules: { version: 1, day_counting: "periods_24h", grace_minutes: 0, late_hourly: false },
  dates: null,
  stock: null,
  repeat: null,
});

describe("the days and times that can be tapped", () => {
  const days = openDays(read(), now);
  const day = (date: string) => days.find((d) => d.date === date);

  it("only open days; the last pickup is half an hour before closing, the return until closing", () => {
    expect(day("2027-01-14")).toEqual({
      date: "2027-01-14",
      pickup: { first: "09:00", last: "17:30" },
      back: { first: "09:00", last: "18:00" },
    });
    expect(day("2027-01-13"), "a closed day").toBeUndefined();
    expect(day("2027-01-17"), "a Sunday").toBeUndefined();
    // Odd hours: only the half hours inside them.
    expect(day("2027-01-16")).toMatchObject({ pickup: { first: "09:30", last: "12:00" }, back: { last: "12:30" } });
  });

  it("the notice: today can't be a pickup, tomorrow from the half hour after it", () => {
    expect(day("2027-01-11")?.pickup).toBeNull();
    expect(day("2027-01-12")?.pickup).toEqual({ first: "09:00", last: "17:30" });
    const later = openDays(read(), new Date("2027-01-11T04:10:00Z"));
    expect(later.find((d) => d.date === "2027-01-12")?.pickup).toEqual({ first: "11:30", last: "17:30" });
  });

  it("6 months ahead for the pickup, the longest rental after it for the return", () => {
    expect(day("2027-07-09")?.pickup).not.toBeNull();
    expect(day("2027-07-12")).toMatchObject({ pickup: null, back: { first: "09:00" } });
    expect(day("2027-07-26")).toBeUndefined();
  });

  it("the last pickup day is the database's own: six months after 31 August is the end of February", () => {
    const always = { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, open: "09:00:00", close: "18:00:00" })) };
    const last = openDays(read(always), new Date("2026-08-31T15:00:00Z")).filter((d) => d.pickup).at(-1);
    expect(last?.date).toBe("2027-02-28");
  });

  it("no opening hours, or no bike online: nothing to tap", () => {
    expect(openDays(read({ hours: [] }), now)).toEqual([]);
    expect(openDays({ ...read(), inputs: null }, now)).toEqual([]);
    expect(firstTimes([])).toBeNull();
  });

  it("chosen already: the next open day at ten, back the open day after", () => {
    expect(firstTimes(days)).toEqual({ from: "2027-01-12T10:00", to: "2027-01-14T10:00" });
    expect(canBeTapped(days, firstTimes(days)!)).toBe(true);
  });

  it("anything else typed into the address is not a time", () => {
    const ok = { from: "2027-01-14T10:00", to: "2027-01-15T10:00" };
    expect(canBeTapped(days, ok)).toBe(true);
    for (const wrong of [
      { ...ok, from: "2027-01-14T18:00" },
      { ...ok, from: "2027-01-14T10:15" },
      { ...ok, from: "2027-01-14T08:30" },
      { ...ok, to: "2027-01-17T10:00" },
      { ...ok, to: ok.from },
      { ...ok, to: "2027-01-12T10:00" },
      { ...ok, from: "2027-01-14" },
      { ...ok, from: "nonsense" },
    ])
      expect(canBeTapped(days, wrong), JSON.stringify(wrong)).toBe(false);
  });

  it("the shop's clock, wherever the server or the phone is", () => {
    expect(timeOfWall({ from: "2027-01-14T10:00", to: "2027-01-15T10:00" }, ZONE)).toEqual({
      start: new Date("2027-01-14T03:00:00Z"),
      end: new Date("2027-01-15T03:00:00Z"),
    });
  });
});

describe("whose internet address counts as whose", () => {
  it("IPv4 whole, IPv6 by the home network, anything else together", () => {
    expect(addressGroup("203.0.113.7")).toBe("203.0.113.7");
    expect(addressGroup("::ffff:203.0.113.7")).toBe("203.0.113.7");
    const home = addressGroup("2001:db8:12:3400::1");
    expect(addressGroup("2001:db8:12:34ff:aaaa:bbbb:cccc:dddd")).toBe(home);
    expect(addressGroup("2001:0DB8:0012:3400:0:0:0:9")).toBe(home);
    expect(addressGroup("2001:db8:12:3500::1")).not.toBe(home);
    for (const odd of ["", "unknown", "1.2.3", "::g", "1:2:3"]) expect(addressGroup(odd)).toBe("unknown");
  });
});

describe("nothing that was typed comes back", () => {
  const WORD = "zwiebelkuchen";
  const request: PageBooking = {
    shop: "shop", key: "7d1c1f6e-0000-4000-8000-000000000001",
    times: { from: "2027-01-14T10:00", to: "2027-01-15T10:00" },
    bike: "bike", bikes: 1, extras: [], seen: "1", address: `${WORD}`,
    customer: { name: WORD, phone: WORD, email: WORD, hotel: WORD, language: "en" },
  };
  const secret = "ab".repeat(32);

  it("an error of the database carries its code alone; the first call holds no word of it", async () => {
    const sent: unknown[] = [];
    const doors: PageDoors = {
      rpc: vi.fn(async (_fn, args) => {
        sent.push(args);
        return { data: null, error: { code: "XX000", message: `bad ${WORD}` } };
      }),
    };
    const error = await bookFromPage(request, { secret, doors, now: () => now }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "XX000" });
    expect(String((error as Error).stack)).not.toContain(WORD);
    expect(JSON.stringify(sent)).not.toContain(WORD);
  });

  it("a page that is off, and a booking the page never offered, are one answer: ask", async () => {
    const answers = async (data: unknown) =>
      bookFromPage(request, { secret, doors: { rpc: async () => ({ data, error: null }) }, now: () => now });
    expect(await answers({ ok: false, reason: "not_found" })).toEqual({ ok: false, reason: "ask" });
    expect(await answers({ ...read(), repeat: { other: true } })).toEqual({ ok: false, reason: "ask" });
    expect(await answers({ ...read(), stock: [] })).toEqual({ ok: false, reason: "ask" });
    expect(await answers({ ...read(), repeat: { code: "K7M2QX" } })).toEqual({ ok: true, code: "K7M2QX" });
  });
});

// Migration 20270101003920: "Ask where to bring it", a tick on a service, and
// the photo of a model. The counter adds a service once, whatever the number
// of bikes; so does the page, for a service with the tick.
describe("a service that is brought somewhere, and one that is not", () => {
  const time = timeOfWall({ from: "2027-01-14T10:00", to: "2027-01-16T10:00" }, ZONE);
  const PHOTO = "c".repeat(64);
  const price = (id: string, type: "vehicle" | "gear" | "service", minor: string) => ({
    product_id: id, product_name: id, product_type: type, currency: "THB",
    pricing_method: "fixed" as const, price_amount: minor, price_period: null, base_amount: null,
    long_stay_day: null, deposit: null, replacement_price: null, taxable: false, tax_rate_bp: null,
    tax_profile_id: null, tax_profile_name: null, template: null,
  });
  const offered = (id: string, type: "gear" | "service", included: number, n: number) => ({
    product_id: "bike", extra_product_id: id, extra_product_type: type, included_quantity: included,
    max_quantity: 1, sort_position: n, every_vehicle: false,
  });
  const inputsOf = (id: string, type: "vehicle" | "gear" | "service") => ({
    product_id: id, type, buffer_before_minutes: null, buffer_after_minutes: null,
    min_days_advance: null, min_days_walkin: null, listing: null,
  });
  const stockOf = (id: string, type: "vehicle" | "gear" | "service") => ({
    product_id: id, location_id: "place", type, stock: 5, free: 5, shortage_demand: 0, available: 5,
    unlimited: type === "service", marketplace: null,
  });
  /** One bike at 1,000 baht, a delivery at 200, border papers at 300. */
  const page = (tick: boolean, included = 0): PageRead => {
    const base = read({ min_notice_hours: 0 });
    return {
      ...base,
      vehicles: [{ id: "bike", name: "Bike", photo: PHOTO }],
      extras: [
        { id: "delivery", name: "Delivery", type: "service", damage_cover: false, asks_where_to: tick },
        { id: "papers", name: "Border papers", type: "service", damage_cover: false, asks_where_to: false },
      ],
      inputs: {
        ...base.inputs!,
        products: [inputsOf("bike", "vehicle"), inputsOf("delivery", "service"), inputsOf("papers", "service")],
      },
      pricing: {
        settings: {
          currency: "THB", rounding_step: null, tax_inclusive: true, coupons_enabled: false,
          deposit_mode: "none", deposit_percent_bp: null, deposit_amount: null, default_tax_profile_id: null,
        },
        products: [price("bike", "vehicle", "100000"), price("delivery", "service", "20000"), price("papers", "service", "30000")],
        seasons: [],
        extras: [offered("delivery", "service", included, 0), offered("papers", "service", 0, 1)],
      },
      stock: [stockOf("bike", "vehicle"), stockOf("delivery", "service"), stockOf("papers", "service")],
    };
  };
  const extrasFor = (tick: boolean, bikes: number, included = 0) =>
    choiceOf(page(tick, included), time, { bike: "bike", bikes }, now)!.extras;

  it("with the tick it asks for the hotel; without it, it doesn't", () => {
    expect(extrasFor(true, 1).map((e) => [e.id, e.hotel])).toEqual([["delivery", true], ["papers", false]]);
    expect(extrasFor(false, 1).map((e) => e.hotel)).toEqual([false, false]);
  });

  it("with the tick it is charged once: 200 with one bike and with two; the papers are for each bike", () => {
    expect(extrasFor(true, 1).map((e) => e.adds)).toEqual(["20000", "30000"]);
    expect(extrasFor(true, 2).map((e) => e.adds)).toEqual(["20000", "60000"]);
    expect(extrasFor(false, 2).map((e) => e.adds), "no tick: as before").toEqual(["40000", "60000"]);
    const both = choiceOf(page(true), time, { bike: "bike", bikes: 2 }, now)!;
    expect(both.sets.map((s) => s.total)).toEqual(["200000", "220000", "260000", "280000"]);
  });

  it("with the tick and included in the price: it can be ticked at 0, so that the hotel is asked for", () => {
    const choice = choiceOf(page(true, 1), time, { bike: "bike", bikes: 2 }, now)!;
    expect(choice.included).toEqual([]);
    expect(choice.extras[0]).toEqual({ id: "delivery", name: "Delivery", adds: "0", hotel: true });
    // Without the tick it comes along by itself, as before.
    const plain = choiceOf(page(false, 1), time, { bike: "bike", bikes: 2 }, now)!;
    expect(plain.included).toEqual([{ name: "Delivery", quantity: 2 }]);
  });

  const request = (more: Partial<PageBooking>): PageBooking => ({
    shop: "shop", key: "7d1c1f6e-0000-4000-8000-000000000001",
    times: { from: "2027-01-14T10:00", to: "2027-01-16T10:00" },
    bike: "bike", bikes: 2, extras: ["delivery"], seen: "220000", address: "203.0.113.7",
    customer: { name: "A", phone: "+49171123456", email: "a@example.com", hotel: "Hotel", language: "en" },
    ...more,
  });
  const book = async (tick: boolean, more: Partial<PageBooking>) => {
    const sent: Record<string, unknown>[] = [];
    const doors: PageDoors = {
      rpc: async (fn, args) => {
        if (fn === "book_from_page") sent.push(args);
        return { data: fn === "book_from_page" ? { ok: true, code: "K7M2QX" } : page(tick), error: null };
      },
    };
    const answer = await bookFromPage(request(more), { secret: "ab".repeat(32), doors, now: () => now });
    const booked = sent[0]?.p_booking as
      | { lines: Record<string, unknown>[]; customer: { local_address: string | null } }
      | undefined;
    return { answer, lines: booked?.lines, hotel: booked?.customer.local_address };
  };

  it("what is booked is what was shown: one delivery for two bikes", async () => {
    const { answer, lines } = await book(true, {});
    expect(answer).toEqual({ ok: true, code: "K7M2QX" });
    // A line for each bike, and the one delivery with the first.
    expect(lines!.map((l) => [l.product_id, l.quantity])).toEqual([["bike", 1], ["bike", 1], ["delivery", 1]]);
  });

  it("no hotel: refused with the tick, booked without it", async () => {
    const customer = { ...request({}).customer, hotel: null };
    expect((await book(true, { customer })).answer).toEqual({ ok: false, reason: "hotel" });
    expect((await book(false, { customer, seen: "240000" })).answer).toEqual({ ok: true, code: "K7M2QX" });
  });

  it("ticked while the page was open: the new price is said first, then the hotel is asked for", async () => {
    const customer = { ...request({}).customer, hotel: null };
    // Two bikes saw 400 for the delivery, and no box for a hotel.
    expect((await book(true, { customer, seen: "240000" })).answer).toEqual({ ok: false, reason: "price", total: "220000" });
    expect((await book(true, { customer })).answer).toEqual({ ok: false, reason: "hotel" });
  });

  it("a hotel is passed on only when a ticked extra asks for one", async () => {
    expect((await book(true, {})).hotel).toBe("Hotel");
    expect((await book(true, { extras: ["papers"], seen: "260000" })).hotel, "another extra").toBeNull();
    expect((await book(true, { extras: [], seen: "200000" })).hotel, "no extra").toBeNull();
    expect((await book(false, { seen: "240000" })).hotel, "the tick is gone").toBeNull();
  });

  it("a bike's photo is named by its content, on both screens; none is null", () => {
    expect(bikesOf(page(true), time, 1, now)!.bikes[0].photo).toBe(PHOTO);
    expect(choiceOf(page(true), time, { bike: "bike", bikes: 1 }, now)!.photo).toBe(PHOTO);
    const none = { ...page(true), vehicles: [{ id: "bike", name: "Bike", photo: null }] };
    expect(bikesOf(none, time, 1, now)!.bikes[0].photo).toBeNull();
    expect(choiceOf(none, time, { bike: "bike", bikes: 1 }, now)!.photo).toBeNull();
  });
});
