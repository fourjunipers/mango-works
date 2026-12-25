"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Pencil } from "lucide-react";
import { inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { DraftLine } from "@/lib/new-order-draft";
import { eachNow, listEach, typedChange, type LineUnit } from "@mango/core/line-price";
import { formatMoney, formatMoneyShort, moneyInputValue, parseMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

type Price = NonNullable<DraftLine["price"]>;

export type LinePriceProps = {
  index: number;
  currency: string;
  /** What the price is for and what it is now; null: not priced, or nothing to change. */
  unit: LineUnit | null;
  /** The price staff typed. */
  price: Price | null;
  /** The member may change a price (mayChangePrice()). */
  mayChange: boolean;
  onChange: (price: Price | null) => void;
  /** The line's open field holds something that can't be taken: Save waits. */
  onUnread: (index: number, unread: boolean) => void;
  /** For the tests: the field open from the start. */
  startOpen?: boolean;
  /** Amounts as on the order page's sheet: "฿250". */
  short?: boolean;
};

/** What was typed in the field, read against the line's price now. */
export function readTyped(
  text: string,
  currency: string,
  unit: LineUnit,
): { ok: true; price: Price | null } | { ok: false; why: "invalid" | "higher" } {
  if (text.trim() === "") return { ok: true, price: null };
  const each = parseMoney(text, currency);
  if (each === null) return { ok: false, why: "invalid" };
  const what = typedChange(each, unit);
  if (what === "higher") return { ok: false, why: what };
  return { ok: true, price: what === "same" ? null : { each, per: unit.per } };
}

/** The lines whose open field can't be taken, after line `index` says how its own is. */
export function withUnread(lines: readonly number[], index: number, unread: boolean): readonly number[] {
  if (lines.includes(index) === unread) return lines;
  return unread ? [...lines, index] : lines.filter((i) => i !== index);
}

/**
 * A price typed that no longer fits: the line now comes to less (a discount
 * came on), or is priced for another time (3 days became a month). Names
 * its line; anything else refused is not said here.
 */
export function RefusedLine({
  index,
  name,
  reason,
  price,
  unit,
  currency,
}: {
  index: number;
  name: string;
  reason: string;
  price: Price | null;
  unit: LineUnit | null;
  currency: string;
}) {
  const t = useTranslations("NewOrderForm.price");
  const locale = useLocale();
  if (!price || !unit) return null;
  const why =
    reason === "price_unit_changed"
      ? t("unitChanged", { was: t(`per.${price.per}`), now: t(`per.${unit.per}`) })
      : reason === "price_too_high"
        ? t("higher", {
            price: t(`each.${unit.per}`, { price: formatMoney(eachNow(unit), currency, locale) }),
          })
        : null;
  if (why === null) return null;
  return (
    <p
      role="alert"
      data-testid="price-refused"
      className="rounded-lg bg-highlight px-3 py-2.5 text-sm break-words text-highlight-foreground"
    >
      {t("refusedLine", { n: index + 1, name, why })}
    </p>
  );
}

/**
 * A line's price, "3 days × ฿250", with a pencil (one-order-page.md, part
 * F): a click makes it a field on the spot. Enter saves, Esc undoes, leaving
 * the field saves too; the list price stays in view. Only lower prices: a
 * higher one is refused here in one sentence (and by the server).
 */
export function LinePrice({
  index,
  currency,
  unit,
  price,
  mayChange,
  onChange,
  onUnread,
  startOpen = false,
  short = false,
}: LinePriceProps) {
  const t = useTranslations("NewOrderForm.price");
  const locale = useLocale();
  const money = (minor: number) => (short ? formatMoneyShort : formatMoney)(minor, currency, locale);
  const [text, setText] = useState<string | null>(
    startOpen && unit ? moneyInputValue(eachNow(unit), currency) : null,
  );
  const [why, setWhy] = useState<"invalid" | "higher" | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const open = text !== null && unit !== null && mayChange;
  // A field that goes away (its line removed) keeps nobody from saving.
  const unread = open && why !== null;
  useEffect(() => {
    onUnread(index, unread);
    return () => onUnread(index, false);
  }, [index, unread, onUnread]);

  // Typed for another unit than the line has now (its dates changed).
  const mine = price && (!unit || price.per === unit.per) ? price : null;
  const list = unit && t("list", { price: t(`each.${unit.per}`, { price: money(listEach(unit)) }) });

  if (open) {
    const close = (toButton: boolean) => {
      setText(null);
      setWhy(null);
      if (toButton) setTimeout(() => button.current?.focus(), 0);
    };
    const save = (toButton: boolean) => {
      const read = readTyped(text, currency, unit);
      if (!read.ok) return setWhy(read.why);
      onChange(read.price);
      close(toButton);
    };
    return (
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <label className="flex items-center gap-2">
          {t(`label.${unit.per}`)}
          <input
            ref={field}
            id={`line-${index}-price`}
            inputMode="decimal"
            autoComplete="off"
            autoFocus
            className={cn(inputClass, "w-28 tabular-nums")}
            value={text}
            aria-invalid={why !== null}
            aria-describedby={why ? `line-${index}-price-why` : undefined}
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              setText(e.target.value);
              setWhy(null);
            }}
            onBlur={() => save(false)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                save(true);
              } else if (e.key === "Escape") {
                e.preventDefault();
                close(true);
              }
            }}
          />
        </label>
        <span className="text-muted-foreground">{list}</span>
        {why && (
          <p id={`line-${index}-price-why`} role="alert" className="basis-full text-destructive">
            {why === "invalid"
              ? t("invalid")
              : t("higher", { price: t(`each.${unit.per}`, { price: money(eachNow(unit)) }) })}
          </p>
        )}
      </div>
    );
  }

  if (!unit && !price) return null;
  const words =
    unit && (!price || mine)
      ? unitWords(t, unit, money(mine ? mine.each : eachNow(unit)))
      : t(`each.${price!.per}`, { price: money(price!.each) });
  const changed = price !== null || (unit !== null && eachNow(unit) !== listEach(unit));
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 text-sm">
      {mayChange && unit ? (
        <button
          ref={button}
          type="button"
          data-testid={`new-line-${index}-price`}
          title={t("change")}
          className="-mx-1 flex min-h-11 items-center gap-2 rounded-md px-1 text-left tabular-nums hover:bg-muted sm:min-h-8"
          onClick={() => setText(moneyInputValue(mine ? mine.each : eachNow(unit), currency))}
        >
          <span>{words}</span>
          <Pencil aria-label={t("change")} className="size-4 shrink-0 text-muted-foreground" />
        </button>
      ) : (
        <span className="py-1 tabular-nums">{words}</span>
      )}
      {changed && list && <span className="text-muted-foreground">{list}</span>}
      {price && (
        <Button
          type="button"
          variant="link"
          className="h-11 px-0 sm:h-8"
          data-testid={`new-line-${index}-price-undo`}
          onClick={() => onChange(null)}
        >
          {t("undo")}
        </Button>
      )}
    </div>
  );
}

/** "3 days × ฿250", "3 days × 2 × ฿50", "2 months, 5 days: ฿6,000 a month". */
function unitWords(
  t: ReturnType<typeof useTranslations<"NewOrderForm.price">>,
  unit: LineUnit,
  price: string,
): string {
  const pieces = unit.qty > 1 ? [String(unit.qty)] : [];
  if (unit.per === "rental") return [...pieces, price].join(" × ");
  const count = t(`count.${unit.per}`, { count: unit.count });
  if (unit.extraDays > 0)
    return t("monthsAndDays", {
      months: count,
      days: t("count.day", { count: unit.extraDays }),
      price: [...pieces, t("each.month", { price })].join(" × "),
    });
  return [count, ...pieces, price].join(" × ");
}
