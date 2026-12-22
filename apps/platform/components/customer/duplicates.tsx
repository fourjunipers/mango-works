import Link from "next/link";
import { useTranslations } from "next-intl";
import { Chip } from "@/components/order/bits";
import type { CustomerDuplicate } from "@/lib/customers";

/**
 * Customers who may be the same person (customer_duplicates()): shown, never
 * a block. From a form each opens in a new tab, so what was typed stays.
 */
export function DuplicateList({
  rows,
  slug,
  newTab = false,
}: {
  rows: readonly CustomerDuplicate[];
  slug: string;
  newTab?: boolean;
}) {
  const t = useTranslations("Customers");
  return (
    <ul className="divide-y rounded-md border bg-card text-foreground" data-testid="duplicates">
      {rows.map((row) => (
        <li key={row.id}>
          <Link
            href={`/${slug}/customers/${row.id}`}
            {...(newTab ? { target: "_blank", rel: "noopener" } : {})}
            className="flex min-h-11 flex-col gap-1 px-3 py-2 text-sm hover:bg-muted/50"
          >
            <span className="font-medium break-words underline underline-offset-4">
              {row.full_name}
              {newTab && <span className="sr-only"> ({t("duplicates.newTab")})</span>}
            </span>
            <span className="break-words text-muted-foreground">
              {[row.phone, row.email].filter(Boolean).join(" · ")}
            </span>
            <span className="flex flex-wrap gap-1">
              {row.matches.map((match) => (
                <Chip key={match} tone="highlight">
                  {t(`duplicates.match.${match}`)}
                </Chip>
              ))}
              {row.archived && <Chip>{t("archived")}</Chip>}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
