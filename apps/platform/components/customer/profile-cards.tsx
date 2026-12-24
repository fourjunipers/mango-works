import { useLocale, useTranslations } from "next-intl";
import { OrderCard } from "@/components/order/bits";
import type { CustomerHistoryLine } from "@/lib/customer-history";
import type {
  CustomerDuplicate,
  CustomerFields,
  CustomerRefusal,
  CustomerTotals,
} from "@/lib/customers";
import { formatMoney } from "@/lib/money";
import { formatInstant } from "@/lib/shop-time";
import { DuplicateList } from "./duplicates";

/** The customer's contact details; an empty one is left out. */
export function ContactCard({
  customer,
  country,
  language,
}: {
  customer: CustomerFields;
  /** The nationality and the language, named in the viewer's language. */
  country: string | null;
  language: string | null;
}) {
  const t = useTranslations("Customers");
  const rows = [
    ["phone", customer.phone],
    ["email", customer.email],
    ["line_id", customer.line_id],
    ["nationality", country],
    ["language", language],
    ["local_address", customer.local_address],
  ] as const;
  const shown = rows.filter(([, value]) => value);
  return (
    <OrderCard title={t("profile.contact")}>
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("profile.noContact")}</p>
      ) : (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
          {shown.map(([field, value]) => (
            <div key={field} className="contents">
              <dt className="text-muted-foreground">{t(`field.${field}`)}</dt>
              <dd className="break-words whitespace-pre-line">
                {field === "phone" && /\d/.test(value!) ? (
                  <a href={`tel:${value!.replace(/[^\d+]/g, "")}`} className="underline">
                    {value}
                  </a>
                ) : (
                  value
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </OrderCard>
  );
}

/**
 * The customer's money as customer_view() answers it: one block per
 * currency, each figure shown as it came. Nothing is added up here, within a
 * currency or across two.
 */
export function TotalsCards({
  totals,
  completedRentals,
}: {
  totals: readonly CustomerTotals[];
  completedRentals: number;
}) {
  const t = useTranslations("Customers.profile");
  const locale = useLocale();
  return (
    <OrderCard title={t("totals")}>
      <p className="text-sm" data-testid="completed-rentals">
        {t("completed", { count: completedRentals })}
      </p>
      {totals.length === 0 && (
        <p className="mt-1 text-sm text-muted-foreground">{t("noTotals")}</p>
      )}
      {totals.map((total) => (
        <dl
          key={total.currency}
          aria-label={t("totalsIn", { currency: total.currency })}
          data-testid={`totals-${total.currency}`}
          className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-t pt-3 text-sm sm:grid-cols-5"
        >
          <div>
            <dt className="text-muted-foreground">{t("orders")}</dt>
            <dd className="font-semibold tabular-nums">{total.orders}</dd>
          </div>
          {(["charged", "paid", "owed", "credit"] as const).map((figure) => (
            <div key={figure}>
              <dt className="text-muted-foreground">{t(figure)}</dt>
              <dd
                data-testid={`${figure}-${total.currency}`}
                className={
                  figure === "owed" && total.owed > 0
                    ? "font-semibold text-destructive tabular-nums"
                    : "font-semibold tabular-nums"
                }
              >
                {formatMoney(total[figure], total.currency, locale)}
              </dd>
            </div>
          ))}
        </dl>
      ))}
      <p className="mt-3 text-xs text-muted-foreground">{t("totalsHelp")}</p>
    </OrderCard>
  );
}

/** Who may be the same person: nothing when nobody is, and a failed read says so. */
export function PossibleDuplicatesCard({
  answer,
  slug,
  customerId,
}: {
  answer: { ok: true; rows: readonly CustomerDuplicate[] } | CustomerRefusal;
  slug: string;
  /** Whose profile this is: each of the others can be merged with them. */
  customerId?: string;
}) {
  const t = useTranslations("Customers.duplicates");
  if (answer.ok && answer.rows.length === 0) return null;
  return (
    <OrderCard title={t("title")}>
      {answer.ok ? (
        <>
          <p className="mb-2 text-sm text-muted-foreground">{t("profileHelp")}</p>
          <DuplicateList rows={answer.rows} slug={slug} mergeWith={customerId} />
        </>
      ) : (
        <p role="alert" className="text-sm text-destructive">
          {t("failed")}
        </p>
      )}
    </OrderCard>
  );
}

/** The customer's changes, newest first; a contact is never shown, only that it changed. */
export function ChangesCard({
  lines,
  names,
  timeZone,
}: {
  /** Null when they couldn't be read. */
  lines: readonly CustomerHistoryLine[] | null;
  names: ReadonlyMap<string, string>;
  timeZone: string;
}) {
  const t = useTranslations("Customers");
  const locale = useLocale();
  const say = (change: CustomerHistoryLine["changes"][number]): string => {
    switch (change.kind) {
      case "created":
      case "archived":
      case "unarchived":
      case "flagCleared":
        return t(`changes.${change.kind}`);
      case "flagSet":
      case "flagReason":
        return t(`changes.${change.kind}`, { reason: change.reason });
      case "merged":
        return t("changes.merged", { count: change.orders });
      case "contact":
        return t(`changes.contact.${change.how}`, { field: t(`field.${change.field}`) });
      case "field": {
        const field = t(`field.${change.field}`);
        if (change.to === null) return t("changes.fieldRemoved", { field, from: change.from ?? "" });
        return change.from === null
          ? t("changes.fieldSet", { field, to: change.to })
          : t("changes.fieldChanged", { field, from: change.from, to: change.to });
      }
    }
  };
  return (
    <OrderCard title={t("changes.title")}>
      {!lines || lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t(lines ? "changes.none" : "changes.failed")}
        </p>
      ) : (
        <ol className="space-y-3 text-sm" data-testid="customer-changes">
          {lines.map((line) => (
            <li key={line.key}>
              <p className="text-xs text-muted-foreground">
                {line.actor
                  ? (names.get(line.actor) ?? t("changes.formerMember"))
                  : t("changes.system")}
                ,{" "}
                {formatInstant(new Date(line.at), timeZone, locale)}
              </p>
              {line.changes.map((change, i) => (
                <p key={i} className="break-words whitespace-pre-line">
                  {say(change)}
                </p>
              ))}
            </li>
          ))}
        </ol>
      )}
    </OrderCard>
  );
}
