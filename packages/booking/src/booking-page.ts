import "server-only";
import { createHmac } from "node:crypto";
import { isShopClosedOn } from "@mango/core/closures";
import { rentalDays } from "@mango/core/rental-days";
import { fromWallClock, toWallClock } from "@mango/core/zoned";
import type { AvailabilityRow, BookingInputs } from "./booking-inputs";
import {
  decideOnline,
  type OnlineBookingRequest,
  type OnlineDecision,
  type OnlineRefusal,
} from "./book-online";
import { rulesFromStored, type StoredChargeRules } from "./charge-rules";
import { door, failed, type PageDeps } from "./page-doors";
import { openPaying, payNow, paySums, stopPaying, type PayAnswer, type PaySums, type ToPay } from "./page-pay";
import { extrasOf, type PricingInputs } from "./pricing-inputs";
import { isChargeRulesChanged, isOrderTryAgain } from "./try-again";

/**
 * The shop's own booking page, /book/<shop> (online-booking.md, part 3).
 *
 * **The one way the page reads and books: two doors** (migration
 * 20270101003900), with a secret of their own and no master key (a third,
 * for the photos, is @mango/db/product-photos's). `show_booking_page`
 * answers everything there is to list and price in one call;
 * `book_from_page` writes the customer and the order together, or neither.
 * What is shown and what is booked is one decision, decideOnline()
 * (./book-online.ts), over what the first door answered; the database asks
 * its own part again under its locks.
 *
 * What the first door answers stays on the server: it holds how many are
 * free. bikesOf() and choiceOf() make what the browser may have.
 */

export type PageRead = {
  ok: true;
  shop: { name: string; currency: string; locale: string; cancel_text: string | null;
    /** What is paid when booking, in hundredths of a percent of everything; null: nothing. */
    pay_share_bp?: number };
  place: { address: string | null; maps_url: string | null; phone: string | null; whatsapp: string | null };
  limits: { bikes: number; days: number; months_ahead: number };
  /** `photo` names its content (@mango/db/product-photos). Null: none. */
  vehicles: { id: string; name: string; photo: string | null }[];
  extras: {
    id: string;
    name: string;
    type: "gear" | "service";
    damage_cover: boolean;
    /** The owner's tick "Ask where to bring it". */
    asks_where_to: boolean;
  }[];
  /** Null: the shop offers no bike online. */
  inputs: BookingInputs | null;
  pricing: PricingInputs;
  rules: StoredChargeRules;
  dates: "too_long" | "too_far" | null;
  stock: AvailabilityRow[] | null;
  /**
   * What this key booked before. `pay`: held, and still to be paid; `look`: ask
   * how it stands; `ended`: nothing was paid in time, and nothing is booked.
   */
  repeat: { code: string; pay?: ToPay } | { look: true } | { ended: true } | { other: true } | null;
};

export type PageTime = { start: Date; end: Date };

export type { PageDeps, PageDoors } from "./page-doors";

/** The page of the shop at that address, or null: there is none, or it is off. */
export async function readPage(
  shop: string,
  ask: { time?: PageTime | null; repeat?: { key: string; fingerprint: string } },
  deps: PageDeps,
): Promise<PageRead | null> {
  const { data, error } = await door(deps, "show_booking_page", {
    p_shop: shop,
    p_ask: {
      ...(ask.time
        ? { starts_at: ask.time.start.toISOString(), ends_at: ask.time.end.toISOString() }
        : {}),
      ...(ask.repeat ? { repeat: ask.repeat } : {}),
    },
  });
  if (error) throw failed("show_booking_page", error.code);
  const answer = data as PageRead | { ok: false };
  return answer.ok ? answer : null;
}

// ------------------------------------------------------------- days and times

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** The page's clock goes in half hours, and the last pickup is one before closing. */
export const STEP_MINUTES = 30;

/** An open day at the shop: its first and last pickup and return, "09:00". */
export type OpenDay = {
  date: string;
  /** Null: too late to pick up that day, or too soon. */
  pickup: { first: string; last: string } | null;
  back: { first: string; last: string };
};

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const timeOf = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const dateOf = (wall: number) => new Date(wall).toISOString().slice(0, 10);

/**
 * The days that can be tapped, from today to the furthest pickup and the
 * longest rental after it: open that weekday, not on a closed day, and after
 * the shop's notice. Every one of them is asked again by offer().
 */
export function openDays(read: PageRead, now: Date): OpenDay[] {
  if (!read.inputs) return [];
  const { location } = read.inputs;
  const zone = location.timezone;
  const today = Math.floor(toWallClock(now, zone) / DAY) * DAY;
  // The first moment a pickup can be, rounded up to the page's clock.
  const step = STEP_MINUTES * MINUTE;
  const earliest =
    Math.ceil(
      toWallClock(new Date(now.getTime() + (location.min_notice_hours ?? 0) * 60 * MINUTE), zone) / step,
    ) * step;
  // As the database adds months: from 31 August to the last day of February.
  const until = new Date(today);
  until.setUTCMonth(until.getUTCMonth() + read.limits.months_ahead);
  if (until.getUTCDate() !== new Date(today).getUTCDate()) until.setUTCDate(0);
  const days: OpenDay[] = [];
  for (let wall = today; wall <= until.getTime() + read.limits.days * DAY; wall += DAY) {
    const date = dateOf(wall);
    const hours = location.hours.find((h) => h.weekday === new Date(wall).getUTCDay());
    if (!hours || isShopClosedOn(location.closures, date)) continue;
    const open = Math.ceil(minutesOf(hours.open) / STEP_MINUTES) * STEP_MINUTES;
    const close = Math.floor(minutesOf(hours.close) / STEP_MINUTES) * STEP_MINUTES;
    if (close < open) continue;
    const first = Math.max(open, (earliest - wall) / MINUTE);
    const last = close - STEP_MINUTES;
    days.push({
      date,
      pickup:
        first <= last && wall <= until.getTime() ? { first: timeOf(first), last: timeOf(last) } : null,
      back: { first: timeOf(open), last: timeOf(close) },
    });
  }
  return days;
}

/** "2027-01-11T11:00" on the shop's clock, as the page's address has it. */
export type WallTimes = { from: string; to: string };
const WALL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

const within = (time: string, span: { first: string; last: string } | null) =>
  span !== null &&
  minutesOf(time) % STEP_MINUTES === 0 &&
  minutesOf(time) >= minutesOf(span.first) &&
  minutesOf(time) <= minutesOf(span.last);

/** Whether both can be tapped, and the return is after the pickup. */
export function canBeTapped(days: readonly OpenDay[], times: WallTimes): boolean {
  if (!WALL.test(times.from) || !WALL.test(times.to) || times.to <= times.from) return false;
  const day = (text: string) => days.find((d) => d.date === text.slice(0, 10));
  return (
    within(times.from.slice(11), day(times.from)?.pickup ?? null) &&
    within(times.to.slice(11), day(times.to)?.back ?? null)
  );
}

/** The next open day at ten, or as near to it as the shop is open; back a day later. */
export function firstTimes(days: readonly OpenDay[]): WallTimes | null {
  const near = (span: { first: string; last: string }, wanted: string) =>
    wanted < span.first ? span.first : wanted > span.last ? span.last : wanted;
  const start = days.find((day) => day.pickup);
  if (!start) return null;
  const time = near(start.pickup!, "10:00");
  const end = days.find((day) => day.date > start.date);
  return end ? { from: `${start.date}T${time}`, to: `${end.date}T${near(end.back, time)}` } : null;
}

export function timeOfWall(times: WallTimes, zone: string): PageTime {
  const at = (text: string) => fromWallClock(Date.parse(`${text}:00Z`), zone);
  return { start: at(times.from), end: at(times.to) };
}
const wallOf = (instant: Date, zone: string) =>
  new Date(toWallClock(instant, zone)).toISOString().slice(0, 16);

// ------------------------------------------------------------ bikes and prices

/** The bike, and what comes with it for nothing where there is some left. */
type Wanted = { bike: string; bikes: number; extras: readonly string[] };

function requestOf(read: PageRead, time: PageTime, wanted: Wanted): OnlineBookingRequest {
  const asks = new Set(read.extras.filter(asksHotel).map((extra) => extra.id));
  const included = extrasOf(read.pricing, wanted.bike)
    // One that asks where to is ticked, not sent along unasked.
    .filter((row) => row.included_quantity > 0 && !asks.has(row.extra_product_id))
    .map((row) => ({ id: row.extra_product_id, quantity: row.included_quantity * wanted.bikes }))
    .filter(({ id, quantity }) => {
      const row = read.stock?.find((s) => s.product_id === id);
      return row !== undefined && (row.unlimited || (row.available ?? 0) >= quantity);
    });
  return {
    // The doors find the shop by the page's address; no id of it is known here.
    tenantId: "",
    locationId: read.inputs!.location.id,
    channel: "booking_page",
    mode: "instant",
    lines: [
      { productId: wanted.bike, quantity: wanted.bikes, ...time },
      // A chosen extra is one with each bike. One that asks where to is one
      // for the whole booking, as the counter adds it (new-order-form.tsx):
      // so the page, the booking and the counter have one price for it.
      ...[...included, ...wanted.extras.map((id) => ({ id, quantity: asks.has(id) ? 1 : wanted.bikes }))].map(
        ({ id, quantity }) => ({ productId: id, quantity, parent: 0, ...time }),
      ),
    ],
  };
}

/** May it be booked, is it free, and what does it cost: shown and booked by this. */
function decide(read: PageRead, time: PageTime, wanted: Wanted, now: Date) {
  const request = requestOf(read, time, wanted);
  return decideOnline(
    request,
    {
      inputs: read.inputs!,
      availability: request.lines.map(
        (line) => read.stock!.find((row) => row.product_id === line.productId)!,
      ),
      pricing: read.pricing,
      coupon: null,
      completedRentals: 0,
      rules: rulesFromStored(read.rules),
    },
    now,
  );
}
const totalOf = (decided: OnlineDecision) => decided.quote.totals.total;

const daysOf = (read: PageRead, time: PageTime) =>
  rentalDays(time.start, time.end, {
    timeZone: read.inputs!.location.timezone,
    rules: { dayCounting: rulesFromStored(read.rules).dayCounting },
  });

export type PageBike = {
  id: string;
  name: string;
  /** Minor units. Null: not free, or too short a rental for this bike. */
  total: string | null;
  /** The shortest rental of this bike, when the time is shorter. */
  minDays?: number;
  photo: string | null;
};
export type PageBikes = {
  days: number;
  /** Free ones first, each in the shop's own order. Never how many. */
  bikes: PageBike[];
  /** One hour makes a day more: come back by `to` and pay a day less. */
  shorter: { to: string; days: number } | null;
};

/** The bikes for a time. Null: that time can't be booked at all. */
export function bikesOf(read: PageRead, time: PageTime, bikes: number, now: Date): PageBikes | null {
  if (!read.inputs || !read.stock) return null;
  const listed: PageBike[] = [];
  for (const { id, name, photo } of read.vehicles) {
    const decided = decide(read, time, { bike: id, bikes, extras: [] }, now);
    if (decided.ok) listed.push({ id, name, photo, total: String(totalOf(decided)) });
    else if (decided.reason === "unavailable") listed.push({ id, name, photo, total: null });
    else if (decided.reason === "too_short") {
      const own = read.inputs.products.find((p) => p.product_id === id)?.min_days_advance;
      listed.push({ id, name, photo, total: null, minDays: own ?? read.inputs.location.min_days_advance ?? 1 });
    }
    // No price yet: the shop isn't ready to rent it. Not shown.
    else if (decided.reason !== "cant_be_priced") return null;
  }
  const free = listed.filter((bike) => bike.total !== null);
  return {
    days: daysOf(read, time),
    bikes: [...free, ...listed.filter((bike) => bike.total === null)],
    shorter: shorterOf(read, time, bikes, free, now),
  };
}

function shorterOf(read: PageRead, time: PageTime, bikes: number, free: PageBike[], now: Date) {
  const zone = read.inputs!.location.timezone;
  const [from, to] = [wallOf(time.start, zone), wallOf(time.end, zone)];
  const by = `${to.slice(0, 11)}${from.slice(11)}`;
  if (by >= to || by <= from) return null;
  const sooner = timeOfWall({ from, to: by }, zone);
  const days = daysOf(read, sooner);
  if (days >= daysOf(read, time)) return null;
  const cheaper = free.some((bike) => {
    const decided = decide(read, sooner, { bike: bike.id, bikes, extras: [] }, now);
    return decided.ok && totalOf(decided) < BigInt(bike.total!);
  });
  return cheaper ? { to: by, days } : null;
}

/** The owner's tick "Ask where to bring it": the page asks for the hotel, and charges it once. */
const asksHotel = (extra: PageRead["extras"][number]) => extra.asks_where_to;

/** At most this many extras can be ticked: each set of ticks has its price ready, 32 in all. */
const MOST_EXTRAS = 5;

export type PageChoice = {
  id: string;
  name: string;
  photo: string | null;
  days: number;
  /** What comes with it for nothing: "2 × Helmet". */
  included: { name: string; quantity: number }[];
  /** What can be ticked, each with what it adds. `hotel`: it asks where to. */
  extras: { id: string; name: string; adds: string; hotel: boolean }[];
  /**
   * The sums for every set of ticks: sets[0] with none, bit n set for the
   * nth extra. Worked out here, so the page adds nothing up by itself.
   */
  sets: PageSums[];
};
export type PageSums = PaySums;

/** What can be ticked with this bike for this time. */
function tickable(read: PageRead, time: PageTime, wanted: Omit<Wanted, "extras">, now: Date) {
  const offered = new Map(extrasOf(read.pricing, wanted.bike).map((row) => [row.extra_product_id, row]));
  return read.extras
    .filter((extra) => {
      const row = offered.get(extra.id);
      return row && (row.included_quantity === 0 || asksHotel(extra)) && (row.max_quantity ?? 1) >= 1;
    })
    .filter(({ id }) => decide(read, time, { ...wanted, extras: [id] }, now).ok)
    .slice(0, MOST_EXTRAS);
}

/** Screen 2: one bike with its extras. Null: it isn't free, or can't be booked. */
export function choiceOf(
  read: PageRead,
  time: PageTime,
  wanted: Omit<Wanted, "extras">,
  now: Date,
): PageChoice | null {
  const bike = read.vehicles.find((v) => v.id === wanted.bike);
  if (!bike || !read.inputs || !read.stock) return null;
  const plain = decide(read, time, { ...wanted, extras: [] }, now);
  if (!plain.ok) return null;
  const extras = tickable(read, time, wanted, now);
  const sets: PageSums[] = [];
  for (let set = 0; set < 2 ** extras.length; set++) {
    const ticked = extras.filter((_, n) => set & (1 << n)).map((e) => e.id);
    const decided = decide(read, time, { ...wanted, extras: ticked }, now);
    if (!decided.ok) throw new Error("An extra can't be booked with the others");
    const [total, deposit] = [totalOf(decided), BigInt(decided.quote.deposit.amount)];
    const share = payNow(String(total), read.shop.pay_share_bp, read.shop.currency);
    sets.push(paySums(String(total), share, String(deposit)));
  }
  return {
    id: bike.id,
    name: bike.name,
    photo: bike.photo,
    days: daysOf(read, time),
    included: requestOf(read, time, { ...wanted, extras: [] })
      .lines.slice(1)
      .map((line) => ({
        name: read.extras.find((e) => e.id === line.productId)?.name ?? "",
        quantity: line.quantity,
      })),
    extras: extras.map((e, n) => ({
      id: e.id,
      name: e.name,
      adds: String(BigInt(sets[1 << n].total) - BigInt(sets[0].total)),
      hotel: asksHotel(e),
    })),
    sets,
  };
}

// --------------------------------------------------------------------- booking

export type PageCustomer = {
  name: string;
  phone: string;
  email: string;
  hotel: string | null;
  language: "en" | "th";
};
export type PageBooking = {
  shop: string;
  /** Made on the customer's phone, once per booking. */
  key: string;
  times: WallTimes;
  bike: string;
  bikes: number;
  extras: readonly string[];
  customer: PageCustomer;
  /** The total the customer saw, in minor units. Only ever compared. */
  seen: string;
  /** What the customer saw as paid now, in minor units; left out: nothing. Only ever compared. */
  seenNow?: string;
  /** The internet address the request came from. Kept as a hash, for a day. */
  address: string;
  /** The key of this browser's last booking that wasn't paid: let go of first. */
  before?: string | null;
};

export type PageAnswer =
  | { ok: true; code: string }
  | PayAnswer
  /** The price, or what of it is paid now, moved since: this is it (no `now`: nothing). Nothing was booked. */
  | { ok: false; reason: "price"; total: string; now?: string }
  | {
      ok: false;
      reason:
        /** Somebody was faster. */
        | "taken"
        /** That time can't be booked (any more). */
        | "dates"
        /** Something is brought to the hotel, and no hotel was named. */
        | "hotel"
        /** Nothing was written, send it again. */
        | "try_again"
        /** Everything else, in one sentence: ask on WhatsApp. */
        | "ask";
    };

/** What a stranger is told. A limit, an unknown bike, a wrong extra: all "ask". */
function told(reason: OnlineRefusal | string): PageAnswer {
  if (reason === "unavailable") return { ok: false, reason: "taken" };
  if (reason === "try_again") return { ok: false, reason: "try_again" };
  if (["outside_hours", "too_soon", "too_short"].includes(reason)) return { ok: false, reason: "dates" };
  return { ok: false, reason: "ask" };
}

/**
 * An internet address as the day's limit counts it: IPv4 whole, IPv6 by the
 * home network (the first 56 bits), because one home has a great many.
 */
export function addressGroup(address: string): string {
  const text = address.trim().toLowerCase().replace(/%.*$/, "");
  const four = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (four) return four[1];
  if (!/^[0-9a-f:]+$/.test(text) || !text.includes(":")) return "unknown";
  const [head, tail] = text.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups =
    tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  if (groups.length !== 8) return "unknown";
  const bits = groups.map((g) => g.padStart(4, "0")).join("");
  return `${bits.slice(0, 14)}/56`;
}

/** With a key of our own, so a stored hash can't be tried out against a list. */
const keyed = (secret: string, what: string, value: string) =>
  createHmac("sha256", Buffer.from(secret, "hex")).update(`mango-works booking ${what} v1\n${value}`).digest("hex");

/** One booking from the page. Refused means nothing was written. */
export async function bookFromPage(request: PageBooking, deps: PageDeps): Promise<PageAnswer> {
  const first = await bookOnce(request, deps);
  if (first !== "read_again") return first;
  const again = await bookOnce(request, deps);
  return again === "read_again" ? { ok: false, reason: "try_again" } : again;
}

async function bookOnce(
  request: PageBooking,
  deps: PageDeps,
): Promise<PageAnswer | "read_again"> {
  const { customer } = request;
  const extras = [...new Set(request.extras)].sort();
  const fingerprint = keyed(
    deps.secret,
    "contents",
    JSON.stringify([
      request.shop, request.times.from, request.times.to, request.bike, request.bikes, extras,
      customer.name, customer.phone, customer.email, customer.hotel,
    ]),
  );
  const repeat = { key: request.key, fingerprint };

  // The key first (a repeat finds its own booking, not "taken"); and the
  // shop's clock, which says what the two times are.
  const before = await readPage(request.shop, { repeat }, deps);
  if (!before?.inputs) return told("not_found");
  const { times } = request;
  const paying = {
    shop: request.shop, key: request.key, language: customer.language,
    back: `/book/${request.shop}?${new URLSearchParams({ ...times, n: String(request.bikes), bike: request.bike })}`,
  };
  if (before.repeat) {
    if ("look" in before.repeat) return { ok: true, look: request.key };
    if ("ended" in before.repeat) return { ok: false, reason: "not_paid" };
    if ("other" in before.repeat) return told("other_contents");
    const { code, pay } = before.repeat;
    if (!pay) return { ok: true, code };
    return deps.pay ? openPaying({ ...paying, code }, pay, deps) : told("no_payments");
  }
  // The shop takes money and this site can't: no bike is held for nothing.
  if (before.shop.pay_share_bp !== undefined && !deps.pay) return told("no_payments");
  // Never two held bookings for one browser. That one may have been paid.
  if (request.before && request.before !== request.key
    && (await stopPaying(request.shop, request.before, deps)) === "look") {
    return { ok: true, look: request.before };
  }
  const now = (deps.now ?? (() => new Date()))();
  if (!canBeTapped(openDays(before, now), request.times)) return told("outside_hours");
  const time = timeOfWall(request.times, before.inputs.location.timezone);
  const read = await readPage(request.shop, { time }, deps);
  if (!read?.inputs) return told("not_found");
  if (read.dates || !read.stock) return told(read.dates ?? "not_found");

  const wanted = { bike: request.bike, bikes: request.bikes, extras };
  if (
    !read.vehicles.some((v) => v.id === wanted.bike) ||
    !Number.isInteger(wanted.bikes) || wanted.bikes < 1 || wanted.bikes > read.limits.bikes
  ) {
    return told("not_online");
  }
  const plain = decide(read, time, { ...wanted, extras: [] }, now);
  if (!plain.ok) return told(plain.reason);
  const offered = tickable(read, time, wanted, now).map((e) => e.id);
  if (extras.some((id) => !offered.includes(id))) {
    // One of this bike's that ran out is "taken"; any other was never there.
    const own = extrasOf(read.pricing, wanted.bike).map((row) => row.extra_product_id);
    return told(extras.every((id) => own.includes(id)) ? "unavailable" : "not_online");
  }
  const decided = decide(read, time, wanted, now);
  if (!decided.ok) return told(decided.reason);
  const total = String(totalOf(decided));
  const { pay_share_bp: share, currency } = read.shop;
  const paidNow = payNow(total, share, currency);
  if (total !== request.seen || paidNow !== (request.seenNow ?? "0")) {
    return { ok: false, reason: "price", total, ...(paidNow === "0" ? {} : { now: paidNow }) };
  }
  // After the price: a tick set while the page was open can change both, and
  // the page then shows the new price together with the hotel's box.
  const brought = read.extras.some((e) => extras.includes(e.id) && asksHotel(e));
  if (brought && !customer.hotel) return { ok: false, reason: "hotel" };

  const { data, error } = await door(deps, "book_from_page", {
    p_shop: request.shop,
    p_booking: {
      ...repeat,
      address: keyed(deps.secret, "address", addressGroup(request.address)),
      customer: {
        full_name: customer.name,
        phone: customer.phone,
        email: customer.email,
        // Only for an extra that is brought there, whatever was sent.
        local_address: brought ? customer.hotel : null,
        language: customer.language,
      },
      lines: decided.order.lines,
      charges: decided.order.charges,
      ...(share === undefined ? {} : { share_bp: share }),
    },
  });
  if (error) {
    if (isOrderTryAgain(error)) return told("try_again");
    if (isChargeRulesChanged(error)) return "read_again";
    // The database said no: nothing was written, so nothing is unsure.
    if (error.code === "P0001" || error.code === "22023") return told("refused");
    throw failed("book_from_page", error.code);
  }
  const made = data as { ok: true; code: string; pay?: ToPay } | { ok: false; reason: string };
  // What the shop asks for moved since we read it: the price is compared anew.
  if (!made.ok) return made.reason === "share_changed" ? "read_again" : told(made.reason);
  return made.pay ? openPaying({ ...paying, code: made.code }, made.pay, deps) : { ok: true, code: made.code };
}
