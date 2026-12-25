import { useLocale } from "next-intl";
import { minorExponent } from "@/lib/money";
import { orderFormat, type OrderFormat } from "../format";

/**
 * How the sheet writes an amount: the currency's own sign, and decimals only
 * where there are some ("฿2,750", "฿49.07"). It is the one place with the
 * amount in a button ("Pick up, ฿2,750 not paid"), and all are the shop's one
 * currency. Dates and times are the order page's.
 */
export function sheetFormat(locale: string, currency: string, timeZone: string): OrderFormat {
  const digits = minorExponent(currency);
  const money = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    trailingZeroDisplay: "stripIfInteger",
  });
  return {
    ...orderFormat(locale, currency, timeZone),
    money: (minor) => money.format(minor / 10 ** digits),
  };
}

/** sheetFormat() in the viewer's language. */
export const useSheetFormat = (currency: string, timeZone: string) => sheetFormat(useLocale(), currency, timeZone);
