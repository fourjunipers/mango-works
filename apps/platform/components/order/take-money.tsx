"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { moneyInputValue } from "@/lib/money";
import type { RefusalAnswer } from "@/lib/order-refusals";
import {
  checkTake,
  fillOf,
  pressOf,
  pressTotal,
  type TakePress,
  type TakeState,
  type TakeSum,
  type TakeWay,
  type Typed,
} from "@/lib/take-money";
import { cn } from "@/lib/utils";
import { field } from "./dialog-bits";
import { useOrderFormat } from "./format";
import { RefusalMessage } from "./refusal";
import { OrderSheet } from "./sheet";

/**
 * The payment window (one-order-page plan, 17.2): the rental and the deposit
 * of an order in one press, or one of them alone. It stays open while
 * something is left to pay now. Its rules are in lib/take-money.ts.
 */

type Common = { currency: string; timeZone: string };

const WAYS: readonly TakeWay[] = ["cash", "transfer", "terminal", "other"];

export function TakeMoneySheet({
  state,
  order,
  pending,
  onSend,
  onClose,
}: {
  state: TakeState;
  order: Common & { number: number | null; status: string; customer: { name: string } | null };
  pending: boolean;
  onSend: (press: TakePress) => void;
  onClose: () => void;
}) {
  const t = useTranslations("OrderActions.take");
  const tM = useTranslations("OrderActions.money");
  const { currency, timeZone } = order;
  const { phase, press, sum } = state;
  const sentOnly = phase === "lost" || (phase === "sending" && (state.doubt || state.again));
  return (
    <OrderSheet open={state.open} onClose={onClose} title={tM("paymentTitle")}>
      <p className="-mt-2 mb-3 text-sm text-muted-foreground">
        {[order.number !== null && t("order", { number: String(order.number) }), order.customer?.name]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {sentOnly && press ? (
        <TakeLost
          press={press}
          lost={state.doubt}
          refusal={state.refusal}
          currency={currency}
          timeZone={timeZone}
          pending={pending}
          onAgain={() => onSend(press)}
        />
      ) : sum && phase !== "reading" ? (
        <TakeForm
          key={state.round}
          state={state}
          sum={sum}
          nothingReserved={order.status === "draft"}
          currency={currency}
          timeZone={timeZone}
          pending={pending}
          onSend={onSend}
        />
      ) : (
        <p role="status" className="py-6 text-sm text-muted-foreground">
          {t("reading")}
        </p>
      )}
    </OrderSheet>
  );
}

function TakeForm({
  state,
  sum,
  onSend,
  ...rest
}: Common & {
  state: TakeState;
  sum: TakeSum;
  nothingReserved: boolean;
  pending: boolean;
  onSend: (press: TakePress) => void;
}) {
  // As it was when the form opened: a field doesn't go while it is typed in.
  const [fill] = useState(() => fillOf(sum, state.later));
  const [typed, setTyped] = useState<Typed>(() => {
    const text = (minor: number) => (minor > 0 ? moneyInputValue(minor, rest.currency) : "");
    const { press } = state;
    return press
      ? {
          rental: text(press.rental?.amount ?? 0),
          deposit: text(press.deposit?.amount ?? 0),
          way: press.way,
          note: press.note ?? "",
        }
      : { rental: text(fill.rental), deposit: text(fill.deposit), way: null, note: "" };
  });
  return (
    <TakeFields
      {...rest}
      sum={sum}
      fill={fill}
      typed={typed}
      refusal={state.refusal}
      onType={(more) => setTyped((now) => ({ ...now, ...more }))}
      onSend={() => {
        const press = pressOf(checkTake(typed, sum, rest.currency), sum, state.press, () =>
          crypto.randomUUID(),
        );
        if (press) onSend(press);
      }}
    />
  );
}

export function TakeFields({
  sum,
  fill,
  typed,
  onType,
  onSend,
  nothingReserved,
  refusal,
  currency,
  timeZone,
  pending,
}: Common & {
  sum: TakeSum;
  /** What the fields started with; 0: no field, a line in its place. */
  fill: { rental: number; deposit: number };
  typed: Typed;
  onType: (more: Partial<Typed>) => void;
  onSend: () => void;
  /** A draft: money for it pays for no vehicle yet. */
  nothingReserved: boolean;
  refusal: RefusalAnswer | null;
  pending: boolean;
}) {
  const t = useTranslations("OrderActions.take");
  const tM = useTranslations("OrderActions.money");
  const tWay = useTranslations("OrderPage.payments.method");
  const f = useOrderFormat(currency, timeZone);
  const [noteOpen, setNoteOpen] = useState(typed.note !== "");
  const c = checkTake(typed, sum, currency);
  return (
    <form
      data-testid="take-money"
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (c.ready && !pending) onSend();
      }}
    >
      {refusal && (
        <RefusalMessage
          className="rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
          refusal={refusal}
          action="take_money"
          currency={currency}
          timeZone={timeZone}
        />
      )}
      {nothingReserved && (
        <p
          data-testid="nothing-reserved"
          className="rounded-lg bg-highlight px-3 py-2.5 text-highlight-foreground"
        >
          {tM("nothingReserved")}
        </p>
      )}
      {fill.rental > 0 ? (
        <Amount
          id="take-rental"
          label={t("rental")}
          value={typed.rental}
          onChange={(rental) => onType({ rental })}
          wrong={
            c.badRental
              ? tM("amountInvalid")
              : c.tooMuch
                ? t("atMost", { amount: f.money(sum.shown.rentalOpen) })
                : null
          }
        />
      ) : sum.rentalLater > 0 ? (
        <Line>{t("rentalLater", { amount: f.money(sum.rentalLater) })}</Line>
      ) : (
        sum.paid > 0 && <Line>{t("rentalPaid")}</Line>
      )}
      {fill.deposit > 0 ? (
        <Amount
          id="take-deposit"
          label={t("deposit")}
          value={typed.deposit}
          onChange={(deposit) => onType({ deposit })}
          wrong={c.badDeposit ? tM("amountInvalid") : null}
          hint={
            c.depositOver > 0 ? t("moreThanAsked", { amount: f.money(c.depositOver) }) : null
          }
        />
      ) : (
        sum.deposit && (
          <Line>
            {t(sum.deposit.kind === "held" ? "depositHeld" : "depositTaken", {
              amount: f.money(sum.deposit.amount),
            })}
          </Line>
        )
      )}
      {sum.credit > 0 && fill.deposit > 0 && (
        <Line>{t("credit", { amount: f.money(sum.credit) })}</Line>
      )}
      <fieldset>
        <legend className="sr-only">{tM("method")}</legend>
        <div className="flex flex-wrap gap-x-5">
          {WAYS.map((way) => {
            const grey = way === "terminal" && c.noCard;
            return (
              <label
                key={way}
                className={cn("flex min-h-11 items-center gap-2", grey && "text-muted-foreground opacity-60")}
              >
                <input
                  type="radio"
                  name="take-way"
                  value={way}
                  className="size-4"
                  checked={c.way === way}
                  disabled={grey}
                  onChange={() => onType({ way })}
                />
                {tWay(way)}
              </label>
            );
          })}
        </div>
        {c.noCard && <Line>{t("noCard")}</Line>}
      </fieldset>
      {noteOpen ? (
        <input
          aria-label={t("note")}
          placeholder={t("note")}
          className={field}
          value={typed.note}
          maxLength={2000}
          onChange={(e) => onType({ note: e.target.value })}
        />
      ) : (
        <Button
          type="button"
          variant="link"
          className="h-11 self-start px-0 sm:h-9"
          onClick={() => setNoteOpen(true)}
        >
          {t("addNote")}
        </Button>
      )}
      <Button
        type="submit"
        className="h-12 w-full sm:h-9 sm:w-auto sm:self-end"
        disabled={pending || !c.ready}
      >
        {c.total === 0
          ? t("none")
          : t(c.rental > 0 ? "sum" : "sumDeposit", { amount: f.money(c.total) })}
      </Button>
    </form>
  );
}

const Line = ({ children }: { children: ReactNode }) => (
  <p className="text-sm text-muted-foreground">{children}</p>
);

function Amount({
  id,
  label,
  value,
  onChange,
  wrong,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Red, and the button waits. */
  wrong: string | null;
  hint?: string | null;
}) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          className={cn(field, "max-w-44 text-right tabular-nums")}
          value={value}
          aria-invalid={wrong !== null || undefined}
          aria-describedby={wrong || hint ? `${id}-says` : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
      {(wrong || hint) && (
        <p
          id={`${id}-says`}
          className={cn("mt-1 text-right text-xs", wrong ? "text-destructive" : "text-muted-foreground")}
        >
          {wrong ?? hint}
        </p>
      )}
    </div>
  );
}

/**
 * In place of the form after a lost answer, or while a press is on its way
 * and the window was opened again: what was sent, to be read and not
 * changed, and the press that sends the very same again.
 */
export function TakeLost({
  press,
  lost,
  refusal,
  currency,
  timeZone,
  pending,
  onAgain,
}: Common & {
  press: TakePress;
  lost: boolean;
  refusal: RefusalAnswer | null;
  pending: boolean;
  onAgain: () => void;
}) {
  const t = useTranslations("OrderActions.take");
  const tL = useTranslations("OrderActions.lost");
  const tM = useTranslations("OrderActions.money");
  const tWay = useTranslations("OrderPage.payments.method");
  const f = useOrderFormat(currency, timeZone);
  // A new object for each answer: the message takes the focus again.
  const noAnswer = useMemo(
    () => ({ ok: false as const, reason: "no_answer", pending }),
    [pending],
  );
  return (
    <form
      data-testid="lost-answer"
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => e.preventDefault()}
    >
      {lost ? (
        <RefusalMessage refusal={noAnswer} action="take_money" currency={currency} timeZone={timeZone} />
      ) : (
        <p role="status" className="text-muted-foreground">
          {tL("sending")}
        </p>
      )}
      {lost && refusal?.reason === "not_allowed" && (
        <RefusalMessage refusal={refusal} quiet currency={currency} timeZone={timeZone} />
      )}
      <dl>
        {press.rental && <Row label={t("rental")}>{f.money(press.rental.amount)}</Row>}
        {press.deposit && <Row label={t("deposit")}>{f.money(press.deposit.amount)}</Row>}
        <Row label={tM("method")}>{tWay(press.way)}</Row>
        {press.note && <Row label={t("note")}>{press.note}</Row>}
      </dl>
      <Button
        type="button"
        className="h-12 w-full sm:h-9 sm:w-auto sm:self-end"
        disabled={pending}
        onClick={onAgain}
      >
        {tL("again")}
      </Button>
    </form>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right tabular-nums [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/** At the top of the page while the window is closed: a press with no sure answer. */
export function TakeNotice({
  press,
  currency,
  timeZone,
  onOpen,
}: Common & { press: TakePress; onOpen: () => void }) {
  const t = useTranslations("OrderActions.lost");
  const tM = useTranslations("OrderActions.money");
  const f = useOrderFormat(currency, timeZone);
  return (
    <div
      role="alert"
      data-testid="lost-notice"
      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <p>{t("notice", { what: tM("paymentTitle"), amount: f.money(pressTotal(press)) })}</p>
      <Button type="button" variant="outline" className="h-11 sm:h-9" onClick={onOpen}>
        {t("open")}
      </Button>
    </div>
  );
}
