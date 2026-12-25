"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { BikeList, KeptWords } from "@/components/order/bike-list";
import { RefusalMessage } from "@/components/order/refusal";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import { bikeRows, type Kept } from "@/lib/bike-list";
import { answered } from "@/lib/no-answer";
import { cn } from "@/lib/utils";
import { bikesForLines, type BikesAnswer, type BikesWanted } from "./actions";

/**
 * The bikes of New order's lines (one-order-page.md, section 20.4): the same
 * list as on an order, for the dates typed. It is read for a line that names
 * its bike or has its window open, and again when the dates, the place or
 * `round` change.
 */
export function useBikeLists(
  slug: string,
  locationId: string,
  lines: readonly BikesWanted[],
  round: number,
) {
  const [lists, setLists] = useState<Record<string, BikesAnswer>>({});
  const [again, setAgain] = useState(0);
  const keyOf = ({ productId, pickupAt, returnAt }: BikesWanted) =>
    JSON.stringify([locationId, productId, pickupAt, returnAt]);
  const asked = JSON.stringify([
    ...new Map(
      lines.map((l) => [
        keyOf(l),
        { productId: l.productId, pickupAt: l.pickupAt, returnAt: l.returnAt },
      ]),
    ),
  ]);
  useEffect(() => {
    const asks = JSON.parse(asked) as [string, BikesWanted][];
    if (asks.length === 0) return;
    let live = true;
    // A moment for the dates to be typed.
    const id = setTimeout(() => {
      void answered(() => bikesForLines(slug, locationId, asks.map(([, a]) => a)), null).then(
        (answers) => {
          if (!live) return;
          setLists((now) => {
            const next = { ...now };
            asks.forEach(([key], i) => {
              const answer = answers?.[i] ?? { ok: false as const, reason: "no_answer" };
              // No answer to a second look: the first one stands.
              if (answer.ok || !(answer.reason === "no_answer" && now[key]?.ok)) next[key] = answer;
            });
            return next;
          });
        },
      );
    }, 150);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [slug, locationId, asked, round, again]);
  return {
    /** Undefined: not read yet. */
    of: (line: BikesWanted): BikesAnswer | undefined => lists[keyOf(line)],
    readAgain: () => setAgain((n) => n + 1),
  };
}

/** The plate of a line, pressed to choose; grey with the reason when it can't be had. */
export function LineBike({
  plate,
  kept,
  slug,
  timeZone,
  onPress,
}: {
  /** Null: any free one. */
  plate: string | null;
  kept: Kept | null;
  slug: string;
  timeZone: string;
  onPress: () => void;
}) {
  const t = useTranslations("NewOrderForm");
  const tB = useTranslations("BikeList");
  const words = plate ?? t("anyUnit");
  return (
    <div className="min-w-0">
      <Button
        type="button"
        variant="outline"
        className={cn("h-11 max-w-full sm:h-9", kept && "text-muted-foreground")}
        data-testid="choose-bike"
        data-kept={kept !== null}
        aria-haspopup="dialog"
        aria-label={tB("choose", { plate: words })}
        onClick={onPress}
      >
        <span className={cn("truncate", plate && "font-mono")}>{words}</span>
        <ChevronDown aria-hidden />
      </Button>
      <p aria-live="polite" data-testid="bike-kept" className="mt-1 text-sm text-destructive empty:hidden">
        {kept && (
          <KeptWords
            kept={kept}
            timeZone={timeZone}
            orderHref={(id) => `/${slug}/orders/${id}`}
            newTab
          />
        )}
      </p>
    </div>
  );
}

/** The window: one press chooses the bike, or any free one, and closes it. */
export function BikeWindow({
  name,
  answer,
  chosen,
  onOtherLines,
  slug,
  currency,
  timeZone,
  onPick,
  onAgain,
  onClose,
}: {
  /** The model. */
  name: string;
  /** Undefined: still being read. */
  answer: BikesAnswer | undefined;
  chosen: string | null;
  onOtherLines: ReadonlySet<string>;
  slug: string;
  currency: string;
  timeZone: string;
  onPick: (bike: { unitId: string; name: string | null } | null) => void;
  onAgain: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("NewOrderForm");
  const tB = useTranslations("BikeList");
  const tC = useTranslations("OrderChanges");
  const rows = answer?.ok ? bikeRows(answer.bikes, { chosen, onOtherLines }) : null;
  return (
    <OrderSheet open onClose={onClose} title={tC("assign.title", { name })} tall>
      <BikeList
        form
        newTab
        rows={rows}
        first={{ label: t("anyUnit"), ticked: chosen === null }}
        timeZone={timeZone}
        orderHref={(id) => `/${slug}/orders/${id}`}
        message={
          answer &&
          !answer.ok && (
            <>
              <RefusalMessage refusal={answer} currency={currency} timeZone={timeZone} />
              <Button
                type="button"
                variant="outline"
                className="h-11 self-start sm:h-9"
                onClick={onAgain}
              >
                {tB("readAgain")}
              </Button>
            </>
          )
        }
        onPick={(unitId, ticked) => {
          if (!ticked) {
            const row = rows?.find((r) => r.unitId === unitId);
            onPick(row ? { unitId: row.unitId, name: row.name } : null);
          }
          onClose();
        }}
      />
    </OrderSheet>
  );
}
