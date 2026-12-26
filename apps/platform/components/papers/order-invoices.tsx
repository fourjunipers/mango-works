"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { FileText } from "lucide-react";
import { makeInvoiceAction } from "@/app/[tenant]/papers/actions";
import { FocusedAlert } from "@/components/focused-alert";
import { useOrderFormat } from "@/components/order/format";
import { Button } from "@/components/ui/button";
import type { InvoiceAnswer, OrderInvoice, OrderInvoices as Read } from "@/lib/invoices-data";
import { answered } from "@/lib/no-answer";
import type { PapersRead } from "@/lib/papers-data";
import { PaperLinks } from "./paper-links";

/**
 * An order's invoices, in the Payments card: the newest one with what became
 * of the order since, the older ones folded away, the button that makes one,
 * and the order's summary. It needs the shop's address, the order's id and
 * orderInvoices()'s answer, and nothing of the page around it.
 *
 * Nothing at all where the order gets none. With no customer yet the button
 * stays: pressing it says what is missing.
 */
export function OrderInvoices({
  slug,
  orderId,
  read,
}: {
  slug: string;
  orderId: string;
  read: PapersRead<Read>;
}) {
  const t = useTranslations("Papers.invoice");
  const tPapers = useTranslations("Papers");
  const router = useRouter();
  const [answer, setAnswer] = useState<InvoiceAnswer | null>(null);
  const [pending, start] = useTransition();
  // No button: one that can't show what is there could make a second one.
  if (read.kind !== "ready")
    return read.kind === "failed" ? <p className="py-2 text-sm">{t("unread")}</p> : null;
  const { mayMake, whyNot, maySummary, invoices } = read.data;
  const [newest, ...older] = invoices;
  const button = mayMake || whyNot === "customer_needed";
  if (!newest && !button && !maySummary) return null;
  return (
    <div data-testid="order-invoices" className="mb-2 border-t pt-2 text-sm">
      {newest && (
        <div data-testid="newest-invoice">
          <Line slug={slug} invoice={newest} name={tPapers("kind.INV")} />
          {(newest.state === "changed" || newest.state === "settled") && (
            <p className={newest.state === "changed" ? "mb-1.5 font-medium" : "mb-1.5 text-muted-foreground"}>
              {t(newest.state)}
            </p>
          )}
        </div>
      )}
      {older.length > 0 && (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-muted-foreground underline underline-offset-4">
            {t("older", { count: older.length })}
          </summary>
          <ul>
            {older.map((i) => (
              <li key={i.id} className="text-muted-foreground">
                <Line slug={slug} invoice={i} />
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {button && (
          <Button
            type="button"
            variant="outline"
            className="h-11 px-3"
            disabled={pending}
            focusableWhenDisabled
            onClick={() => {
              if (pending) return;
              start(async () => {
                setAnswer(
                  await answered<InvoiceAnswer>(() => makeInvoiceAction(slug, orderId), {
                    ok: false,
                    reason: "no_answer",
                  }),
                );
                router.refresh();
              });
            }}
          >
            {t(pending ? "working" : newest ? "again" : "button")}
          </Button>
        )}
        {maySummary && (
          <a
            className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 font-medium underline underline-offset-4 hover:bg-muted"
            href={`/${slug}/orders/${orderId}/summary/pdf`}
            target="_blank"
            rel="noopener"
            aria-label={`${t("summary")} (${tPapers("newTab")})`}
          >
            <FileText aria-hidden className="size-4" />
            {t("summary")}
          </a>
        )}
      </div>
      {answer?.ok && !pending && (
        <p role="status" className="sr-only">
          {t("done", { code: answer.code })}
        </p>
      )}
      {answer && !answer.ok && !pending && (
        <FocusedAlert answer={answer} className="mt-1 text-sm text-destructive">
          {t(`refused.${answer.reason}`)}
        </FocusedAlert>
      )}
    </div>
  );
}

/** The number and the amount on one line, Show and Print beside or under them. */
function Line({ slug, invoice, name }: { slug: string; invoice: OrderInvoice; name?: string }) {
  // As every amount on the order; only the money is used of it, so any zone does.
  const { money } = useOrderFormat(invoice.currency, "UTC");
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3">
      <span>
        {name && <b className="font-semibold">{name}</b>}{" "}
        <span className="tabular-nums">{invoice.code}</span>{" "}
        <span className="tabular-nums">{money(invoice.total)}</span>
      </span>{" "}
      <span className="-ml-2">
        <PaperLinks slug={slug} id={invoice.id} code={invoice.code} />
      </span>
    </div>
  );
}
