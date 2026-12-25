/**
 * Days, times and money as the booking page writes them. Days and times come
 * as the shop's own clock shows them ("2027-01-14T10:00") and are never
 * moved to the phone's time zone.
 */
const tag = (locale: string) => (locale === "th" ? "th-TH" : "en-GB");
const words = (options: Intl.DateTimeFormatOptions) => {
  const made = new Map<string, Intl.DateTimeFormat>();
  return (date: string, locale: string) => {
    let format = made.get(locale);
    if (!format) made.set(locale, (format = new Intl.DateTimeFormat(tag(locale), { timeZone: "UTC", ...options })));
    return format.format(new Date(`${date}T00:00:00Z`));
  };
};

/** "Thu 14 Jan" */
export const dayWords = words({ weekday: "short", day: "numeric", month: "short" });
const month = words({ month: "long", year: "numeric" });
/** "January 2027" */
export const monthWords = (yearMonth: string, locale: string) => month(`${yearMonth}-01`, locale);
/** "Thu 14 Jan, 10:00" */
export const pageTime = (wall: string, locale: string) => `${dayWords(wall.slice(0, 10), locale)}, ${wall.slice(11)}`;

/** Minor units in the shop's currency: "฿1,300", "฿1,300.50". */
export function pageMoney(minor: string, currency: string, locale: string): string {
  const format = new Intl.NumberFormat(tag(locale), { style: "currency", currency, currencyDisplay: "narrowSymbol" });
  const places = format.resolvedOptions().maximumFractionDigits ?? 2;
  const digits = minor.padStart(places + 1, "0");
  const whole = places === 0 ? digits : digits.slice(0, -places);
  const part = places === 0 ? "" : digits.slice(-places);
  return new Intl.NumberFormat(tag(locale), {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: /^0*$/.test(part) ? 0 : places,
    maximumFractionDigits: /^0*$/.test(part) ? 0 : places,
  }).format(`${whole}${part && `.${part}`}` as unknown as number);
}

type Span = { first: string; last: string };
/** The time wanted, or the nearest the shop is open. "09:30" compares as text. */
export const near = (wanted: string, { first, last }: Span) => (wanted < first ? first : wanted > last ? last : wanted);

export function halfHours({ first, last }: Span): string[] {
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const all: string[] = [];
  for (let m = minutes(first); m <= minutes(last); m += 30)
    all.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  return all;
}
