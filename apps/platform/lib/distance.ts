/**
 * Distances (SPEC › Fleet › Distance unit): always stored in km, shown in the
 * shop's unit. One decimal place is kept, so a reading typed in miles comes
 * back as the same number of miles.
 */
import { parseScaled } from "./number-input";

export type DistanceUnit = "km" | "mi";

const KM_PER_MILE = 1.609344;

/** km (as stored) to the shop's unit, rounded to 0.1. */
export function fromKm(km: number, unit: DistanceUnit): number {
  const value = unit === "mi" ? km / KM_PER_MILE : km;
  return Math.round(value * 10) / 10;
}

/** A value in the shop's unit to km for storage, rounded to 0.1. */
export function toKm(value: number, unit: DistanceUnit): number {
  const km = unit === "mi" ? value * KM_PER_MILE : value;
  return Math.round(km * 10) / 10;
}

/**
 * Whether two readings, in km, show as the same number in the shop's unit.
 * In miles they can be a tenth of a km apart: 100.0 km shows as 62.1 mi, and
 * 62.1 mi typed is 99.9 km. Such a number is the reading on show: every
 * odometer box asks nothing about it.
 */
export const showsSame = (a: number, b: number, unit: DistanceUnit) =>
  fromKm(a, unit) === fromKm(b, unit);

/** The highest odometer reading a box takes, in the shop's unit. */
export const maxOdometer = 9_999_999;

/**
 * An odometer reading as typed, in the shop's unit: the platform's one number
 * rule (lib/number-input.ts), one decimal place at most ("1,400.5" is 1400.5;
 * "12,5" is refused). Null: left blank. The unit form, the odometer form, the
 * "lower reading?" question and the CSV import all read it here.
 */
export function parseDistance(text: string): number | null | "invalid" {
  const tenths = parseScaled(text, 1);
  if (tenths === null || tenths === "invalid") return tenths;
  if (tenths > BigInt(maxOdometer) * BigInt(10)) return "invalid";
  return Number(tenths) / 10;
}

/**
 * A number already in `unit`, with it: the number in the viewer's locale,
 * "km" or "mi" in every language (Mark, 23 Dec 2026).
 */
export function withUnit(
  value: number,
  unit: DistanceUnit,
  locale: string,
): string {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return `${number.format(value)} ${unit}`;
}

/** "12,345 km" / "7,671 mi" in the viewer's locale. */
export function formatDistance(
  km: number,
  unit: DistanceUnit,
  locale: string,
): string {
  return withUnit(fromKm(km, unit), unit, locale);
}
