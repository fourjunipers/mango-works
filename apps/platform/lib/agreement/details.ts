/**
 * What the customer types: cleaning, lengths and forms. Pure; the page asks
 * it while somebody types, and Sign's route runs it again before it calls
 * platform.sign_agreement(), which checks the same and cleans nothing
 * (platform_private.agreement_details(): details.test.ts holds the numbers
 * and the signs to it).
 */
import { cleanTyped, overmarkedLine, unprintable } from "./letters";

export const detailFields = ["name", "nationality", "phone", "email", "address"] as const;
export type DetailField = (typeof detailFields)[number];
export type Details = Record<DetailField, string>;

/** The most letters of each field, as the database has them. */
export const detailLimits: Record<DetailField, number> = {
  name: 200,
  nationality: 2,
  phone: 40,
  email: 320,
  address: 500,
};

const needed: readonly DetailField[] = ["name", "nationality", "phone"];

/**
 * Nothing invisible, no sign that turns the writing direction, no NUL (which
 * Postgres can't hold at all); a tab is a space, and so is a line break
 * everywhere but in the address. Cleaning again changes nothing.
 */
export function cleanDetail(field: DetailField, text: string): string {
  const clean = cleanTyped(text);
  return field === "address" ? clean : clean.replace(/\n/g, " ");
}

export type DetailProblem =
  | { why: "missing" | "too_long" | "form" | "marks" }
  | { why: "letters"; letters: string[] };

/** An international number as it is stored: without its spaces, brackets, dots and hyphens. */
function storedPhone(phone: string): string {
  const bare = phone
    .replace(/^((?:\+|00) *[1-9]\d{0,2}) *\(0\)/, "$1")
    .replace(/[ ().-]/g, "")
    .replace(/^00(?=[1-9]\d{6,14}$)/, "+");
  return /^\+[1-9]\d{6,14}$/.test(bare) ? bare : phone;
}

/** What is wrong with a field, or null. */
export function detailProblem(field: DetailField, text: string): DetailProblem | null {
  const value = cleanDetail(field, text).replace(/^ +| +$/g, "");
  if (value === "") return needed.includes(field) ? { why: "missing" } : null;
  if (field === "nationality") return /^[A-Z]{2}$/i.test(value) ? null : { why: "form" };
  const measured = field === "phone" ? storedPhone(value) : value;
  if ([...measured].length > detailLimits[field]) return { why: "too_long" };
  if (field === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return { why: "form" };
  const letters = [...new Set(unprintable(value).flatMap((line) => line.letters))];
  if (letters.length > 0) return { why: "letters", letters };
  return overmarkedLine(value) === null ? null : { why: "marks" };
}
