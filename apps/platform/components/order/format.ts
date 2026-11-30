import { useLocale } from "next-intl";
import { formatMoney } from "@/lib/money";

/**
 * How the order page writes amounts and times: amounts in the order's
 * currency, times in the shop's time zone, both in the viewer's language.
 * Formatting only; nothing is added up here.
 */
export type OrderFormat = {
  locale: string;
  money: (minor: number) => string;
  /** "Sat 28 Nov, 09:00" */
  when: (iso: string) => string;
  /** "28 Nov, 09:00": the lines, where pickup and return sit side by side on a phone */
  short: (iso: string) => string;
  /** "28 Nov" */
  date: (iso: string) => string;
  /** "09:00" */
  time: (iso: string) => string;
  /** 700 basis points → "7%" */
  percent: (bp: number) => string;
};

export function orderFormat(
  locale: string,
  currency: string,
  timeZone: string,
): OrderFormat {
  const whenFmt = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const shortFmt = new Intl.DateTimeFormat(locale, {
    timeZone,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const dateFmt = new Intl.DateTimeFormat(locale, {
    timeZone,
    day: "numeric",
    month: "short",
  });
  const timeFmt = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const pctFmt = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 2,
  });
  return {
    locale,
    money: (minor) => formatMoney(minor, currency, locale),
    when: (iso) => whenFmt.format(new Date(iso)),
    short: (iso) => shortFmt.format(new Date(iso)),
    date: (iso) => dateFmt.format(new Date(iso)),
    time: (iso) => timeFmt.format(new Date(iso)),
    percent: (bp) => pctFmt.format(bp / 10_000),
  };
}

/** orderFormat() in the viewer's language. */
export function useOrderFormat(currency: string, timeZone: string) {
  return orderFormat(useLocale(), currency, timeZone);
}
