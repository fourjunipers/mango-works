import { paperKinds, type PaperKindCode } from "./papers-kinds";
import type { PapersCursor, PapersFilters } from "./papers-data";

/**
 * What the Papers page is asked for, in its address: ?kind=TI&from=…&to=…
 * and, for older ones, &before=<time>~<id>. What can't be read is left out,
 * and the page then shows that box empty.
 */
type Params = Record<string, string | string[] | undefined>;

const isDay = (text: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
};

export function parsePapersQuery(params: Params): PapersFilters {
  const one = (key: string) => {
    const value = params[key];
    return typeof value === "string" ? value : "";
  };
  const kind = paperKinds.find((k) => k === one("kind"));
  const [at = "", id = ""] = one("before").split("~");
  const before: PapersCursor | null =
    !Number.isNaN(Date.parse(at)) && /^[0-9a-f-]{36}$/i.test(id) ? { at, id } : null;
  return {
    ...(kind ? { kind: kind satisfies PaperKindCode } : {}),
    ...(isDay(one("from")) ? { from: one("from") } : {}),
    ...(isDay(one("to")) ? { to: one("to") } : {}),
    ...(before ? { before } : {}),
  };
}

/** The address' query for these filters: "" or "?kind=TI&…". */
export function papersQuery({ kind, from, to, before }: PapersFilters): string {
  const query = new URLSearchParams();
  if (kind) query.set("kind", kind);
  if (from) query.set("from", from);
  if (to) query.set("to", to);
  if (before) query.set("before", `${before.at}~${before.id}`);
  const text = query.toString();
  return text && `?${text}`;
}
