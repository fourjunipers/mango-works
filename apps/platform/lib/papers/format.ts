/**
 * Money, dates and rates as a paper prints them, by our own code: Node's
 * language tables (Intl) change with its version, and a paper drawn again
 * years later must not. A change here changes papers already issued, so the
 * CI job that compares the samples will fail on it, and should.
 *
 * Shared by every version of the papers: see the rule in sheet.ts.
 */

const monthsEn = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;
const monthsTh = [
  "มกราคม",
  "กุมภาพันธ์",
  "มีนาคม",
  "เมษายน",
  "พฤษภาคม",
  "มิถุนายน",
  "กรกฎาคม",
  "สิงหาคม",
  "กันยายน",
  "ตุลาคม",
  "พฤศจิกายน",
  "ธันวาคม",
] as const;
const shortTh = [
  "ม.ค.",
  "ก.พ.",
  "มี.ค.",
  "เม.ย.",
  "พ.ค.",
  "มิ.ย.",
  "ก.ค.",
  "ส.ค.",
  "ก.ย.",
  "ต.ค.",
  "พ.ย.",
  "ธ.ค.",
] as const;
/** The Buddhist year is 543 ahead. */
const BUDDHIST = 543;

export type Language = "th" | "en";

/** 150000 with 2 decimals → "1,500.00"; 3300 with none → "3,300". */
export function formatAmount(minor: number, exponent: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0)
    throw new RangeError(`Not an amount in smallest units: ${minor}`);
  const digits = String(minor).padStart(exponent + 1, "0");
  const whole = digits
    .slice(0, digits.length - exponent)
    .replace(/\B(?=(\d{3})+$)/g, ",");
  return exponent === 0 ? whole : `${whole}.${digits.slice(-exponent)}`;
}

/** 700 → "7%", 750 → "7.5%". */
export function formatRate(bp: number): string {
  const decimals = String(bp % 100)
    .padStart(2, "0")
    .replace(/0+$/, "");
  return `${Math.floor(bp / 100)}${decimals ? `.${decimals}` : ""}%`;
}

function parts(date: string): { y: number; m: number; d: number } {
  const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const [y, m, d] = found ? found.slice(1).map(Number) : [0, 0, 0];
  const leap = (y! % 4 === 0 && y! % 100 !== 0) || y! % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (!found || m! < 1 || m! > 12 || d! < 1 || d! > days[m! - 1]!)
    throw new RangeError(`Not a date: ${date}`);
  return { y: y!, m: m!, d: d! };
}

/** The paper's date. Thai has both years, so nobody reads 2569 as wrong. */
export function formatDate(date: string, language: Language): string {
  const { y, m, d } = parts(date);
  const en = monthsEn[m - 1]!;
  return language === "th"
    ? `${d} ${monthsTh[m - 1]} ${y + BUDDHIST} (${d} ${en.slice(0, 3)} ${y})`
    : `${d} ${en} ${y}`;
}

/** A date among other text: "24 ธ.ค. 2569", "24 Dec 2026". */
export function formatShortDate(date: string, language: Language): string {
  const { y, m, d } = parts(date);
  return language === "th"
    ? `${d} ${shortTh[m - 1]} ${y + BUDDHIST}`
    : `${d} ${monthsEn[m - 1]!.slice(0, 3)} ${y}`;
}

/** "2026-12-24T09:05" → "24 ธ.ค. 2569 09:05", as written, in no zone. */
export function formatTime(time: string, language: Language): string {
  const found = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(time);
  if (!found) throw new RangeError(`Not a local time: ${time}`);
  return `${formatShortDate(found[1]!, language)} ${found[2]}`;
}
