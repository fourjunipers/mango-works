import { describe, expect, it } from "vitest";
import { papersCsv } from "./papers-csv";
import type { ListedPaper } from "./papers-data";
import { papersQuery, parsePapersQuery } from "./papers-query";

const paper = (more: Partial<ListedPaper>): ListedPaper => ({
  id: "d", kind: "TI", code: "TI-2026-00001", date: "2026-12-24", total: 107_000, vat: 7_000,
  currency: "THB", canceled: false, orderId: "o", orderNumber: 12, buyer: "Anna", corrects: null, ...more,
});
const words = {
  columns: Array.from({ length: 12 }, (_, i) => `c${i + 1}`),
  kind: (k: string) => k, walkIn: "Walk-in customer", issued: "Issued", canceled: "Canceled",
};
const rows = (papers: ListedPaper[]) => papersCsv(papers, words).split("\r\n").slice(1, -1);

describe("the bookkeeper's CSV", () => {
  it("money in, money given back with a minus, deposits in their own column, a canceled paper with no amount", () => {
    expect(rows([
      paper({}),
      paper({ kind: "CN", code: "CN-2026-00001", total: 10_700, vat: 700, corrects: "TI-2026-00001" }),
      paper({ kind: "DP", code: "DP-2026-00001", total: 300_000, vat: 0, buyer: null }),
      paper({ kind: "DR", code: "DR-2026-00001", total: 300_000, vat: 0 }),
      paper({ canceled: true }),
      paper({ currency: "JPY", total: 1_100, vat: 100 }),
    ])).toEqual([
      "2026-12-24,TI-2026-00001,TI,Anna,12,1070.00,1000.00,70.00,,THB,,Issued",
      "2026-12-24,CN-2026-00001,CN,Anna,12,-107.00,-100.00,-7.00,,THB,TI-2026-00001,Issued",
      "2026-12-24,DP-2026-00001,DP,Walk-in customer,12,,,,3000.00,THB,,Issued",
      "2026-12-24,DR-2026-00001,DR,Anna,12,,,,-3000.00,THB,,Issued",
      "2026-12-24,TI-2026-00001,TI,Anna,12,,,,,THB,,Canceled",
      "2026-12-24,TI-2026-00001,TI,Anna,12,1100,1000,100,,JPY,,Issued",
    ]);
  });

  it("a name that a spreadsheet would run as a formula is text; the file starts with its mark", () => {
    const file = papersCsv([paper({ buyer: '=HYPERLINK("x")' })], words);
    expect(file.startsWith("\uFEFFc1,")).toBe(true);
    expect(file).toContain(`"'=HYPERLINK(""x"")"`);
  });
});

describe("the Papers page's address", () => {
  it("comes back as it went, and what can't be read is left out", () => {
    const id = "0d2f7c1e-0000-4000-8000-000000000001";
    const filters = { kind: "CN" as const, from: "2026-12-01", to: "2026-12-31", before: { at: "2026-12-24T10:00:00.123456+00:00", id } };
    expect(parsePapersQuery(Object.fromEntries(new URLSearchParams(papersQuery(filters))))).toEqual(filters);
    expect(parsePapersQuery({ kind: "XX", from: "2026-02-30", to: ["a", "b"], before: "now~x" })).toEqual({});
    expect(papersQuery({})).toBe("");
  });
});
