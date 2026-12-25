/**
 * How a signed page writes its figures: always in the language of the terms,
 * times in the shop's time zone, whatever the device is set to. Formatting
 * only; nothing is worked out here.
 */
import type { Language } from "./form";
import type { OfferLine, OfferOrder } from "./offer";
import { fill, words } from "./words/v2";

/** Thai papers count the years of the Buddhist era. */
const calendar: Record<Language, string> = { en: "en-GB", th: "th-TH-u-ca-buddhist-nu-latn" };

function parts(iso: string, timeZone: string, language: Language) {
  // Put together from its parts: browsers write a whole date in different ways.
  const found = new Intl.DateTimeFormat(calendar[language], {
    timeZone,
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  return (type: Intl.DateTimeFormatPartTypes) => found.find((part) => part.type === type)?.value ?? "";
}

/** "25 December 2026" */
export function day(iso: string, timeZone: string, language: Language): string {
  const part = parts(iso, timeZone, language);
  return `${part("day")} ${part("month")} ${part("year")}`;
}

/** "25 December 2026, 10:00" */
export function moment(iso: string, timeZone: string, language: Language): string {
  const part = parts(iso, timeZone, language);
  return `${day(iso, timeZone, language)}, ${part("hour")}:${part("minute")}`;
}

/** An amount in the currency's smallest unit, with the decimals the order names. */
export function amount(
  minor: number,
  { currency, decimals }: Pick<OfferOrder, "currency" | "decimals">,
  language: Language,
): string {
  return new Intl.NumberFormat(language, {
    style: "currency",
    currency,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(minor / 10 ** decimals);
}

/** A line's name. The database keeps its kind; the word for it is ours. */
export function lineName(line: Pick<OfferLine, "kind" | "name" | "quantity">, language: Language): string {
  const w = words[language];
  if (line.kind === "credit") return line.name === null ? w.credit : fill(w.creditFor, { name: line.name });
  if (line.name !== null)
    return line.quantity > 1 ? fill(w.quantity, { count: line.quantity, name: line.name }) : line.name;
  return line.kind === "marketplace_fee" ? w.fee : w.extra;
}

/**
 * The lines as they are shown: the months of a long rental can come in any
 * order, so each thing's months stand by date, in the places they had. What
 * goes back to the database is only the offer's hash.
 */
export function inDateOrder(lines: readonly OfferLine[]): OfferLine[] {
  const same = (line: OfferLine) => JSON.stringify([line.rental_id, line.kind, line.name]);
  const waiting = new Map<string, OfferLine[]>();
  const dated = (line: OfferLine) => line.from !== null && line.rental_id !== null;
  for (const line of lines.filter(dated)) waiting.set(same(line), [...(waiting.get(same(line)) ?? []), line]);
  for (const months of waiting.values()) months.sort((a, b) => Date.parse(a.from!) - Date.parse(b.from!));
  return lines.map((line) => (dated(line) ? waiting.get(same(line))!.shift()! : line));
}

/** How many vehicles one cover answer counts for: never a helmet, and one with no unit chosen yet is one. */
export const vehicles = (order: Pick<OfferOrder, "bikes">): number =>
  order.bikes.reduce((sum, bike) => sum + Math.max(1, bike.units.length), 0);
