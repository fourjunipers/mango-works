import "server-only";
import { currencyExponent } from "@mango/core/currency";
import { door, failed, type PageDeps } from "./page-doors";
import { isOrderTryAgain } from "./try-again";

/**
 * Paying when booking (card-hold-and-pay-when-booking.md, part B). The order
 * is held first, for 45 minutes; then a payment page is opened for it; the
 * books confirm it when the money is there, with no browser needed.
 *
 * **The booking's key is the customer's ticket**: random, made in the browser,
 * never shown. Everything here is found by it. A booking's code finds nothing.
 *
 * No amount comes from the browser: payNow() is only what the page SHOWS. What
 * is asked for is worked out by the database, under the order's row.
 *
 * The payment engine is handed in, so this package knows no provider.
 */
export type PagePay = {
  open(page: PayPage): Promise<
    | { ok: true; address: string }
    | {
        ok: false;
        reason:
          /** Paid, or being paid: ask how it stands. */
          | "look"
          /** We don't know. The same again opens the same page. */
          | "no_answer"
          /** The bike isn't held for long enough any more. */
          | "too_late"
          | "failed";
      }
  >;
  /** Asks the provider how a page stands and brings the books level. */
  look(pageId: string): Promise<void>;
  /** True: nobody can pay there any more, and the books know how it ended. */
  close(pageId: string): Promise<boolean>;
};
export type PayPage = {
  tenantId: string;
  orderId: string;
  shareBp: number;
  currency: string;
  code: string;
  language: "en" | "th";
  returnPath: string;
  backPath: string;
};

/** What a booking still has to be paid for, as the doors say it. Never leaves the server. */
export type ToPay = { tenant_id: string; order_id: string; share_bp: number; currency: string };

/**
 * What the page says is paid now, in minor units: the share of everything on
 * the order without the deposit, to the nearest whole unit of the currency,
 * half a unit up. The database works it out the same way
 * (open_payment_page()); booking-page-pay.test.ts holds the two together.
 */
export function payNow(total: string, shareBp: number | undefined, currency: string): string {
  if (shareBp === undefined) return "0";
  const all = BigInt(total);
  if (shareBp >= 10_000) return total;
  const unit = BigInt(10 ** currencyExponent(currency));
  const whole = BigInt(20_000) * unit;
  const share = ((all * BigInt(2 * shareBp) + BigInt(10_000) * unit) / whole) * unit;
  return String(share < all ? share : all);
}

export type PayAnswer =
  /** Go there and pay. */
  | { ok: true; pay: string; code?: undefined }
  /** It may be paid already: ask how the booking with this key stands. */
  | { ok: true; look: string; code?: undefined }
  | {
      ok: false;
      reason:
        /** The page didn't open; the bike is held. The same again. */
        | "no_page"
        /** The time to pay is over. Nothing is booked; start again. */
        | "not_paid"
        | "ask";
    };

/** The payment page of a booking that was just held, or was held a moment ago. */
export async function openPaying(
  booking: { shop: string; key: string; code: string; language: "en" | "th"; back: string },
  to: ToPay,
  deps: PageDeps,
): Promise<PayAnswer> {
  const { shop, key, code, language, back } = booking;
  const way = (how: "paid" | "stop") => `${back}${back.includes("?") ? "&" : "?"}${how}=${key}`;
  const opened = await deps.pay!.open({
    tenantId: to.tenant_id,
    orderId: to.order_id,
    shareBp: to.share_bp,
    currency: to.currency,
    code,
    language,
    returnPath: way("paid"),
    backPath: way("stop"),
  });
  if (opened.ok) return { ok: true, pay: opened.address };
  if (opened.reason === "look") return { ok: true, look: key };
  if (opened.reason === "no_answer") return { ok: false, reason: "no_page" };
  // The bike shouldn't wait 45 minutes for a page that won't open. If this
  // fails too, the hold runs out by itself.
  let stopped: "stopped" | "look" = "stopped";
  try {
    stopped = await stopPaying(shop, key, deps);
  } catch (error) {
    console.error(`booking page: a held booking wasn't let go (${(error as { code?: string }).code ?? "?"})`);
  }
  if (stopped === "look") return { ok: true, look: key };
  return { ok: false, reason: opened.reason === "too_late" ? "not_paid" : "ask" };
}

/** The shop's name and place for who has a booking's key, also while its page is off. Null: no such key. */
export async function shopForKey(
  shop: string,
  key: string,
  deps: PageDeps,
): Promise<{ shop: { name: string; currency: string }; place: PagePlace } | null> {
  const { data, error } = await door(deps, "booking_page_for_key", { p_shop: shop, p_key: key });
  if (error) throw failed("booking_page_for_key", error.code);
  const answer = data as { ok: true; shop: { name: string; currency: string }; place: PagePlace } | { ok: false };
  return answer.ok ? { shop: answer.shop, place: answer.place } : null;
}
export type PagePlace = { address: string | null; maps_url: string | null; phone: string | null; whatsapp: string | null };

/** How the booking with this key stands: all that screen 3 may know. */
export type PageStanding =
  /** No such key here, or older than a day. */
  | { state: "not_found" }
  /** Nothing was paid, and nothing is booked. */
  | { state: "not_paid" }
  /** It stood, and was canceled since. */
  | { state: "canceled"; code: string }
  /** It stood, and the shop made something else of it since. */
  | { state: "changed"; code: string }
  /** Held, and nothing was paid yet: it can be paid, or let go. */
  | { state: "waiting"; code: string }
  /** The provider says that money is on its way: don't pay again. */
  | { state: "checking"; code: string }
  /** We don't know yet: the provider hasn't answered. */
  | { state: "asking"; code: string }
  /** The money came when the bike was no longer held. */
  | { state: "too_late"; code: string; now: string }
  | ({ state: "booked"; code: string; bike: string; bikes: number; from: string; to: string } & PaySums);
export type PaySums = {
  total: string;
  /** Taken at pickup, given back at the return. */
  deposit: string;
  /** Due at pickup: what is left of the total, and the deposit. */
  bring: string;
  /** Paid, or to be paid, when booking. Both are missing where nothing is. */
  now?: string;
  /** What is left of the total. */
  rest?: string;
};

export function paySums(total: string, now: string, deposit: string): PaySums {
  const open = BigInt(total) - BigInt(now);
  const rest = open > BigInt(0) ? open : BigInt(0);
  const sums = { total, deposit, bring: String(rest + BigInt(deposit)) };
  return now === "0" ? sums : { ...sums, now, rest: String(rest) };
}

type Told =
  | { ok: false; reason: "not_found" }
  | {
      ok: true;
      state: Exclude<PageStanding["state"], "not_found">;
      code: string;
      bike: string;
      bikes: number;
      from: string;
      to: string;
      total: string;
      paid: string;
      deposit: string;
      /** The page to ask the provider about: this call's turn, once in 10 seconds. */
      look?: string;
      /** While it is "waiting". */
      pay?: ToPay;
    };

async function readStanding(shop: string, key: string, deps: PageDeps): Promise<Told> {
  const { data, error } = await door(deps, "booking_page_standing", { p_shop: shop, p_key: key });
  if (error) throw failed("booking_page_standing", error.code);
  return data as Told;
}

/** As the books say it, after asking the provider when it is this call's turn. */
async function askStanding(shop: string, key: string, deps: PageDeps): Promise<Told> {
  const told = await readStanding(shop, key, deps);
  if (!told.ok || !told.look || !deps.pay) return told;
  await deps.pay.look(told.look);
  return readStanding(shop, key, deps);
}

/**
 * "Go to payment": the payment page of the booking with this key, while it is
 * held and nothing was paid. Anything else: look how it stands.
 */
export async function payAgain(
  booking: { shop: string; key: string; language: "en" | "th" },
  deps: PageDeps,
): Promise<PayAnswer> {
  const { shop, key } = booking;
  const told = await askStanding(shop, key, deps);
  if (!told.ok || told.state !== "waiting" || !told.pay || !deps.pay) return { ok: true, look: key };
  return openPaying({ ...booking, code: told.code, back: `/book/${shop}` }, told.pay, deps);
}

export async function standingOf(shop: string, key: string, deps: PageDeps): Promise<PageStanding> {
  const told = await askStanding(shop, key, deps);
  if (!told.ok) return { state: "not_found" };
  const { state, code } = told;
  switch (state) {
    case "booked":
      return {
        state, code, bike: told.bike, bikes: told.bikes, from: told.from, to: told.to,
        ...paySums(told.total, told.paid, told.deposit),
      };
    case "too_late":
      return { state, code, now: told.paid };
    case "not_paid":
      return { state };
    default:
      return { state, code };
  }
}

/**
 * "Back", and a second try: the payment page is closed at the provider first,
 * and only then is the held booking canceled and its bike free. "look": it is
 * paid, being paid, or we can't tell. Then nothing was canceled.
 */
export async function stopPaying(shop: string, key: string, deps: PageDeps): Promise<"stopped" | "look"> {
  let closed = false;
  for (let tries = 0; tries < 2; ) {
    const { data, error } = await door(deps, "stop_booking_page_payment", { p_shop: shop, p_key: key });
    if (error) {
      if (!isOrderTryAgain(error)) throw failed("stop_booking_page_payment", error.code);
      tries += 1;
      continue;
    }
    const told = data as { ok: true } | { ok: false; reason: string; page_id?: string };
    if (told.ok || told.reason === "not_found") return "stopped";
    if (told.reason === "try_again") {
      tries += 1;
      continue;
    }
    if (told.reason !== "open" || !told.page_id || closed || !deps.pay) return "look";
    closed = true;
    if (!(await deps.pay.close(told.page_id))) return "look";
  }
  return "look";
}
