import type { SalesLine, SalesRow } from "./sales-data";
import type { StaffChargeReason } from "./staff-charges";

export type LineWords = {
  line: (line: SalesLine) => string;
  extra: string;
  reason: (reason: StaffChargeReason) => string;
  amount: (minor: number) => string;
};

export function lineName(row: SalesRow, words: LineWords): string {
  return words.line(row.line);
}
