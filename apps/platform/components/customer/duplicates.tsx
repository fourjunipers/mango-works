import Link from "next/link";
import { useTranslations } from "next-intl";
import { Chip } from "@/components/order/bits";
import { Button } from "@/components/ui/button";
import type { CustomerDuplicate, ExistingCustomer } from "@/lib/customers";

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

/**
 * The same hint on New order's quick add: one tap uses the customer there
 * already is. An archived one can't go on an order (the database refuses
 * it), so it opens its profile instead, where it can be brought back.
 */
export function ExistingCustomers({
  rows,
  slug,
  onUse,
}: {
  rows: readonly ExistingCustomer[];
  slug: string;
  onUse: (customer: ExistingCustomer) => void;
}) {
  const t = useTranslations("Customers");
  const tN = useTranslations("NewOrderForm.customer");
  return (
    <div
      data-testid="existing-customers"
      className="mt-3 rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
    >
      <p className="font-medium">{t("duplicates.title")}</p>
      <p className="mb-2">{tN("existingHelp")}</p>
      <ul className="divide-y rounded-md border bg-card text-foreground">
        {rows.map((row) => (
          <li key={row.id} className="space-y-1 px-3 py-2">
            {row.archived ? (
              <Link
                href={`/${slug}/customers/${row.id}`}
                target="_blank"
                rel="noopener"
                className="flex min-h-11 items-center font-medium break-words underline underline-offset-4"
              >
                <span className="min-w-0">
                  {row.name}
                  <span className="sr-only"> ({t("duplicates.newTab")})</span>
                </span>
              </Link>
            ) : (
              <p className="font-medium break-words">{row.name}</p>
            )}
            <p className="break-words text-muted-foreground">
              {[row.phone, row.email].filter(Boolean).join(" · ")}
            </p>
            <p className="flex flex-wrap gap-1">
              {row.doNotRent && <Chip tone="bad">{t("doNotRent")}</Chip>}
              {row.matches.map((match) => (
                <Chip key={match} tone="highlight">
                  {t(`duplicates.match.${match}`)}
                </Chip>
              ))}
              {row.archived && <Chip>{t("archived")}</Chip>}
            </p>
            {row.archived ? (
              <p className="text-muted-foreground">{tN("existingArchived")}</p>
            ) : (
              <Button
                type="button"
                variant="outline"
                className="h-auto min-h-11 max-w-full py-2 text-left break-words whitespace-normal"
                onClick={() => onUse(row)}
              >
                {tN("useMerged", { name: row.name })}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
