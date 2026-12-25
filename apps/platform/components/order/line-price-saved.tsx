"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Pencil } from "lucide-react";
import { inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { PriceScope } from "@/lib/line-price-change";
import { priceSaying, type SavedPencil, type ShownPrice } from "@/lib/line-price-words";
import { formatMoney, moneyInputValue, parseMoney } from "@/lib/money";
import type { ActionResult } from "@/lib/order-calls";
import { cn } from "@/lib/utils";

export type LinePriceCalls = {
  preview: (each: number, scope: PriceScope) => Promise<ActionResult<{ shown: ShownPrice }>>;
  save: (each: number, scope: PriceScope, shown: ShownPrice) => Promise<ActionResult>;
  /** Stored, or refused because the order moved: read the page again. */
  onDone: () => void;
};

/** What the field holds, and the figures the server gave for exactly that. */
type Asked = { key: string; shown: ShownPrice | null; refusal: string | null };

/**
 * The price of a line of a saved order, with a pencil (one-order-page.md,
 * 14.4): a click makes it a field on the spot, the list price in grey, and
 * under it what the price does to the money. Enter stores exactly the figures
 * shown: with none shown yet, it only asks for them. Esc, or Cancel, leaves
 * everything as it was; leaving the field stores nothing. For the order page
 * and for any other place that shows a saved line.
 */
export function LinePriceSaved({
  pencil,
  currency,
  preview,
  save,
  onDone,
  start,
}: LinePriceCalls & {
  pencil: SavedPencil;
  currency: string;
  /** For the tests: open from the start, with these figures. */
  start?: { text: string; shown?: ShownPrice; refusal?: string };
}) {
  const t = useTranslations("NewOrderForm.price");
  const tS = useTranslations("OrderPage.linePrice");
  const locale = useLocale();
  const money = (minor: number) => formatMoney(minor, currency, locale);
  const each = (minor: number) => t(`each.${pencil.per}`, { price: money(minor) });

  const [text, setText] = useState<string | null>(start?.text ?? null);
  const [scope, setScope] = useState<PriceScope>(pencil.scopes[0]);
  const [saving, setSaving] = useState(false);
  /** The figures moved under the price typed: said until the next key. */
  const [moved, setMoved] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  const typed = text === null ? null : parseMoney(text, currency);
  const same = typed !== null && typed === pencil.each;
  const ready = typed !== null && !same;
  const key = ready ? `${typed}/${scope}` : "";
  const [asked, setAsked] = useState<Asked>(() => ({
    key,
    shown: start?.shown ?? null,
    refusal: start?.refusal ?? null,
  }));
  const now = asked.key === key ? asked : null;

  // Ask what the price comes to, a moment after the last key; an answer for
  // another price than the field holds is dropped.
  useEffect(() => {
    if (!ready || typed === null || asked.key === key) return;
    let gone = false;
    const timer = setTimeout(() => {
      preview(typed, scope).then(
        (a) =>
          !gone &&
          setAsked(
            a.ok
              ? { key, shown: a.shown, refusal: null }
              : { key, shown: null, refusal: a.refusal.reason },
          ),
        () => !gone && setAsked({ key, shown: null, refusal: "no_answer" }),
      );
    }, 300);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
    // `preview` is new at each render of the page; the price is what counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, asked.key]);

  const close = () => {
    setText(null);
    setScope(pencil.scopes[0]);
    setAsked({ key: "", shown: null, refusal: null });
    setMoved(false);
    setTimeout(() => button.current?.focus(), 0);
  };
  const store = async () => {
    if (same) return close();
    if (saving || typed === null || !now?.shown) return;
    setSaving(true);
    let answer: ActionResult | null = null;
    try {
      answer = await save(typed, scope, now.shown);
    } catch {
      // No answer: it may be stored. The page is read again and tells.
    }
    setSaving(false);
    if (answer?.ok) {
      close();
      onDone();
      return;
    }
    const reason = answer ? answer.refusal.reason : "no_answer";
    if (reason === "total_changed") {
      // Asked again by itself; the next Enter is for the new figures.
      setMoved(true);
      setAsked({ key: "", shown: null, refusal: null });
    } else setAsked({ key, shown: null, refusal: reason });
    onDone();
  };

  if (text === null)
    return (
      <span className="flex flex-wrap items-center gap-x-3">
        <button
          ref={button}
          type="button"
          data-testid={`line-price-${pencil.lineId}`}
          title={t("change")}
          className="-mx-1 flex min-h-11 items-center gap-2 rounded-md px-1 text-left text-sm text-foreground tabular-nums hover:bg-muted sm:min-h-8"
          onClick={() => setText(moneyInputValue(pencil.each, currency))}
        >
          <span>{each(pencil.each)}</span>
          <Pencil aria-label={t("change")} className="size-4 shrink-0 text-muted-foreground" />
        </button>
        {pencil.each !== pencil.list && <span>{t("list", { price: each(pencil.list) })}</span>}
      </span>
    );

  const id = `line-price-field-${pencil.lineId}`;
  const refusal = now?.refusal ?? null;
  const refusalKey = `refusal.${refusal}` as Parameters<typeof tS>[0];
  const invalid = text.trim() !== "" && typed === null;
  const saying = now?.shown ? priceSaying(now.shown) : null;
  return (
    <form
      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-sm"
      data-testid={`line-price-form-${pencil.lineId}`}
      aria-busy={saving || undefined}
      onSubmit={(e) => {
        e.preventDefault();
        void store();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !saving) {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <label htmlFor={id} className="flex items-center gap-2 text-foreground">
        {t(`label.${pencil.per}`)}
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          autoFocus
          className={cn(inputClass, "w-28 tabular-nums")}
          value={text}
          readOnly={saving}
          aria-invalid={invalid || refusal !== null}
          aria-describedby={`${id}-says`}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            setText(e.target.value);
            setMoved(false);
          }}
        />
      </label>
      <span>{t("list", { price: each(pencil.list) })}</span>
      {pencil.scopes.length > 1 && (
        <fieldset className="flex basis-full flex-wrap gap-x-4">
          <legend className="sr-only">{tS("scopeLabel")}</legend>
          {pencil.scopes.map((s) => (
            <label key={s} className="flex min-h-11 items-center gap-2 text-foreground sm:min-h-8">
              <input
                type="radio"
                name={`${id}-scope`}
                value={s}
                checked={scope === s}
                disabled={saving}
                onChange={() => setScope(s)}
              />
              {tS(`scope.${s === "from" ? "from" : "month"}`)}
            </label>
          ))}
        </fieldset>
      )}
      {pencil.scopes.length === 1 && pencil.scopes[0] === "month" && (
        <span>{tS("scope.month")}</span>
      )}
      {moved && (
        <p role="alert" className="basis-full text-destructive">
          {tS("refusal.total_changed")}
        </p>
      )}
      <p
        id={`${id}-says`}
        aria-live="polite"
        data-testid="line-price-says"
        className={cn(
          "basis-full",
          invalid || refusal ? "text-destructive" : saying ? "font-medium text-foreground" : undefined,
        )}
      >
        {invalid
          ? t("invalid")
          : refusal
            ? tS.has(refusalKey)
              ? tS(refusalKey, { price: each(pencil.list) })
              : tS("refusal.other")
            : saying
              ? tS(`says.${saying.key}`, {
                  amount: money(saying.difference),
                  balance: "balance" in saying ? money(saying.balance) : "",
                })
              : ready
                ? tS("working")
                : ""}
      </p>
      <Button type="submit" size="sm" className="h-11 sm:h-8" disabled={saving || (!same && !now?.shown)}>
        {tS("save")}
      </Button>
      <Button type="button" size="sm" variant="outline" className="h-11 sm:h-8" disabled={saving} onClick={close}>
        {tS("cancel")}
      </Button>
    </form>
  );
}
