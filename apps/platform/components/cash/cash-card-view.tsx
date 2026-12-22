import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import type { CashCardData } from "@/lib/cash-requests";
import { yesterdayNotClosed, type CashPreview } from "@/lib/cash-close";
import type { Person } from "@/lib/cash-view";
import { useCashText, useWho } from "./bits";

/** "Closed 20:02 by Nok: ฿20 short", or not closed yet. */
export function CloseStatus({
  preview,
  people,
}: {
  preview: CashPreview;
  people: Person[];
}) {
  const t = useTranslations("Cash.status");
  const { time, difference } = useCashText(preview.currency, preview.timezone);
  const who = useWho(people);
  const last = preview.last_close;
  if (preview.closed_today && last)
    return t("closed", {
      time: time(last.at),
      who: who(last.closed_by),
      difference: difference(last.difference),
    });
  return t("open");
}

export function CashCardView({
  slug,
  placeId,
  placeName,
  card,
  people,
}: {
  slug: string;
  placeId: string;
  placeName: string | null;
  card: CashCardData;
  people: Person[];
}) {
  const t = useTranslations("Cash");
  const preview = card.kind === "ready" ? card.preview : null;
  return (
    <section
      aria-labelledby="cash-card"
      data-testid="cash-card"
      className="mb-5 rounded-lg border bg-card"
    >
      <Link
        href={`/${slug}/cash?place=${placeId}`}
        className="flex items-center gap-3 rounded-lg p-4 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <div className="min-w-0 flex-1">
          <h2 id="cash-card" className="font-semibold">
            {t("card.title")}
            {placeName && ` · ${placeName}`}
          </h2>
          {preview ? (
            <CardFigures preview={preview} people={people} />
          ) : (
            <p className="mt-1 text-sm">{t("card.failed")}</p>
          )}
        </div>
        <ChevronRight
          aria-hidden
          className="size-5 shrink-0 text-muted-foreground"
        />
      </Link>
    </section>
  );
}

function CardFigures({
  preview,
  people,
}: {
  preview: CashPreview;
  people: Person[];
}) {
  const t = useTranslations("Cash");
  const { money } = useCashText(preview.currency, preview.timezone);
  return (
    <>
      {preview.drawer_now !== null && (
        <p className="mt-1">
          <span className="text-sm text-muted-foreground">
            {t("drawerNow")}
          </span>{" "}
          <span className="font-semibold tabular-nums">
            {money(preview.drawer_now)}
          </span>
        </p>
      )}
      <p className="mt-1 text-sm">
        <CloseStatus preview={preview} people={people} />
      </p>
      {!preview.closed_today && yesterdayNotClosed(preview) && (
        <p className="mt-1 text-sm text-highlight-foreground">
          {t("status.yesterday")}
        </p>
      )}
    </>
  );
}
