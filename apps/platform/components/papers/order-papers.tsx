"use client";

import { useTranslations } from "next-intl";
import type { PapersRead, PaymentPaper as Paper } from "@/lib/papers-data";
import { NewPapers, PaymentPaper } from "./payment-paper";

/**
 * What today's order page needs around PaymentPaper: which payment has which
 * paper, the papers of what was just taken, and the deposit slips. All of
 * the order page's papers are in this folder; the page only places them.
 */
export type OrderPapers = PapersRead<Paper[]>;

const all = (papers: OrderPapers) => ("data" in papers ? papers.data : []);

/** Under a payment or a refund of the list. */
export const paperUnder = (slug: string, papers: OrderPapers) =>
  function Under(paymentId: string) {
    return (
      <PaymentPaper slug={slug} paper={all(papers).find((p) => p.paymentId === paymentId)} />
    );
  };

/** At the top of the page: right after money was taken, its paper. */
export function PapersOnTop({
  slug,
  currency,
  papers,
}: {
  slug: string;
  currency: string;
  papers: OrderPapers;
}) {
  const t = useTranslations("Papers");
  return (
    <>
      {!("data" in papers) && (
        <p role="note" className="mb-4 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground">
          {t("unread")}
        </p>
      )}
      <NewPapers slug={slug} currency={currency} papers={"data" in papers ? papers.data : null} />
    </>
  );
}

/** The slips of the order's deposits, taken and given back, oldest first. */
export function DepositPapers({ slug, papers }: { slug: string; papers: OrderPapers }) {
  const t = useTranslations("Papers.kind");
  const slips = all(papers).filter(
    (p) =>
      (p.paymentKind === "deposit_in" || p.paymentKind === "deposit_out") &&
      (p.state === "made" || p.state === "missing"),
  );
  if (slips.length === 0) return null;
  return (
    <ul className="mt-2 border-t pt-2" data-testid="deposit-papers">
      {slips.map((p) => (
        <li key={p.paymentId}>
          {p.kind && <span className="text-xs text-muted-foreground">{t(p.kind)}</span>}
          <PaymentPaper slug={slug} paper={p} />
        </li>
      ))}
    </ul>
  );
}
