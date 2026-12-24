import "server-only";
import { csvAmount, csvText } from "./sales-csv";
import { papersPage, type ListedPaper, type PapersFilters, type PapersProblem } from "./papers-data";
import { isMoneyOut, isSlip, type PaperKindCode } from "./papers-kinds";

/**
 * The Papers page's CSV, for the bookkeeper: every paper of the chosen
 * dates and kind, whole or refused. Sales and deposits stand in columns of
 * their own and money given back has a minus, as in the Sales page's file.
 */
export type PapersFile = { kind: "ready"; data: ListedPaper[] } | { kind: PapersProblem };

/** papers_list() takes no more at a time. */
const PAGE = 200;

export async function exportPapers(
  db: Parameters<typeof papersPage>[0],
  tenantId: string,
  filters: PapersFilters,
  size = PAGE,
): Promise<PapersFile> {
  const all: ListedPaper[] = [];
  let before: PapersFilters["before"] = null;
  do {
    const page = await papersPage(db, tenantId, { ...filters, before }, size);
    if (page.kind !== "ready") return page;
    all.push(...page.data.papers);
    before = page.data.next;
  } while (before);
  // Oldest first, as a book is kept.
  return { kind: "ready", data: all.reverse() };
}

export type PapersCsvWords = {
  /** The 12 headings, in the order below. */
  columns: string[];
  kind: (kind: PaperKindCode) => string;
  walkIn: string;
  issued: string;
  canceled: string;
};

/** UTF-8 with its mark, so Excel shows Thai. */
export function papersCsv(papers: readonly ListedPaper[], words: PapersCsvWords): string {
  const lines = papers.map((p) => {
    const sign = isMoneyOut(p.kind) ? -1 : 1;
    // A canceled paper counts for nothing: the one in its place has the money.
    const amount = (minor: number) => (p.canceled ? "" : csvAmount(sign * minor, p.currency));
    const sale = !isSlip(p.kind);
    return [
      p.date,
      csvText(p.code),
      csvText(words.kind(p.kind)),
      csvText(p.buyer ?? words.walkIn),
      String(p.orderNumber),
      sale ? amount(p.total) : "",
      sale ? amount(p.total - p.vat) : "",
      sale ? amount(p.vat) : "",
      sale ? "" : amount(p.total),
      p.currency,
      csvText(p.corrects ?? ""),
      csvText(p.canceled ? words.canceled : words.issued),
    ].join(",");
  });
  return `\uFEFF${[words.columns.map(csvText).join(","), ...lines].join("\r\n")}\r\n`;
}
