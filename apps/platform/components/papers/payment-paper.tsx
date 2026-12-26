"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { PaymentPaper as Paper } from "@/lib/papers-data";
import { isMoneyOut } from "@/lib/papers-kinds";
import { reportMoney } from "@/lib/report-format";
import { SendByEmail } from "@/components/mail/order-mail";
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
        <PaperLinks slug={slug} id={paper.paper.id} code={paper.paper.code} />{" "}
        <SendByEmail mailKey={`paper:${paper.paper.id}`} what={paper.kind ? `${t(`kind.${paper.kind}`)} ${paper.paper.code}` : paper.paper.code} />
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

/** The payments a page has seen, and the last ones that came while it was open. */
export type Seen = { all: string[]; fresh: string[] };

/**
 * `papers` null: they couldn't be read, and nothing is known yet. The first
 * reading that works is what was there already, so none of it is new.
 */
export function newSince(seen: Seen | null, papers: Paper[] | null): Seen | null {
  if (!papers) return seen;
  const ids = papers.map((p) => p.paymentId);
  if (!seen) return { all: ids, fresh: [] };
  const came = ids.filter((id) => !seen.all.includes(id));
  return came.length > 0 ? { all: [...seen.all, ...came], fresh: came } : seen;
}

type Lines = { slug: string; currency: string; papers: Paper[] };

/** What each one is, in words, with its amount; then the paper itself. */
export function NewPaperLines({ slug, currency, papers }: Lines) {
  const t = useTranslations("Papers");
  const locale = useLocale();
  return papers.map((p) => (
    <div key={p.paymentId} className="flex flex-wrap items-center gap-x-3 text-sm">
      {p.kind && (
        <span>
          <span className="font-medium">{t(`kind.${p.kind}`)}</span>{" "}
          <span className="tabular-nums">
            {reportMoney(isMoneyOut(p.kind) ? -p.amount : p.amount, currency, locale)}
          </span>
        </span>
      )}{" "}
      <PaymentPaper slug={slug} paper={p} />
    </div>
  ));
}

/**
 * The papers of what was just taken or given back, for the top of the page:
 * those of payments that weren't there when the page was opened, the last
 * ones alone. Nothing on a page just opened. `papers` null: not readable now.
 */
export function NewPapers({
  slug,
  currency,
  papers,
}: Omit<Lines, "papers"> & { papers: Paper[] | null }) {
  const [seen, setSeen] = useState(() => newSince(null, papers));
  const now = newSince(seen, papers);
  if (now !== seen) setSeen(now);
  const fresh = seen?.fresh ?? [];
  const shown = (papers ?? []).filter(
    (p) => fresh.includes(p.paymentId) && (p.state === "made" || p.state === "missing"),
  );
  // "Take payment" can be far down a phone's page: the number comes to them.
  const box = useRef<HTMLDivElement>(null);
  const newest = fresh.join();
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
      <NewPaperLines slug={slug} currency={currency} papers={shown} />
    </div>
  );
}
