"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { FocusedAlert } from "@/components/focused-alert";
import { Button } from "@/components/ui/button";
import type { CustomerRefusal } from "@/lib/customers";

/**
 * Why a customer wasn't saved, in plain words, with the one thing to do
 * next: reload a stale copy, or open the customer a merged one became. What
 * was typed stays in the form around it.
 */
export function CustomerRefusalMessage({
  refusal,
  slug,
  onReload,
  details = false,
}: {
  refusal: CustomerRefusal;
  slug: string;
  onReload?: () => void;
  /** While adding details to them: they are read again without a button. */
  details?: boolean;
}) {
  const t = useTranslations("Customers");
  return (
    <FocusedAlert
      answer={refusal}
      as="div"
      className="space-y-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <p data-testid="customer-refusal" data-reason={refusal.reason}>
        {t(details && refusal.reason === "stale" ? "duplicates.changed" : `refusal.${refusal.reason}`)}
      </p>
      {refusal.reason === "stale" && onReload && (
        <Button type="button" variant="outline" className="h-11 text-foreground" onClick={onReload}>
          {t("reload")}
        </Button>
      )}
      {refusal.reason === "merged" && refusal.mergedInto && (
        <Link
          href={`/${slug}/customers/${refusal.mergedInto}`}
          className="inline-flex min-h-11 items-center font-medium underline"
        >
          {t("openMerged")}
        </Link>
      )}
    </FocusedAlert>
  );
}
