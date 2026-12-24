import Link from "next/link";
import { useTranslations } from "next-intl";
import type { RenewalKind } from "@/lib/fleet";
import { daysUntil } from "@/lib/renewals";
import type { CalendarDate } from "@/lib/shop-time";

export type DueRenewal = {
  id: string;
  unit_id: string;
  plate: string | null;
  kind: RenewalKind;
  expires_at: string;
};

/**
 * Maintenance › Due and overdue: the tax and insurance renewals due or
 * expired across the fleet, in the order given (renewalsDueNow(): soonest
 * expiry first, as on the Dashboard), each opening its vehicle. The
 * services due are their own list above it (components/care/due-services).
 */
export function DueRenewals({
  slug,
  today,
  items,
}: {
  slug: string;
  today: CalendarDate;
  items: DueRenewal[];
}) {
  const t = useTranslations("Fleet.renewals");
  const tFleet = useTranslations("Fleet");
  const tDash = useTranslations("Dashboard");
  return (
    <section aria-labelledby="due-renewals" data-testid="due-renewals">
      <h3 id="due-renewals" className="font-medium">
        {t("title")}
      </h3>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          {tDash("noRenewals")}
        </p>
      ) : (
        <ul className="mt-2 divide-y overflow-hidden rounded-lg border bg-card">
          {items.map((item) => {
            const days = daysUntil(item.expires_at, today);
            return (
              <li key={item.id} data-testid="due-renewal">
                <Link
                  href={`/${slug}/fleet/units/${item.unit_id}`}
                  className="flex min-h-11 items-center justify-between gap-3 px-3 py-2 hover:bg-muted"
                >
                  <span className="min-w-0">
                    <span className="block [overflow-wrap:anywhere]">
                      {item.plate ?? tFleet("noPlate")} ·{" "}
                      {t(`kind.${item.kind}`)}
                    </span>
                    <span
                      className={
                        days < 0
                          ? "block text-sm font-medium text-destructive"
                          : "block text-sm text-muted-foreground"
                      }
                    >
                      {days < 0
                        ? t("expiredAgo", { days: -days })
                        : t("dueIn", { days })}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
