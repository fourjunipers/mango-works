"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { moneyInputValue } from "@/lib/money";
import { answered } from "@/lib/no-answer";
import type { RefusalAnswer } from "@/lib/order-refusals";
import type { OrderView } from "@/lib/order-view";
import {
  checkRefund,
  offeredPayment,
  refundPressOf,
  refundStays,
  refundSumOf,
  whatChanged,
  type RefundChanged,
  type RefundLine,
  type RefundPress,
  type RefundSum,
  type RefundTyped,
} from "@/lib/refund-limit";
import {
  chooseWay,
  mayRefundByCard,
  refundRows,
  refundStart,
  type RefundablePayment,
} from "@/lib/refund-way";
import { cn } from "@/lib/utils";
import { field } from "./dialog-bits";
import { useOrderFormat } from "./format";
import { RefusalMessage } from "./refusal";
import { OrderSheet } from "./sheet";

/**
 * The refund window (one-order-page plan, 18.2): money given back in one
 * press, and the order costs that much less. It reads the order each time it
 * opens and sends the numbers it showed. Its rules are in lib/refund-limit.ts
 * and lib/refund-way.ts; money whose answer was lost is the page's
 * (lib/lost-answer.ts).
 */

/** How long it waits for the order's numbers before it shows the page's. */
const READ_WITHIN = 8_000;

/** Does the window say this refusal itself, and stay open? */
export type RefundKept = (refusal: RefusalAnswer) => { stays: boolean };

type Props = {
  order: OrderView;
  /** The page's own, for when the order can't be read. */
  payments: RefundablePayment[];
  read: () => Promise<RefundSum | null>;
  pending: boolean;
  onSend: (press: RefundPress, kept: RefundKept) => void;
};

export function RefundSheet({
  open,
  lost,
  onClose,
  ...rest
}: Props & {
  open: boolean;
  /** One sent and not surely answered: shown in place of the form. */
  lost?: ReactNode;
  onClose: () => void;
}) {
  const t = useTranslations("OrderActions.money");
  const tTake = useTranslations("OrderActions.take");
  const { number, customer } = rest.order;
  return (
    <OrderSheet open={open} onClose={onClose} title={t("refundTitle")}>
      <p className="-mt-2 mb-3 text-sm text-muted-foreground">
        {[number !== null && tTake("order", { number: String(number) }), customer?.name]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {open && (lost ?? <RefundForm {...rest} />)}
    </OrderSheet>
  );
}

/** Drawn only while the window is open: the order is read anew each time. */
function RefundForm({ order, payments, read, pending, onSend }: Props) {
  const t = useTranslations("OrderActions.take");
  const [sum, setSum] = useState<RefundSum | null>(null);
  const [reading, setReading] = useState(true);
  const [typed, setTyped] = useState<RefundTyped | null>(null);
  const [refusal, setRefusal] = useState<RefusalAnswer | null>(null);
  const [changed, setChanged] = useState<RefundChanged | null>(null);
  // The database's own "at most", for the payment and the way it was said of.
  const [cap, setCap] = useState<{ paymentId: string; method: string; left: number } | null>(null);
  const last = useRef<RefundPress | null>(null);
  const open = useRef(false);
  const latest = useRef({ read, page: refundSumOf(order, payments) });
  useEffect(() => {
    latest.current = { read, page: refundSumOf(order, payments) };
  });

  const readAgain = useCallback(async (otherwise: RefundSum | null) => {
    const got = await answered<RefundSum | null>(() => latest.current.read(), null, READ_WITHIN);
    if (!open.current) return;
    const now = got ?? otherwise ?? latest.current.page;
    setSum(now);
    // Filled in once; what was typed since is never changed.
    setTyped(
      (was) =>
        was ?? {
          amount: now.credit > 0 ? moneyInputValue(now.credit, order.currency) : "",
          note: "",
          ...refundStart(now.payments, now.credit),
        },
    );
    setReading(false);
  }, [order.currency]);
  useEffect(() => {
    open.current = true;
    void readAgain(null);
    return () => {
      open.current = false;
    };
  }, [readAgain]);

  if (!sum || !typed)
    return (
      <p role="status" className="py-6 text-sm text-muted-foreground">
        {t("reading")}
      </p>
    );

  const limit = cap && cap.paymentId === typed.paymentId && cap.method === typed.method ? cap.left : null;
  const kept: RefundKept = (answer) => {
    if (!open.current || !refundStays(answer.reason)) return { stays: false };
    const { left, total, credit } = answer;
    if (answer.reason === "refund_exceeds_payment" && typeof left === "number") {
      // Said under the amount, in red.
      setCap({ paymentId: typed.paymentId, method: typed.method, left });
      return { stays: true };
    }
    setRefusal(answer);
    if (answer.reason === "credit_changed") {
      const now =
        typeof total === "number" && typeof credit === "number"
          ? { ...sum, total, credit }
          : sum;
      setChanged(whatChanged(sum, answer));
      setSum(now);
      // Typed again, so that a second press alone gives nothing back.
      setTyped((was) => was && { ...was, amount: "" });
      setCap(null);
      setReading(true);
      void readAgain(now);
    }
    return { stays: true };
  };
  return (
    <RefundFields
      sum={sum}
      typed={typed}
      cap={limit}
      refusal={refusal}
      changed={changed}
      reading={reading}
      pending={pending}
      currency={order.currency}
      timeZone={order.timeZone}
      onType={(more) => {
        // That the order changed is said until the next press.
        setRefusal((was) => (was?.reason === "credit_changed" ? was : null));
        setTyped({ ...typed, ...more });
      }}
      onSend={() => {
        const press = refundPressOf(
          checkRefund(typed, sum, order.currency, limit),
          sum,
          last.current,
          () => crypto.randomUUID(),
        );
        if (!press) return;
        last.current = press;
        setRefusal(null);
        onSend(press, kept);
      }}
    />
  );
}

export function RefundFields({
  sum,
  typed,
  cap,
  refusal,
  changed,
  reading,
  pending,
  currency,
  timeZone,
  onType,
  onSend,
}: {
  sum: RefundSum;
  typed: RefundTyped;
  cap?: number | null;
  refusal: RefusalAnswer | null;
  /** After credit_changed: which number, when the answer names one. */
  changed?: RefundChanged | null;
  /** The numbers are being read again: nothing is sent until they are there. */
  reading: boolean;
  pending: boolean;
  currency: string;
  timeZone: string;
  onType: (more: Partial<RefundTyped>) => void;
  onSend: () => void;
}) {
  const t = useTranslations("OrderActions.money");
  const tWay = useTranslations("OrderPage.payments.method");
  const f = useOrderFormat(currency, timeZone);
  const { payments } = sum;
  const { method } = typed;
  const c = checkRefund(typed, sum, currency, cap);
  const rows = refundRows(payments, typed);
  const chosen = rows?.payments.some((p) => p.id === typed.paymentId) ? typed.paymentId : "";
  const wrong = c.bad
    ? t("amountInvalid")
    : c.tooMuch
      ? t("refundAtMost", { amount: f.money(c.atMost) })
      : null;
  // A card payment is named only by card: then the refusal's own words say
  // "Automatically".
  const offered =
    refusal &&
    payments.find((p) => p.id === offeredPayment(refusal, payments) && p.method !== "terminal");
  const says =
    refusal?.reason === "credit_changed" && changed
      ? t(changed.key, { was: f.money(changed.was), now: f.money(changed.now) })
      : undefined;
  const ready = c.ready && !reading && !pending;
  const line = (l: RefundLine) => {
    switch (l.key) {
      case "costs":
        return t("thenCosts", { then: f.money(l.then), now: f.money(l.now) });
      case "split":
        return t("refundSplit", { deposit: f.money(l.deposit), rental: f.money(l.rental) });
      case "stays":
        return t("toPayStays", { amount: f.money(l.amount) });
      default:
        return t(l.key, { amount: f.money(l.amount) });
    }
  };
  return (
    <form
      data-testid="refund-form"
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSend();
      }}
    >
      {offered ? (
        <div
          role="alert"
          data-testid="refund-other-payment"
          className="rounded-lg bg-destructive/10 px-3 py-2.5 text-destructive"
        >
          <p>
            {t("refundOtherPayment", {
              payment: `${f.money(offered.amount)} · ${f.short(offered.receivedAt)}`,
            })}
          </p>
          <button
            type="button"
            className="min-h-11 font-medium underline sm:min-h-9"
            // The way stays: how the money is handed over is for staff to say.
            onClick={() => onType({ paymentId: offered.id })}
          >
            {t("refundOtherYes")}
          </button>
        </div>
      ) : (
        refusal && (
          <RefusalMessage refusal={refusal} says={says} action="money" currency={currency} timeZone={timeZone} />
        )
      )}
      <div>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="refund-amount" className="font-medium">
            {t("amount")}
          </label>
          <input
            id="refund-amount"
            inputMode="decimal"
            autoComplete="off"
            className={cn(field, "max-w-44 text-right tabular-nums")}
            value={typed.amount}
            aria-invalid={wrong !== null || undefined}
            aria-describedby={wrong ? "refund-amount-says" : undefined}
            onChange={(e) => onType({ amount: e.target.value })}
          />
        </div>
        {wrong && (
          <p
            id="refund-amount-says"
            role="alert"
            className="mt-1 text-right text-xs text-destructive"
          >
            {wrong}
          </p>
        )}
      </div>
      <fieldset>
        <legend className="sr-only">{t("method")}</legend>
        <div className="flex flex-wrap gap-x-5">
          {(["cash", "transfer", "terminal", "other"] as const)
            .filter((way) => way !== "terminal" || way === method || mayRefundByCard(payments))
            .map((way) => (
              <label key={way} className="flex min-h-11 items-center gap-2">
                <input
                  type="radio"
                  name="refund-way"
                  value={way}
                  className="size-4"
                  checked={method === way}
                  onChange={() => onType(chooseWay(way, typed.paymentId, payments))}
                />
                {tWay(way)}
              </label>
            ))}
        </div>
      </fieldset>
      {rows && (
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
          <label htmlFor="refund-payment" className="shrink-0 font-medium">
            {t("refundOf")}
          </label>
          <select
            id="refund-payment"
            className={cn(field, "min-w-0 sm:max-w-72")}
            value={chosen}
            onChange={(e) => onType({ paymentId: e.target.value })}
          >
            {rows.automatically ? (
              <option value="">{t("refundAuto")}</option>
            ) : (
              chosen === "" && <option value="">{t("refundChooseCard")}</option>
            )}
            {rows.payments.map((p) => (
              <option key={p.id} value={p.id}>
                {p.method === "deposit"
                  ? t("fromDeposit", { amount: f.money(p.left), date: f.short(p.receivedAt) })
                  : `${tWay(p.method ?? "other")} ${f.money(p.left)} · ${f.short(p.receivedAt)}`}
              </option>
            ))}
          </select>
        </div>
      )}
      <input
        aria-label={t("reason")}
        placeholder={t("reason")}
        className={field}
        value={typed.note}
        maxLength={2000}
        onChange={(e) => onType({ note: e.target.value })}
      />
      <div data-testid="refund-lines" aria-live="polite" className="text-muted-foreground empty:hidden">
        {c.lines.map((l) => (
          <p key={l.key}>{line(l)}</p>
        ))}
        {method === "terminal" && <p data-testid="refund-terminal-first">{t("terminalFirst")}</p>}
      </div>
      <Button
        type="submit"
        className="h-12 w-full sm:h-9 sm:w-auto sm:self-end"
        disabled={!ready}
      >
        {c.amount > 0 ? t("refundSum", { amount: f.money(c.amount) }) : t("refundTitle")}
      </Button>
    </form>
  );
}
