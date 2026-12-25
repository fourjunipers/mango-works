import Link from "next/link";
import { useTranslations } from "next-intl";
import { Chip } from "@/components/order/bits";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  detailsToAdd,
  sameContact,
  type CustomerDuplicate,
  type CustomerValues,
  type DetailField,
  type ExistingCustomer,
} from "@/lib/customers";
import { cn } from "@/lib/utils";

/**
 * Customers who may be the same person (customer_duplicates()): shown, never
 * a block. From a form each opens in a new tab, so what was typed stays. On
 * a profile each also has Merge, with the customer of that profile.
 */
export function DuplicateList({
  rows,
  slug,
  newTab = false,
  mergeWith,
}: {
  rows: readonly CustomerDuplicate[];
  slug: string;
  newTab?: boolean;
  /** The customer each can be merged with: owners and managers, on that customer's profile. */
  mergeWith?: string;
}) {
  const t = useTranslations("Customers");
  return (
    <ul className="divide-y rounded-md border bg-card text-foreground" data-testid="duplicates">
      {rows.map((row) => (
        <li key={row.id} className={cn(mergeWith && "flex items-center gap-2 pr-3")}>
          <Link
            href={`/${slug}/customers/${row.id}`}
            {...(newTab ? { target: "_blank", rel: "noopener" } : {})}
            className="flex min-h-11 min-w-0 flex-1 flex-col gap-1 px-3 py-2 text-sm hover:bg-muted/50"
          >
            <span
              id={`duplicate-${row.id}`}
              className="font-medium break-words underline underline-offset-4"
            >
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
          {mergeWith && (
            <Link
              href={`/${slug}/customers/${mergeWith}/merge/${row.id}`}
              aria-describedby={`duplicate-${row.id}`}
              className={cn(buttonVariants({ variant: "outline" }), "h-11 shrink-0 px-4")}
            >
              {t("merge.button")}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Customers who may be the new one being typed, on New order's quick add
 * and on Customers. The same phone or email gives three choices: use them,
 * use them and add what was typed where they have nothing yet (shown
 * first), or add a new customer. The same name alone is a hint. An archived
 * one can't go on an order (the database refuses it), so New order opens
 * their profile instead, where they can be brought back.
 */
export function ExistingCustomers({
  rows,
  slug,
  place,
  typed,
  photos = 0,
  display = (_, value) => value,
  pending = false,
  settling = false,
  onUse,
  onAdd,
  onNew,
}: {
  rows: readonly ExistingCustomer[];
  slug: string;
  place: "order" | "customers";
  typed: Partial<CustomerValues>;
  /** Photos chosen here, which would go to them too. */
  photos?: number;
  /** How a value is shown: a country by its name, not its code. */
  display?: (field: DetailField, value: string) => string;
  pending?: boolean;
  /** They just appeared: a press is ignored (useExisting()). */
  settling?: boolean;
  onUse: (customer: ExistingCustomer) => void;
  onAdd: (customer: ExistingCustomer, details: Partial<CustomerValues>) => void;
  onNew: () => void;
}) {
  const t = useTranslations("Customers");
  const tN = useTranslations("NewOrderForm.customer");
  const tP = useTranslations("Files.photos");
  const choice = rows.some(sameContact);
  const button = "h-auto min-h-11 max-w-full py-2 text-left break-words whitespace-normal";
  return (
    <div
      id="existing-customers"
      data-testid="existing-customers"
      role="group"
      aria-label={t("duplicates.title")}
      tabIndex={-1}
      // Every press in here, the links' too.
      onClickCapture={(event) => {
        if (!settling) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      className="scroll-mt-20 rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
    >
      <p className="font-medium">{t("duplicates.title")}</p>
      <p className="mb-2">
        {choice
          ? t("duplicates.contact")
          : place === "order"
            ? tN("existingHelp")
            : t("duplicates.help")}
      </p>
      <ul className="divide-y rounded-md border bg-card text-foreground">
        {rows.map((row) => {
          const usable = place === "customers" || !row.archived;
          const details = sameContact(row) && usable ? detailsToAdd(typed, row.empty) : {};
          const added = Object.entries(details) as [DetailField, string | string[]][];
          return (
            <li key={row.id} className="space-y-1.5 px-3 py-2">
              {place === "customers" || row.archived ? (
                <Link
                  href={`/${slug}/customers/${row.id}`}
                  target="_blank"
                  rel="noopener"
                  className="flex min-h-11 items-center font-medium underline underline-offset-4"
                >
                  <span className="min-w-0 break-words">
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
              {!usable && <p className="text-muted-foreground">{tN("existingArchived")}</p>}
              {usable && (place === "order" || sameContact(row)) && (
                <Button
                  type="button"
                  variant="outline"
                  className={button}
                  disabled={pending}
                  aria-disabled={settling || undefined}
                  onClick={() => onUse(row)}
                >
                  {t("duplicates.use", { name: row.name })}
                </Button>
              )}
              {(added.length > 0 || (photos > 0 && usable && sameContact(row))) && (
                <div className="space-y-1.5 border-t pt-2">
                  <div data-testid="will-be-added">
                    <p>{t("duplicates.willAdd", { name: row.name })}</p>{" "}
                    <dl>
                      {added.map(([field, value]) => (
                        <div key={field} className="flex gap-2">
                          <dt className="shrink-0 text-muted-foreground">{t(`field.${field}`)}</dt>{" "}
                          <dd className="min-w-0 font-medium break-words whitespace-pre-line">
                            {Array.isArray(value) ? value.join(", ") : display(field, value)}
                          </dd>{" "}
                        </div>
                      ))}
                      {photos > 0 && (
                        <div className="flex gap-2">
                          <dt className="shrink-0 text-muted-foreground">{tP("title")}</dt>{" "}
                          <dd className="min-w-0 font-medium">{tP("count", { count: photos })}</dd>
                        </div>
                      )}
                    </dl>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    className={button}
                    disabled={pending}
                  aria-disabled={settling || undefined}
                    onClick={() => onAdd(row, details)}
                  >
                    {t("duplicates.useAndAdd", { name: row.name })}
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {choice && (
        <Button
          type="button"
          variant="outline"
          className={cn(button, "mt-3 text-foreground")}
          disabled={pending}
                  aria-disabled={settling || undefined}
          onClick={onNew}
        >
          {t("duplicates.addNew")}
        </Button>
      )}
    </div>
  );
}
