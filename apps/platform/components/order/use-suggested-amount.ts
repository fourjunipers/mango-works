"use client";

import { useState } from "react";
import { moneyInputValue } from "@/lib/money";

/** What stands in an amount field: what was typed, else the sum suggested now. */
export const amountShown = (typed: string | null, suggested: number, currency: string) =>
  typed ?? (suggested > 0 ? moneyInputValue(suggested, currency) : "");

/**
 * An amount field that starts with a sum. The sheet may be open before the
 * order has been read again: until somebody types, the field follows the sum;
 * what was typed (an emptied field too) is never changed.
 */
export function useSuggestedAmount(suggested: number, currency: string) {
  const [typed, setTyped] = useState<string | null>(null);
  return [amountShown(typed, suggested, currency), setTyped] as const;
}
