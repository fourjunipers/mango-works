"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import type { PaymentKind, PaymentsView } from "@/lib/order-view";
import { cn } from "@/lib/utils";
import type { OrderFormat } from "../format";
import { Flat } from "./sheet-bits";

/** Kinds that take money back off the order: shown with a minus. */
const outgoing: PaymentKind[] = ["refund", "chargeback", "credit_write_off"];

/**
 * The right column: Agreement, Payments with their papers, Notes, History. On
 * a phone each is one line that unfolds. A part with nothing in it isn't there.
 */
export function SheetSide({
  payments,
  f,
  notes,
  agreement,
  history,
  paperUnder,
  depositPapers,
}: {
  payments: PaymentsView;
  f: OrderFormat;
  notes: string | null;
  agreement?: ReactNode;
  history?: ReactNode;
  /** One line under a payment: its paper. */
  paperUnder?: (paymentId: string) => ReactNode;
  depositPapers?: ReactNode;
}) {
  const t = useTranslations("OrderPage");
  const tSheet = useTranslations("OrderSheet");
  const tAgreement = useTranslations("Agreements");
  const tHistory = useTranslations("OrderActions.history");
  return (
    <aside className="divide-y border-t lg:border-t-0">
      {agreement && (
        <Fold title={tAgreement("title")} testId="side-agreement">
          <Flat titled>{agreement}</Flat>
        </Fold>
      )}
      <Fold
        title={t("payments.title")}
        testId="side-payments"
        short={payments.paid > 0
            ? tSheet("sumPaid", { amount: f.money(payments.paid) })
            : payments.entries.length === 0
              ? t("payments.none")
              : undefined}
      >
        {payments.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground max-lg:hidden">{t("payments.none")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {[...payments.entries].reverse().map((p) => {
              const minus = outgoing.includes(p.kind);
              return (
                <li key={p.id} className="text-sm" data-testid={`payment-${p.id}`}>
                  <div className="flex justify-between gap-2">
                    <span className="min-w-0">
                      {t(`payments.kind.${p.kind}`)}
                      {p.kind !== "credit_write_off" && ` · ${t(`payments.method.${p.method}`)}`}
                      <span className="block text-xs text-muted-foreground">{f.when(p.receivedAt)}</span>
                    </span>
                    <span className={cn("whitespace-nowrap tabular-nums", minus && "text-destructive")}>
                      {minus && "−"}
                      {f.money(p.amount)}
                    </span>
                  </div>
                  {paperUnder?.(p.id)}
                </li>
              );
            })}
          </ul>
        )}
        {depositPapers && <Flat className="mt-2 empty:hidden">{depositPapers}</Flat>}
      </Fold>
      {notes && (
        <Fold title={t("notes.title")} testId="side-notes" short={notes}>
          <p className="text-sm break-words whitespace-pre-line">{notes}</p>
        </Fold>
      )}
      {history && (
        <Fold title={tHistory("title")} testId="side-history">
          <Flat titled>{history}</Flat>
        </Fold>
      )}
    </aside>
  );
}

/** Open from 1024 px; below it one line with a short word of what is inside. */
function Fold({ title, short, testId, children }: { title: string; short?: string; testId: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section aria-label={title} data-testid={testId} className="py-1 lg:py-4 lg:first:pt-0">
      <h2 className="mb-2 text-sm font-semibold max-lg:hidden">{title}</h2>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((now) => !now)}
        className="flex min-h-11 w-full items-center gap-3 rounded-sm text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
      >
        <span className="font-semibold">{title}</span>
        <span className="min-w-0 flex-1 truncate text-right text-muted-foreground">{!open && short}</span>
        <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", open && "rotate-180")} />
      </button>
      <div id={id} className={cn(open ? "max-lg:pb-3" : "max-lg:hidden")}>
        {children}
      </div>
    </section>
  );
}
