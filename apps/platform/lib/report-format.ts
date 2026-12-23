import { minorDecimal } from "./money";

/**
 * How the reports write what the database answered: an amount, a change in
 * per cent, a day, a time. Formatting only; nothing is added up here
 * (tests/reports-add-nothing.test.ts).
 */

/** "฿1,070.00", "−฿300.00": always with the currency's decimals. */
export function reportMoney(
  minor: number,
  currency: string,
  locale: string,
): string {
  // Something that is not an amount never becomes one (BigInt(null) throws,
  // and so does a fraction).
  if (!Number.isSafeInteger(minor)) throw new RangeError("not an amount");
  const less = minor < 0;
  const text = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
  }).format(
    minorDecimal(BigInt(Math.abs(minor)), currency) as Intl.StringNumericLiteral,
  );
  return less ? `−${text}` : text;
}

/**
 * The change in per cent of what it was before: "+12.5%", "−25%". Null when
 * there was nothing before, or when it would round to 0 and is not.
 */
export function changePercent(
  change: number,
  before: number,
  locale: string,
): string | null {
  if (!(before > 0)) return null;
  const share = change / before;
  if (change !== 0 && Math.abs(share) < 0.0005) return null;
  const text = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(Math.abs(share));
  return change === 0 ? text : change < 0 ? `−${text}` : `+${text}`;
}

/** A calendar date in the viewer's language; `day` is never an instant. */
export const dayText = (
  day: string,
  locale: string,
  options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" },
): string =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(
    new Date(`${day}T00:00:00Z`),
  );

/** An instant's wall clock at a place: "14:05". */
export const timeText = (at: string, timeZone: string, locale: string) =>
  new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));

/** An instant at a place with its day: "23 Dec, 14:05". */
export const momentText = (at: string, timeZone: string, locale: string) =>
  new Intl.DateTimeFormat(locale, {
    timeZone,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
