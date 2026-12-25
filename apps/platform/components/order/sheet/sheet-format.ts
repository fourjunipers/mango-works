import { useLocale } from "next-intl";
import { formatMoneyShort } from "@/lib/money";
import { orderFormat, type OrderFormat } from "../format";

/** The order page's formats, with amounts in the short form ("Pick up, ฿2,750 not paid"). */
export function sheetFormat(locale: string, currency: string, timeZone: string): OrderFormat {
  return {
    ...orderFormat(locale, currency, timeZone),
    money: (minor) => formatMoneyShort(minor, currency, locale),
  };
}

/** sheetFormat() in the viewer's language. */
export const useSheetFormat = (currency: string, timeZone: string) => sheetFormat(useLocale(), currency, timeZone);
