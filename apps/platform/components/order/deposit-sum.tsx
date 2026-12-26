"use client";

import { Pencil } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { DepositSumView } from "@/lib/order-view";
import { OrderCard } from "./bits";
import { useOrderFormat } from "./format";

/**
 * The deposit's sum (the deposit rule, one-order-page plan 13.5, pictures
 * 14 and 15): its state as a word, the amount still to pay, one grey line
 * when something was taken once, and "Give back" as a word when the shop
 * holds more than is asked. Every number is the database's (order_deposits):
 * nothing is worked out here. The pencil shows only when `onEdit` is given:
 * to those who may change a price.
 */
export function DepositSum({
  sum,
  currency,
  timeZone,
  onEdit,
  onTake,
}: {
  sum: DepositSumView;
  currency: string;
  timeZone: string;
  onEdit?: () => void;
  /** Opens the payment window: the deposit, or what is asked on top of one taken. */
  onTake?: () => void;
}) {
  const t = useTranslations("OrderPage.depositRule");
  const f = useOrderFormat(currency, timeZone);
  const w = sum.word;
  const word =
    w.key === "more"
      ? w.productName
        ? t("word.more", { amount: f.money(w.amount), product: w.productName })
        : t("word.moreNoName", { amount: f.money(w.amount) })
      : w.key === "keptPart"
        ? t("word.keptPart", { kept: f.money(w.kept), refunded: f.money(w.refunded) })
        : t(`word.${w.key}`);
  const taken = Math.max(sum.covered, sum.inHand);
  return (
    <OrderCard
      title={t("title")}
      action={
        onEdit && (
          <Button
            type="button"
            variant="ghost"
            className="-my-2 -mr-2 h-11 w-11 p-0"
            aria-label={t("edit")}
            data-testid="deposit-pencil"
            onClick={onEdit}
          >
            <Pencil className="size-4" aria-hidden />
          </Button>
        )
      }
    >
      <div className="flex items-start justify-between gap-3 text-sm" data-testid="deposit-sum">
        <p className="min-w-0">
          <span className="font-medium" data-testid="deposit-word" data-word={w.key}>
            {word}
          </span>
          {sum.mode === "own" && (
            <span className="ml-2 text-xs text-muted-foreground" data-testid="deposit-own">
              {t("ownAmount")}
            </span>
          )}
        </p>
        <p className="shrink-0 text-right">
          <span className="block text-xs text-muted-foreground">{t("toPay")}</span>
          <span className="font-semibold tabular-nums" data-testid="deposit-to-pay">
            {f.money(sum.due)}
          </span>
        </p>
      </div>
      {sum.due > 0 && onTake && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2 h-11 sm:h-8"
          onClick={onTake}
        >
          {w.key === "more" ? t("takeMore", { amount: f.money(sum.due) }) : t("take")}
        </Button>
      )}
      {taken > 0 && (
        <p className="mt-1 text-xs text-muted-foreground" data-testid="deposit-asked">
          {sum.takenAt
            ? t("asked", {
                asked: f.money(sum.asked),
                taken: f.money(taken),
                date: f.date(sum.takenAt),
              })
            : t("askedNoDate", { asked: f.money(sum.asked), taken: f.money(taken) })}
        </p>
      )}
      {sum.toGiveBack > 0 && (
        <p className="mt-1 text-sm font-medium" data-testid="deposit-give-back">
          {t("giveBack", { amount: f.money(sum.toGiveBack) })}
        </p>
      )}
    </OrderCard>
  );
}
