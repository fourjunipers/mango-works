"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { PaymentPaper as Paper } from "@/lib/papers-data";
import { MakePaper } from "./make-paper";
import { PaperLinks } from "./paper-links";

/**
 * One payment's paper, in one line: its number with Show and Print, or
 * "Paper missing" with the button that makes it. It needs the shop's address
 * and the payment's entry of orderPapers() and nothing of the page around
 * it, so another order page can take it over as it is. It says nothing of
 * VAT or of who took the money.
 *
 * `opened`: the payment itself is open, not a line of a list. Only there it
 * says that a payment is from before papers were switched on.
 */
export function PaymentPaper({
  slug,
  paper,
  opened = false,
}: {
  slug: string;
  /** undefined: the shop has no papers, or this payment can have none. */
  paper: Paper | undefined;
  opened?: boolean;
}) {
  const t = useTranslations("Papers");
  if (paper?.state === "made" && paper.paper)
    return (
      <div data-testid="payment-paper" className="flex flex-wrap items-center gap-x-2 text-sm">
        <span className="tabular-nums">{paper.paper.code}</span>{" "}
        <PaperLinks slug={slug} id={paper.paper.id} code={paper.paper.code} />
      </div>
    );
  if (paper?.state === "missing")
    return (
      <div data-testid="payment-paper" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-medium text-destructive">{t("missing")}</span>{" "}
        <MakePaper slug={slug} paymentId={paper.paymentId} />
      </div>
    );
  if (paper?.state === "before_switch" && opened)
    return (
      <p data-testid="payment-paper" className="text-sm text-muted-foreground">
        {t("beforeSwitch")}
      </p>
    );
  return null;
}

/**
 * The papers of what was just taken or given back, for the top of the page:
 * those of payments that weren't there when the page was opened, the last
 * ones alone. Nothing on a page just opened.
 */
export function NewPapers({ slug, papers }: { slug: string; papers: Paper[] }) {
  const t = useTranslations("Papers");
  const [seen, setSeen] = useState(() => ({
    all: papers.map((p) => p.paymentId),
    fresh: [] as string[],
  }));
  const came = papers.map((p) => p.paymentId).filter((id) => !seen.all.includes(id));
  if (came.length > 0) setSeen({ all: [...seen.all, ...came], fresh: came });
  const shown = papers.filter(
    (p) => seen.fresh.includes(p.paymentId) && (p.state === "made" || p.state === "missing"),
  );
  // "Take payment" can be far down a phone's page: the number comes to them.
  const box = useRef<HTMLDivElement>(null);
  const newest = seen.fresh.join();
  useEffect(() => {
    if (newest) box.current?.scrollIntoView({ block: "center" });
  }, [newest]);
  if (shown.length === 0) return null;
  return (
    <div
      ref={box}
      role="status"
      data-testid="new-papers"
      className="mb-4 rounded-lg border bg-leaf-soft px-3 py-1 text-foreground"
    >
      {shown.map((p) => (
        <div key={p.paymentId}>
          {p.kind && <span className="sr-only">{t(`kind.${p.kind}`)} </span>}
          <PaymentPaper slug={slug} paper={p} />
        </div>
      ))}
    </div>
  );
}
