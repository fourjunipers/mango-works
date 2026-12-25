/**
 * The booking page's server side, without a database: the days and times
 * that can be tapped, whose address counts as whose, what a stranger is told,
 * and that nothing typed comes back in an error. With the real doors:
 * apps/platform/tests/db/booking-page-server.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import {
  addressGroup,
  bookFromPage,
  canBeTapped,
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
  shop: { name: "Shop", currency: "THB", locale: "th-TH", cancel_text: null, pay_share_bp: null },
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
