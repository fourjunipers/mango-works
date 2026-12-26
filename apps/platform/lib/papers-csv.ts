import "server-only";
import { keysetPages } from "@mango/db/paged";
import { csvAmount, csvText } from "./sales-csv";
import { papersPage, type ListedPaper, type PapersFilters, type PapersProblem } from "./papers-data";
import { isMoneyOut, isSlip, type PaperKindCode } from "./papers-kinds";

/**
 * The Papers page's CSV, for the bookkeeper: every paper of the chosen
 * dates and kind, whole or refused. Sales and deposits stand in columns of
 * their own and money given back has a minus, as in the Sales page's file: a
 * deposit's part that was kept is a sale and leaves the deposits.
 */
export type FiledPaper = ListedPaper & {
  /** Paid from a deposit that was taken: that much of it was kept. */
  fromDeposit: boolean;
};
export type PapersFile = { kind: "ready"; data: FiledPaper[] } | { kind: PapersProblem };

/** papers_list() takes no more at a time. */
const PAGE = 200;

/**
 * The payments that were kept from a deposit taken before, as the ledger
 * says: such a payment names its capture, and the capture the row it drew
 * on. One kept from a card hold is none: a hold was never taken in.
 */
async function keptFromDeposits(
  db: Parameters<typeof papersPage>[0],
  tenantId: string,
): Promise<Set<string> | null> {
  const rows = (kind: "payment" | "deposit_capture" | "deposit_hold") =>
    keysetPages((after, size) => {
      const page = db
        .from("payments")
        .select("id, capture_id, deposit_source_id", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("kind", kind);
      const those = (kind === "payment" ? page.not("capture_id", "is", null) : page)
        .order("id")
        .limit(size);
      return after === null ? those : those.gt("id", after);
    });
  try {
    // In this order: what a row names was written before it.
    const kept = await rows("payment");
    if (kept.length === 0) return new Set();
    const drew = new Map((await rows("deposit_capture")).map((c) => [c.id, c.deposit_source_id]));
    const holds = new Set((await rows("deposit_hold")).map((h) => h.id));
    const from = new Set<string>();
    for (const { id, capture_id } of kept) {
      const source = drew.get(capture_id ?? "");
      if (!source) throw new Error("capture");
      if (!holds.has(source)) from.add(id);
    }
    return from;
  } catch {
    console.error("papers failed", "kept deposits");
    return null;
  }
}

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
  const kept = await keptFromDeposits(db, tenantId);
  if (!kept) return { kind: "failed" };
  // Oldest first, as a book is kept.
  return {
    kind: "ready",
    data: all
      .reverse()
      .map((p) => ({ ...p, fromDeposit: kept.has(p.paymentId ?? "") })),
  };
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
export function papersCsv(papers: readonly FiledPaper[], words: PapersCsvWords): string {
  const lines = papers.map((p) => {
    const sign = isMoneyOut(p.kind) ? -1 : 1;
    // A canceled paper counts for nothing: the one in its place has the money.
    // An invoice asks for money and is no sale: it stands there with no
    // amount, or what is paid on it would be counted twice.
    const amount = (minor: number) =>
      p.canceled || p.kind === "INV" ? "" : csvAmount(sign * minor, p.currency);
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
      sale ? (p.fromDeposit ? amount(-p.total) : "") : amount(p.total),
      p.currency,
      csvText(p.corrects ?? ""),
      csvText(p.canceled ? words.canceled : words.issued),
    ].join(",");
  });
  return `\uFEFF${[words.columns.map(csvText).join(","), ...lines].join("\r\n")}\r\n`;
}
