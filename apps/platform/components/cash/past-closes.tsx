import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { Chip } from "@/components/order/bits";
import type { CashRow } from "@/lib/cash-close";
import type { CashClose, EntryDetails, Person } from "@/lib/cash-view";
import { Hint, Line, useCashText, useWho } from "./bits";
import { Movements } from "./movements";

function useClose(close: CashClose, people: Person[]) {
  const t = useTranslations("Cash.past");
  const text = useCashText(close.currency, close.timezone);
  const who = useWho(people);
  const off =
    close.float_carried === null
      ? 0
      : close.opening_float - close.float_carried;
  return {
    ...text,
    by: t("by", { time: text.time(close.at), who: who(close.closed_by) }),
    reopened:
      close.status === "reopened" && close.reopened_at
        ? t("reopenedBy", {
            time: text.time(close.reopened_at),
            who: who(close.reopened_by ?? ""),
            reason: close.reopen_reason ?? "",
          })
        : null,
    float:
      off === 0
        ? null
        : t(off < 0 ? "floatLess" : "floatMore", {
            amount: text.money(Math.abs(off)),
          }),
  };
}

export function CloseList({
  slug,
  placeId,
  closes,
  older,
  paged,
  people,
}: {
  slug: string;
  placeId: string;
  closes: CashClose[];
  older: string | null;
  /** Not the first page: a way back to the newest. */
  paged: boolean;
  people: Person[];
}) {
  const t = useTranslations("Cash.past");
  const base = `/${slug}/cash/closes`;
  if (closes.length === 0 && !paged)
    return <p className="rounded-lg border bg-card p-4">{t("none")}</p>;
  const link = "inline-flex min-h-11 items-center font-medium underline";
  return (
    <>
      <ul className="divide-y overflow-hidden rounded-lg border bg-card">
        {closes.map((close) => (
          <CloseRow
            key={close.id}
            close={close}
            href={`${base}/${close.id}`}
            people={people}
          />
        ))}
      </ul>
      <div className="mt-3 flex justify-between gap-3">
        {paged ? (
          <Link href={`${base}?place=${placeId}`} className={link}>
            {t("newest")}
          </Link>
        ) : (
          <span />
        )}
        {older && (
          <Link
            href={`${base}?place=${placeId}&before=${encodeURIComponent(older)}`}
            className={link}
          >
            {t("older")}
          </Link>
        )}
      </div>
    </>
  );
}

function CloseRow({
  close,
  href,
  people,
}: {
  close: CashClose;
  href: string;
  people: Person[];
}) {
  const t = useTranslations("Cash");
  const { money, fullDay, difference, by, reopened, float } = useClose(
    close,
    people,
  );
  return (
    <li>
      <Link
        href={href}
        className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
      >
        <div className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
          <p className="flex flex-wrap items-center gap-2 text-base font-medium">
            {fullDay(close.business_date)}
            {reopened ? (
              <Chip>{t("past.reopened")}</Chip>
            ) : (
              <Chip tone={close.difference === 0 ? "ok" : "highlight"}>
                {difference(close.difference)}
              </Chip>
            )}
          </p>
          <p className="text-muted-foreground">{by}</p>
          <p>
            {t("lines.expected")} {money(close.expected_cash)} ·{" "}
            {t("lines.counted")} {money(close.counted_cash)}
            {close.cash_removed > 0 && (
              <>
                {" · "}
                {t("lines.removed")} {money(close.cash_removed)}
              </>
            )}
          </p>
          {float && <p>{float}</p>}
          {reopened && <p>{reopened}</p>}
        </div>
        <ChevronRight
          aria-hidden
          className="size-5 shrink-0 text-muted-foreground"
        />
      </Link>
    </li>
  );
}

/** One close, as it was saved: nothing in it is worked out again. */
export function CloseDetail({
  slug,
  close,
  rows,
  details,
  people,
}: {
  slug: string;
  close: CashClose;
  rows: CashRow[];
  details: EntryDetails;
  people: Person[];
}) {
  const t = useTranslations("Cash");
  const { money, day, difference, by, reopened, float } = useClose(
    close,
    people,
  );
  const days = [...new Set(rows.map((r) => r.business_date))].sort();
  const only = days.length === 1 && days[0] === close.business_date;
  return (
    <div className="mx-auto max-w-xl space-y-5">
      {reopened && (
        <Hint>
          <p>{reopened}</p>
        </Hint>
      )}
      <section
        aria-labelledby="close-figures"
        className="rounded-lg border bg-card p-4"
      >
        <h2 id="close-figures" className="font-medium">
          {by}
        </h2>
        <div className="divide-y">
          <Line label={t("lines.float")} value={money(close.opening_float)} />
          {float && <p className="py-2 text-sm">{float}</p>}
          <Movements
            figures={close}
            groups={days.map((date) => {
              const inDay = rows.filter((r) => r.business_date === date);
              return {
                key: date,
                title: only
                  ? null
                  : inDay.some((r) => r.late)
                    ? t("groups.late", { day: day(date) })
                    : day(date),
                rows: inDay,
              };
            })}
            slug={slug}
            currency={close.currency}
            timezone={close.timezone}
            people={people}
            details={details}
          />
          <Line
            strong
            label={t("lines.expected")}
            value={money(close.expected_cash)}
          />
          <Line
            strong
            label={t("lines.counted")}
            value={money(close.counted_cash)}
          />
          <p
            data-testid="close-difference"
            className="py-2 text-lg font-semibold"
          >
            {difference(close.difference)}
          </p>
          <Line label={t("lines.removed")} value={money(close.cash_removed)} />
          {close.cash_removed_before > 0 && (
            <Line
              className="text-sm text-muted-foreground"
              label={t("lines.removed_before")}
              value={money(close.cash_removed_before)}
            />
          )}
          <Line
            label={t("lines.nextFloat")}
            value={money(close.counted_cash - close.cash_removed)}
          />
        </div>
      </section>
      {close.note && (
        <section className="rounded-lg border bg-card p-4">
          <h2 className="font-medium">{t("past.note")}</h2>
          <p className="mt-1 [overflow-wrap:anywhere] whitespace-pre-wrap">
            {close.note}
          </p>
        </section>
      )}
    </div>
  );
}
