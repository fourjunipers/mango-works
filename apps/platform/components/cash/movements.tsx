import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  lineKeys,
  lineOf,
  outgoing,
  shownLines,
  undoneLines,
  undoneOf,
  type CashRow,
  type Figures,
  type LineKey,
  type MovementKey,
  type RowGroup,
  type Undone,
} from "@/lib/cash-close";
import type { EntryDetails, Person } from "@/lib/cash-view";
import { Line, useCashText, useWho } from "./bits";

const categories = [
  "fuel",
  "parts",
  "supplies",
  "repair",
  "delivery",
  "other",
] as const;

type Shared = {
  slug: string;
  currency: string;
  timezone: string;
  people: Person[];
  details: EntryDetails;
  /** The void button of an entry, for who may void. */
  action?: (row: CashRow) => ReactNode;
};

/** One movement: its time, what it was, who, and the amount. */
export function MovementRow({
  row,
  slug,
  currency,
  timezone,
  people,
  details,
  action,
}: Shared & { row: CashRow }) {
  const t = useTranslations("Cash");
  const { money, time } = useCashText(currency, timezone);
  const who = useWho(people);
  const more = details[row.id];
  const category = categories.find((c) => c === more?.category);
  // The person whose cash it was first; the recorder when someone else.
  const first = row.collected_by ?? more?.paid_by ?? null;
  return (
    <li className="flex items-start justify-between gap-3 py-2 text-sm">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p>
          <span className="tabular-nums">{time(row.at)}</span>{" "}
          {row.order_id && row.order_number !== null && (
            <Link
              href={`/${slug}/orders/${row.order_id}`}
              className="inline-flex min-h-6 items-center font-medium underline"
            >
              {t("row.order", { number: row.order_number })}
            </Link>
          )}
          {row.source === "collection" && (
            <span className="font-medium">
              {t("row.takenBy", { who: who(row.collected_by ?? "") })}
            </span>
          )}
          {row.source === "expense" && (
            <span className="font-medium">
              {[category && t(`category.${category}`), more?.description]
                .filter(Boolean)
                .join(": ")}
            </span>
          )}
        </p>
        <p className="text-muted-foreground">
          {[
            row.source === "expense" &&
              more?.paid_by &&
              t("row.paidBy", { who: who(more.paid_by) }),
            row.who &&
              row.who !== first &&
              t("row.recordedBy", { who: who(row.who) }),
            more?.note,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {action?.(row)}
      </div>
      <span className="shrink-0 tabular-nums">{money(row.amount)}</span>
    </li>
  );
}

export function useGroupTitle(currency: string, timezone: string) {
  const t = useTranslations("Cash.groups");
  const { day } = useCashText(currency, timezone);
  return (group: Pick<RowGroup, "kind" | "date">) =>
    t(group.kind, { day: day(group.date) });
}

/**
 * The figures as the database gave them, each opening to its entries by day.
 * Deposits stand under their own heading: they are never takings. What was
 * typed wrong and undone has its own line, taken out of the refunds and the
 * deposits given back.
 */
export function Movements({
  figures,
  groups,
  title,
  undone,
  ...shared
}: Shared & {
  figures: Pick<Figures, MovementKey>;
  groups: { key: string; title: string | null; rows: CashRow[] }[];
  title?: string;
  /** How much of the figures was undone, where their rows are not given. */
  undone?: Undone;
}) {
  const t = useTranslations("Cash");
  const lines = shownLines(
    figures,
    undone ?? undoneOf(groups.flatMap((g) => g.rows)),
  );
  const { money } = useCashText(shared.currency, shared.timezone);
  const line = (key: LineKey) => {
    const parts = groups
      .map((g) => ({ ...g, rows: g.rows.filter((r) => lineOf(r) === key) }))
      .filter((g) => g.rows.length > 0);
    const count = parts.reduce((n, g) => n + g.rows.length, 0);
    const value = money(
      outgoing.includes(key) && lines[key] !== 0 ? -lines[key] : lines[key],
    );
    if (count === 0)
      return <Line key={key} label={t(`lines.${key}`)} value={value} />;
    return (
      <details key={key} className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-md py-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            {t(`lines.${key}`)}{" "}
            <span className="inline-flex items-center gap-0.5 text-sm text-muted-foreground">
              {t("showRows", { count })}
              <ChevronDown
                aria-hidden
                className="size-4 group-open:rotate-180"
              />
            </span>
          </span>
          <span className="shrink-0 tabular-nums">{value}</span>
        </summary>
        <div className="mb-2 rounded-md bg-muted/50 px-3">
          {parts.map((g) => (
            <div key={g.key}>
              {g.title && <p className="pt-2 text-sm font-medium">{g.title}</p>}
              <ul className="divide-y">
                {g.rows.map((row) => (
                  <MovementRow key={row.id} row={row} {...shared} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      </details>
    );
  };
  const shown = lineKeys.filter((k) => !undoneLines.includes(k) || lines[k]);
  const deposits = shown.filter((k) => k.startsWith("deposit"));
  return (
    <div className="divide-y">
      {title && <h3 className="py-2 font-medium">{title}</h3>}
      {shown.filter((k) => !deposits.includes(k)).map(line)}
      <div>
        <h3 className="pt-3 text-sm font-medium text-muted-foreground">
          {t("lines.deposits")}
        </h3>
        {deposits.map(line)}
      </div>
    </div>
  );
}
