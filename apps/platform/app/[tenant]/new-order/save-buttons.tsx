"use client";

import { useTranslations } from "next-intl";
import type { OrderFormat } from "@/components/order/format";
import { Button } from "@/components/ui/button";

export type SaveButtonsProps = {
  /** The price shown is this draft's, and nothing is being sent. */
  saveable: boolean;
  /** Lines, but no customer: Reserve waits for one. */
  customerMissing: boolean;
  /** What the free count lets through (saveState()). */
  state: { can: boolean; short: number };
  /** When a hold made now ends, by the shop's clock. */
  holdEnds: string;
  /** A line names its vehicle: a draft doesn't keep it. */
  plateChosen: boolean;
  onPlace: (how: "hold" | "draft" | "reserve") => void;
};

/** When a hold made now ends; past midnight the time alone would say the wrong day. */
export const holdEndsText = (f: OrderFormat, holdEnds: string, now: Date): string =>
  f.date(holdEnds) === f.date(now.toISOString()) ? f.time(holdEnds) : f.when(holdEnds);

/**
 * Reserve, Hold and Save as draft. Too few free: Reserve and Hold are off
 * where the shop doesn't overbook (the line says why), else Reserve says how
 * many are short. A draft holds no vehicle, so it can always be saved.
 */
export function SaveButtons({
  saveable,
  customerMissing,
  state,
  holdEnds,
  plateChosen,
  onPlace,
}: SaveButtonsProps) {
  const t = useTranslations("NewOrderForm");
  const tP = useTranslations("OrderPage");
  return (
    <div className="flex flex-col gap-2">
      <Button
        className="h-11"
        data-testid="new-reserve"
        disabled={!saveable || customerMissing || !state.can}
        onClick={() => onPlace("reserve")}
      >
        {state.can && state.short > 0 ? t("reserveShort", { count: state.short }) : t("reserve")}
      </Button>
      {customerMissing && (
        <p className="text-xs text-muted-foreground">{tP("customer.noneHelp")}</p>
      )}
      <Button
        variant="outline"
        className="h-11"
        data-testid="new-hold"
        disabled={!saveable || !state.can}
        onClick={() => onPlace("hold")}
      >
        {t("hold", { time: holdEnds })}
      </Button>
      <Button
        variant="outline"
        className="h-11"
        data-testid="new-draft"
        disabled={!saveable}
        onClick={() => onPlace("draft")}
      >
        {t("draft")}
      </Button>
      {plateChosen && <p className="text-xs text-muted-foreground">{t("draftPlate")}</p>}
    </div>
  );
}
