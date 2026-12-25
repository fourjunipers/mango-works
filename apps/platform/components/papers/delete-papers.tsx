"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { MissingTaxPapers, PapersRead } from "@/lib/papers-data";

type Papers = PapersRead<MissingTaxPapers> | null;

const link = "inline-flex min-h-11 items-center font-medium underline underline-offset-4";

/**
 * Before a customer is deleted: a tax paper made afterwards would lack the
 * address and tax ID that go with the customer. A warning, never a stop.
 */
export function MissingPapersWarning({ slug, papers }: { slug: string; papers: Papers }) {
  const t = useTranslations("Customers.delete");
  if (!papers) return null;
  const read = "data" in papers ? papers.data : null;
  if (read?.count === 0) return null;
  return (
    <div
      role="note"
      data-testid="delete-papers"
      className="rounded-lg border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
    >
      <p className="font-medium">
        {read ? t("papers.missing", { count: read.count }) : t("papers.unread")}
      </p>
      <p className="flex flex-wrap gap-x-4">
        {read?.orders.map((o) => (
          <Link key={o.id} href={`/${slug}/orders/${o.id}`} className={link}>
            {t("order", { number: String(o.number) })}
          </Link>
        ))}
        <Link href={`/${slug}/papers`} className={link}>
          {t("papers.open")}
        </Link>
      </p>
    </div>
  );
}

/** Under "What stays", in a shop that has papers. */
export function PapersStay({ papers }: { papers: Papers }) {
  const t = useTranslations("Customers.delete.papers");
  if (!papers || ("data" in papers && !papers.data.on)) return null;
  return <li data-testid="delete-papers-stay">{t("stay")}</li>;
}
