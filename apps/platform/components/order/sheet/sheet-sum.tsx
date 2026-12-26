"use client";

import type { ReactNode } from "react";
import { Pencil } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { SheetDeposit, SheetMain, SheetSum as Sum } from "@/lib/order-sheet";
import type { ChargeView, OrderTotals } from "@/lib/order-view";
import { cn } from "@/lib/utils";
import { useChargeWords } from "../charge-words";
import type { OrderFormat } from "../format";
import { Word } from "./sheet-bits";

export type SumHandlers = {
  onTakePayment?: () => void;
  onRefund?: () => void;
  /** Keep what was paid too much. */
  onKeep?: () => void;
  /** Give the deposit back, or keep of it. */
  onGiveBack?: () => void;
  /** The deposit's pencil. */
  onEditDeposit?: () => void;
  onAddCharge?: () => void;
  onRemoveCharge?: (chargeId: string) => void;
  onKeepFromDeposit?: (charge: ChargeView) => void;
};

/**
 * The sum under the lines: Rental, what staff typed, the deposit with its
 * state as a word, and the largest number on the page. What is open is dark
 * and adds up to "To pay"; what is settled is grey. No number is worked out
 * here (lib/order-sheet.ts passes on the database's).
 */
export function SheetSum({
  sum,
  totals,
  main = null,
  f,
  handlers = {},
  archived = false,
}: {
  sum: Sum;
  totals: OrderTotals;
  /** The page's one button: its own word isn't said a second time here. */
  main?: SheetMain | null;
  f: OrderFormat;
  handlers?: SumHandlers;
  archived?: boolean;
}) {
  const t = useTranslations("OrderPage");
  const tSheet = useTranslations("OrderSheet");
  const tStaff = useTranslations("StaffCharges");
  const refusal = useTranslations("OrderActions.refusal");
  const words = useChargeWords(f);
  const h = handlers;
  const { rental, later, deposit, tooMuch, total } = sum;
  const totalLabel =
    total.kind === "to_pay" ? t("depositRule.toPay") : total.kind === "too_much" ? t("paidTooMuch.label") : tSheet("toGiveBack");
  const refund = tooMuch?.refund && main?.action !== "refund" && h.onRefund;
  const giveBack = main?.action === "give_back" || main?.action === "keep_deposit" ? undefined : h.onGiveBack;
  // The button keeps for the oldest charge, then the next one: no second way beside it.
  const keepFor = main?.action === "keep_deposit" ? undefined : h.onKeepFromDeposit;
  const takePayment = sum.takePayment && main?.action !== "take_payment" ? h.onTakePayment : undefined;
  const rows = rental || sum.charges.length > 0 || deposit || later || (tooMuch && total.kind !== "too_much");
  // Of the whole order, what staff typed included: so under the last charge.
  const shown = (rental?.amount ?? 0) + sum.charges.reduce((all, c) => all + c.amount, 0);
  const whole = [
    // "In all" only where the rows show a part of it.
    rental && (rental.open || rental.later) && totals.total !== shown && tSheet("inAll", { amount: f.money(totals.total) }),
    ...totals.vat
      .filter((v) => v.amount !== 0)
      .map(
        (v) =>
          `${t(totals.taxInclusive ? "totals.vatIncluded" : "totals.vatAdded", { rate: f.percent(v.rateBp) })} ${f.money(v.amount)}`,
      ),
  ]
    .filter(Boolean)
    .join(" · ");
  // Due later, and more to say than its day: what was paid, and the next sum of several.
  const ahead =
    rental?.later && (rental.paid !== null || rental.later.more)
      ? [
          rental.paid !== null && tSheet("sumPaid", { amount: f.money(rental.paid) }),
          tSheet(rental.later.more ? "nextOn" : "onDay", { amount: f.money(rental.later.amount), date: f.date(rental.later.at) }),
        ]
          .filter(Boolean)
          .join(" · ")
      : null;
  const keep = tooMuch?.keep && h.onKeep;
  const tooMuchWords = tooMuch && (
    <span className="flex flex-wrap gap-x-5">
      {refund && <Word onClick={refund}>{t("paidTooMuch.refund")}</Word>}
      {keep && <Word onClick={keep}>{t("paidTooMuch.keep")}</Word>}
      {!refund && !keep && main?.action !== "refund" && (
        <span className="text-sm text-muted-foreground">
          {archived ? refusal("order_archived") : t("paidTooMuch.askManager")}
        </span>
      )}
    </span>
  );
  return (
    <div data-testid="new-totals" className="lg:ml-auto lg:w-96">
      <dl className="text-sm">
        {rental && (
          <SumRow
            testId="sum-rental"
            label={t("lines.period")}
            amount={f.money(rental.amount)}
            open={rental.open}
            state={
              rental.open
                ? rental.name && words.name({ name: rental.name } as ChargeView)
                : !rental.later
                  ? t("payments.paid")
                  : ahead
                    ? null
                    : t("chargeStatus.dueOn", { date: f.date(rental.later.at) })
            }
          >
            {ahead && <Small>{ahead}</Small>}
            {rental.open && rental.paid !== null && (
              <Small>{tSheet("partPaid", { paid: f.money(rental.paid), open: f.money(rental.amount) })}</Small>
            )}
            {rental.since && (
              <Small className="text-destructive">{t("chargeStatus.dueSince", { date: f.date(rental.since) })}</Small>
            )}
            <Small>
              {[
                totals.priceChanges !== null && `${t("totals.priceChanges")} ${f.money(totals.priceChanges)}`,
                totals.coupon !== null && `${t("totals.coupon")} ${f.money(-totals.coupon)}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Small>
          </SumRow>
        )}
        {sum.charges.map(({ charge: c, amount, open, dueAt }) => (
          <SumRow
            key={c.id}
            id={`charge-${c.id}`}
            testId={`charge-${c.id}`}
            label={words.name(c)}
            state={open ? null : dueAt ? t("chargeStatus.dueOn", { date: f.date(dueAt) }) : t("payments.paid")}
            amount={f.money(amount)}
            open={open}
          >
            {c.staff?.note && <Small>{c.staff.note}</Small>}
            {(((open || dueAt) && keepFor) || (h.onRemoveCharge && !c.staff?.hasMoney)) && (
              <span className="flex flex-wrap gap-x-5">
                {(open || dueAt) && keepFor && (
                  <Word onClick={() => keepFor(c)}>{tStaff("keepFromDeposit")}</Word>
                )}
                {h.onRemoveCharge && !c.staff?.hasMoney && (
                  <Word onClick={() => h.onRemoveCharge?.(c.id)}>{tStaff("remove")}</Word>
                )}
              </span>
            )}
          </SumRow>
        ))}
        {(rental || sum.charges.length > 0) && whole && (
          <div data-testid="sum-vat" className="pb-1.5">
            <dt className="sr-only">{t("totals.title")}</dt>
            <dd>
              <Small>{whole}</Small>
            </dd>
          </div>
        )}
        {deposit && (
          <DepositRow deposit={deposit} f={f} said={total.kind === "to_give_back"} onEdit={h.onEditDeposit} onGiveBack={giveBack} />
        )}
        {tooMuch && total.kind !== "too_much" && (
          <SumRow testId="paid-too-much" label={t("paidTooMuch.label")} amount={f.money(tooMuch.amount)} open>
            {tooMuchWords}
          </SumRow>
        )}
        {later && (
          <SumRow
            testId="sum-later"
            label={t("payments.dueLater")}
            state={tSheet("next", { date: f.date(later.at) })}
            amount={f.money(later.amount)}
            open={false}
          />
        )}
        <div className={cn(rows && "mt-1 border-t pt-2")} data-testid={total.kind === "too_much" ? "paid-too-much" : undefined}>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-base font-semibold">{totalLabel}</dt>
            <dd className="text-2xl font-bold tabular-nums" data-testid="sheet-total" data-kind={total.kind}>
              {f.money(total.amount)}
            </dd>
          </div>
          {total.kind === "too_much" && <dd>{tooMuchWords}</dd>}
          {total.kind === "to_give_back" && giveBack && (
            <dd>
              <Word data-testid="deposit-give-back" onClick={giveBack}>
                {t("canceled.giveBack")}
              </Word>
            </dd>
          )}
        </div>
      </dl>
      {(takePayment || h.onAddCharge) && (
        <p className="flex flex-wrap gap-x-5 lg:justify-end">
          {h.onAddCharge && <Word onClick={h.onAddCharge}>{tStaff("add")}</Word>}
          {takePayment && (
            <Word data-testid="sheet-take-payment" onClick={takePayment}>
              {t("payments.take")}
            </Word>
          )}
        </p>
      )}
    </div>
  );
}

function DepositRow({
  deposit: d, f, said, onEdit, onGiveBack,
}: {
  deposit: SheetDeposit;
  f: OrderFormat;
  /** "To give back" is the largest number already. */
  said: boolean;
  onEdit?: () => void;
  onGiveBack?: () => void;
}) {
  const t = useTranslations("OrderPage.depositRule");
  const w = d.word;
  const word =
    w.key === "more"
      ? w.productName
        ? t("word.more", { amount: f.money(w.amount), product: w.productName })
        : t("word.moreNoName", { amount: f.money(w.amount) })
      : w.key === "keptPart"
        ? t("word.keptPart", { kept: f.money(w.kept), refunded: f.money(w.refunded) })
        : t(`word.${w.key}`);
  const pencil = d.edit && onEdit && (
    <Button
      type="button"
      variant="ghost"
      className="-my-3 size-11 lg:-my-1.5 lg:size-8"
      aria-label={t("edit")}
      data-testid="deposit-pencil"
      onClick={onEdit}
    >
      <Pencil className="size-3.5" aria-hidden />
    </Button>
  );
  return (
    <SumRow
      testId="deposit-sum"
      label={t("title")}
      after={pencil}
      state={
        <span data-testid="deposit-word" data-word={w.key} className={d.open ? "text-highlight-foreground" : undefined}>
          {word}
        </span>
      }
      amount={d.amount > 0 ? <span data-testid="deposit-to-pay">{f.money(d.amount)}</span> : null}
      open={d.open}
    >
      {d.own && <Small data-testid="deposit-own">{t("ownAmount")}</Small>}
      {d.asked && (
        <Small data-testid="deposit-asked">
          {d.asked.at
            ? t("asked", { asked: f.money(d.asked.asked), taken: f.money(d.asked.taken), date: f.date(d.asked.at) })
            : t("askedNoDate", { asked: f.money(d.asked.asked), taken: f.money(d.asked.taken) })}
        </Small>
      )}
      {d.giveBack > 0 && !said && onGiveBack && (
        <Word data-testid="deposit-give-back" onClick={onGiveBack}>
          {t("giveBack", { amount: f.money(d.giveBack) })}
        </Word>
      )}
    </SumRow>
  );
}

export function SumRow({
  id, testId, label, after, state, amount, open, children,
}: {
  id?: string;
  testId: string;
  label: string;
  after?: ReactNode;
  state?: ReactNode;
  amount: ReactNode;
  /** Counts in "To pay"; else grey. */
  open: boolean;
  children?: ReactNode;
}) {
  return (
    <div id={id} tabIndex={id ? -1 : undefined} data-testid={testId} data-open={open} className="py-1.5 outline-none">
      <div className="flex items-baseline justify-between gap-3">
        <dt className="flex min-w-0 flex-wrap items-center gap-x-2">
          <span>{label}</span>
          {after}
          {state && <span className="text-muted-foreground">{state}</span>}
        </dt>
        <dd className={cn("shrink-0 text-right tabular-nums", open ? "font-semibold" : "text-muted-foreground")}>{amount}</dd>
      </div>
      {children && <dd>{children}</dd>}
    </div>
  );
}

export function Small({ className, children, ...rest }: { className?: string; children: ReactNode; "data-testid"?: string }) {
  return (
    <span className={cn("block text-xs text-muted-foreground empty:hidden", className)} {...rest}>
      {children}
    </span>
  );
}
