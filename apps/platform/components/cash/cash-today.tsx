import Link from "next/link";
import { useTranslations } from "next-intl";
import { buttonVariants } from "@/components/ui/button";
import { canCash } from "@/lib/cash-permissions";
import {
  rowGroups,
  yesterdayNotClosed,
  type CashPreview,
  type CashRow,
  type PreviewRead,
} from "@/lib/cash-close";
import type { EntryDetails, Person, VoidedEntry } from "@/lib/cash-view";
import type { Role } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { CashNotices, ReasonButton, RecordButtons } from "./cash-actions";
import { CloseStatus } from "./cash-card-view";
import { Hint, Line, bigButton, useCashText, useWho } from "./bits";
import { MovementRow, Movements, useGroupTitle } from "./movements";

/** payments_method_check's methods, without cash. */
const methods = ["transfer", "card", "promptpay", "terminal", "deposit", "other"] as const;

type Props = {
  slug: string;
  role: Role;
  me: string;
  people: Person[];
  place: { id: string; name: string };
  read: PreviewRead;
  details: EntryDetails;
  voided: VoidedEntry[];
};

/** Today at one location: every figure is the one the database answered. */
export function CashToday({ read, ...props }: Props) {
  const t = useTranslations("Cash");
  if (read.kind === "ready")
    return <Drawer preview={read.preview} {...props} />;
  return (
    <section className="rounded-lg border bg-card p-4">
      <h2 className="font-medium">
        {t(read.kind === "unavailable" ? "unavailableTitle" : "title")}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {t(read.kind === "unavailable" ? "unavailable" : "failed")}
      </p>
    </section>
  );
}

function Drawer({
  preview,
  slug,
  role,
  me,
  people,
  place,
  details,
  voided,
}: Omit<Props, "read"> & { preview: CashPreview }) {
  const t = useTranslations("Cash");
  const { currency, timezone, figures, closed_today, last_close } = preview;
  const { money, time } = useCashText(currency, timezone);
  const who = useWho(people);
  const title = useGroupTitle(currency, timezone);
  const groups = rowGroups(preview);
  const earlier = groups.filter((g) => g.date !== preview.today);
  const float = preview.float_carried ?? preview.reopened_float;
  const shared = { slug, currency, timezone, people, details };
  const mayVoid = canCash(role, "void");
  const voidButton = (row: CashRow) =>
    row.source === "payment" || !mayVoid ? null : (
      <ReasonButton
        slug={slug}
        what={{ kind: row.source, id: row.id }}
        title={t("form.voidTitle", { amount: money(Math.abs(row.amount)) })}
        label={t("actions.void")}
        small
      />
    );
  return (
    <CashNotices timezone={timezone} currency={currency}>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <section
          aria-labelledby="cash-now"
          className="rounded-lg border bg-card p-4"
        >
          <p className="text-sm">
            <CloseStatus preview={preview} people={people} />
          </p>
          {!closed_today && yesterdayNotClosed(preview) && (
            <div className="mt-2">
              <Hint>
                <p>{t("status.yesterday")}</p>
              </Hint>
            </div>
          )}
          <h2 id="cash-now" className="mt-3 text-sm text-muted-foreground">
            {t("drawerNow")}
          </h2>
          {preview.drawer_now === null ? (
            <p className="mt-1">{t("noFloat")}</p>
          ) : (
            <p
              data-testid="drawer-now"
              className="text-3xl font-semibold tabular-nums"
            >
              {money(preview.drawer_now)}{" "}
            </p>
          )}
        </section>

        <div className="lg:row-span-3">
          <RecordButtons
            slug={slug}
            locationId={place.id}
            preview={preview}
            role={role}
            me={me}
            people={people}
          >
            {!closed_today && canCash(role, "close") && (
              <Link
                href={`/${slug}/cash/close?place=${place.id}`}
                className={cn(buttonVariants(), bigButton)}
              >
                {t("actions.close")}
              </Link>
            )}
          </RecordButtons>
          {closed_today &&
            last_close &&
            (canCash(role, "reopen") ? (
              <ReasonButton
                slug={slug}
                what={{ kind: "reopen", id: last_close.id }}
                title={t("actions.reopen")}
                label={t("actions.reopen")}
              />
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">
                {t("reopenAsk")}
              </p>
            ))}
          <Link
            href={`/${slug}/cash/closes?place=${place.id}`}
            className="mt-2 inline-flex min-h-11 items-center text-sm font-medium underline"
          >
            {t("actions.past")}
          </Link>
        </div>

        <section
          aria-labelledby="cash-lines"
          className="rounded-lg border bg-card p-4"
        >
          <h2 id="cash-lines" className="font-semibold">
            {t(closed_today ? "afterClose" : "sinceClose")}
          </h2>
          {closed_today && (
            <p className="text-sm text-muted-foreground">
              {t("afterCloseHelp")}
            </p>
          )}
          {earlier.length > 0 && (
            <div className="mt-2">
              <Hint>
                <p>{t("alsoCounts")}</p>
                <ul className="list-disc pl-5">
                  {earlier.map((g) => (
                    <li key={g.date}>{title(g)}</li>
                  ))}
                </ul>
              </Hint>
            </div>
          )}
          <div className="divide-y">
            {float !== null && (
              <Line label={t("lines.float")} value={money(float)} />
            )}
            <Movements
              figures={figures}
              groups={groups.map((g) => ({
                key: g.date,
                title: earlier.length > 0 ? title(g) : null,
                rows: g.rows,
              }))}
              action={voidButton}
              {...shared}
            />
            {figures.removed_before > 0 && (
              <Line
                label={t("lines.removed_before")}
                value={money(-figures.removed_before)}
              />
            )}
          </div>
        </section>

        {preview.dated_ahead.length > 0 && (
          <Rows title={t("ahead")} id="cash-ahead">
            {preview.dated_ahead.map((row) => (
              <MovementRow key={row.id} row={row} {...shared} />
            ))}
          </Rows>
        )}

        {voided.length > 0 && (
          <Rows title={t("voided.title")} id="cash-voided">
            {voided.map((entry) => (
              <li key={entry.id} className="py-2 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {time(entry.at)}{" "}
                    {entry.source === "collection"
                      ? t("row.takenBy", { who: who(entry.collected_by ?? "") })
                      : entry.description}
                  </span>
                  <s className="shrink-0 tabular-nums">{money(entry.amount)}</s>
                </div>
                <p className="[overflow-wrap:anywhere] text-muted-foreground">
                  {t("voided.by", {
                    time: time(entry.voided_at),
                    who: who(entry.voided_by),
                    reason: entry.void_reason,
                  })}
                </p>
              </li>
            ))}
          </Rows>
        )}

        {preview.other_takings.length > 0 && (
          <Rows title={t("otherTakings")} id="cash-other">
            {preview.other_takings.map(({ method, received, refunded, undone }) => (
              <li
                key={method}
                className="flex justify-between gap-3 py-2 text-sm"
              >
                <span>
                  {t(`method.${methods.find((m) => m === method) ?? "other"}`)}
                </span>
                <span className="text-right tabular-nums">
                  {t("received")} {money(received)}
                  {refunded > 0 && (
                    <>
                      {" · "}
                      {t("refunded")} {money(refunded)}
                    </>
                  )}
                  {undone > 0 && (
                    <>
                      {" · "}
                      {t("undone")} {money(undone)}
                    </>
                  )}
                </span>
              </li>
            ))}
          </Rows>
        )}
      </div>
    </CashNotices>
  );
}

function Rows({
  title,
  id,
  children,
}: {
  title: string;
  id: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="rounded-lg border bg-card p-4">
      <h2 id={id} className="font-medium">
        {title}
      </h2>
      <ul className="mt-1 divide-y">{children}</ul>
    </section>
  );
}
