import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { sentenceWords } from "@/lib/report-view";
import type { CashCheck, CashSentence, Read } from "@/lib/sales-data";
import { Figure, ReadFailed, ReportSection, useReportText } from "./bits";

const HEADING = "sales-cash";

function Sentence({
  slug,
  check,
  sentence,
}: {
  slug: string;
  check: CashCheck;
  sentence: CashSentence;
}) {
  const t = useTranslations("Reports.cash");
  const { money, day } = useReportText();
  const { rows, close_id } = sentence;
  return (
    <li className="space-y-1">
      <p>
        {t(`sentence.${sentenceWords(sentence.kind, check)}`, {
          amount: money(sentence.amount, check.currency),
          // "Not counted yet" is about the day asked for, and names none.
          day: day(sentence.day ?? check.day),
          place: sentence.location_name ?? "",
        })}
      </p>{" "}
      {close_id && close_id !== check.close?.id && (
        <Link
          href={`/${slug}/cash/closes/${close_id}`}
          className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
        >
          {t("openClose")}
        </Link>
      )}{" "}
      {rows.length > 0 && (
        <details>
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-muted-foreground underline underline-offset-4">
            {t("rows", { count: rows.length })}
          </summary>
          <ul className="divide-y rounded-md border">
            {rows.map((row) => (
              <li key={row.payment_id}>
                <Link
                  href={`/${slug}/orders/${row.order_id}`}
                  className="flex min-h-11 items-center justify-between gap-3 px-3 text-sm hover:bg-muted/50"
                >
                  <span>{t("order", { number: String(row.order_number) })}</span>{" "}
                  <span className="tabular-nums">
                    {money(row.amount, check.currency)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

/** Cash from sales, or cash deposits: the two are compared apart. */
function Side({
  slug,
  check,
  side,
}: {
  slug: string;
  check: CashCheck;
  side: "sales" | "deposits";
}) {
  const t = useTranslations("Reports.cash");
  const { money } = useReportText();
  const amounts = check[side];
  const sentences = check.sentences.filter((s) => s.money === side);
  const amount = (minor: number) => money(minor, check.currency);
  return (
    <div data-testid={`cash-check-${side}`}>
      <h3 className="text-sm font-medium">{t(side)}</h3>{" "}
      <div className="divide-y">
        <Figure label={t("page")} value={amount(amounts.page)} />{" "}
        {/* No close: the database's 0 is not what a close counted. */}
        {check.close && (
          <>
            <Figure label={t("close")} value={amount(amounts.close)} />{" "}
            <Figure
              strong
              label={t("difference")}
              value={amount(amounts.difference)}
            />
          </>
        )}
      </div>{" "}
      {check.close && amounts.difference === 0 && sentences.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("same")}</p>
      )}{" "}
      {sentences.length > 0 && (
        <ul className="mt-2 space-y-3">
          {sentences.map((sentence, i) => (
            <Sentence key={i} slug={slug} check={check} sentence={sentence} />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * One day's cash at one location beside its cash close, and every row
 * between the two in a sentence (sales plan, section 2.1). A difference the
 * rows don't explain is an error of the read: no figure is shown then.
 */
export function CashCheckCard({
  slug,
  read,
  place,
  day,
  children,
}: {
  slug: string;
  read: Read<CashCheck>;
  place: string;
  day: string;
  /** Another location to compare, when the page shows them all. */
  children?: ReactNode;
}) {
  const t = useTranslations("Reports.cash");
  const { fullDay } = useReportText();
  const check = read.kind === "ready" ? read.data : null;
  const deposits =
    check &&
    (check.deposits.page !== 0 ||
      check.deposits.close !== 0 ||
      check.deposits.difference !== 0 ||
      check.sentences.some((s) => s.money === "deposits"));
  return (
    <ReportSection id={HEADING} title={t("title")}>
      <div className="space-y-3">
        {children}{" "}
        <p className="text-sm text-muted-foreground">
          {t("about", { place, day: fullDay(day) })}
        </p>{" "}
        {read.kind !== "ready" && (
          <ReadFailed kind={read.kind} heading={HEADING} />
        )}
        {check && (
          <>
            {!check.close && <p>{t("noClose")}</p>}{" "}
            <Side slug={slug} check={check} side="sales" />{" "}
            {deposits && <Side slug={slug} check={check} side="deposits" />}{" "}
            <p className="text-sm text-muted-foreground">{t("never")}</p>
          </>
        )}
      </div>
    </ReportSection>
  );
}

/** The address names a location to compare that the shop does not have. */
export function CashUnknownPlace({ children }: { children: ReactNode }) {
  const t = useTranslations("Reports.cash");
  return (
    <ReportSection id={HEADING} title={t("title")}>
      <div className="space-y-3">
        {children} <ReadFailed kind="not_found" heading={HEADING} />
      </div>
    </ReportSection>
  );
}

/** Several days have several closes: one is opened first. */
export function CashOneDay() {
  const t = useTranslations("Reports.cash");
  return (
    <ReportSection id={HEADING} title={t("title")}>
      <p className="text-sm text-muted-foreground">{t("oneDay")}</p>
    </ReportSection>
  );
}
