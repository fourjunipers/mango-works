import { useLocale, useTranslations } from "next-intl";
import { dayWords } from "@/lib/care-words";
import type { RenewalKind } from "@/lib/fleet";
import { daysUntil, renewalState, type Renewal } from "@/lib/renewals";
import type { CalendarDate } from "@/lib/shop-time";
import { cn } from "@/lib/utils";

/**
 * A vehicle's tax and insurance, from the latest record of each kind: the
 * two dates everyone needs, and the others it has. One that is expired or
 * about to says so. On the vehicle page and the bike card.
 */
export function RenewalDates({
  latest,
  today,
  reminderDays,
}: {
  latest: Partial<Record<RenewalKind, Renewal>>;
  today: CalendarDate;
  reminderDays: readonly number[];
}) {
  const t = useTranslations("Fleet.renewals");
  const locale = useLocale();
  const headline: RenewalKind[] = ["road_tax", "compulsory_insurance"];
  if (latest.voluntary_insurance) headline.push("voluntary_insurance");
  if (latest.inspection) headline.push("inspection");
  return (
    <dl className="grid gap-3 sm:grid-cols-2">
      {headline.map((kind) => {
        const record = latest[kind];
        const state = record
          ? renewalState(record.expires_at, today, reminderDays)
          : "none";
        const days = record ? daysUntil(record.expires_at, today) : 0;
        return (
          <div
            key={kind}
            className={cn(
              "rounded-md border p-3",
              state === "expired" && "border-destructive/40 bg-destructive/5",
              state === "due" &&
                "border-highlight-border bg-highlight text-highlight-foreground",
            )}
          >
            <dt className="text-sm font-medium">{t(`expires.${kind}`)}</dt>
            <dd className="mt-1 text-lg font-semibold">
              {record ? dayWords(record.expires_at, locale) : t("none")}
            </dd>
            {record && state !== "ok" && (
              <dd className="text-sm">
                {state === "expired"
                  ? t("expiredAgo", { days: -days })
                  : t("dueIn", { days })}
              </dd>
            )}
          </div>
        );
      })}
    </dl>
  );
}
