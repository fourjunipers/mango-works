import type { SalesLine, SalesRow } from "./sales-data";
import type { StaffChargeReason } from "./staff-charges";

export type LineWords = {
  line: (line: SalesLine) => string;
  /** "Extra charge", as the order page says it. */
  extra: string;
  reason: (reason: StaffChargeReason) => string;
  amount: (minor: number) => string;
};

/**
 * What a row of the sales list is, on the page and in the CSV. Money that
 * went to an extra charge typed by staff says so, with its reason:
 * "Payment · Extra charge (Damage)". When only a part of it did, or it went
 * to several, each has its amount, as the database answered it.
 */
export function lineName(
  { line, amount, extra_charges: extra }: SalesRow,
  words: LineWords,
): string {
  if (extra.length === 0) return words.line(line);
  const whole = extra.length === 1 && extra[0].amount === amount;
  const what = extra.map((e) =>
    whole
      ? words.reason(e.reason)
      : `${words.reason(e.reason)} ${words.amount(e.amount)}`,
  );
  return `${words.line(line)} · ${words.extra} (${what.join(", ")})`;
}
