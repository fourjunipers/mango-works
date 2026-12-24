/**
 * The help articles of the reports (sales plan, merge 2), in English and
 * Thai: what help-articles.test.ts does not ask of every article. The
 * README's index, and the row in "What each role can do", are here and there.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";

const help = new URL("../../../docs/help/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, help), "utf8");
export const REPORT_ARTICLES = [
  "reports/read-the-sales-page.md",
  "reports/compare-with-the-cash-close.md",
  "reports/download-sales-as-csv.md",
  "reports/money-owed.md",
  "reports/cash-paid-out.md",
];

const strings = (tree: unknown): string[] =>
  typeof tree === "string"
    ? [tree]
    : tree && typeof tree === "object"
      ? Object.values(tree).flatMap(strings)
      : [];
const plain = (s: string) => s.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
const messages = { en: strings(en).map(plain), th: strings(th).map(plain) };
const field = (text: string, name: string) =>
  new RegExp(`^${name}: (.+)$`, "m").exec(text.split("\n---\n")[0])?.[1] ?? "";
const words = (list: string) => list.replace(/^\[|\]$/g, "").split(",").map((w) => w.trim());

describe("the reports' help", () => {
  it("is these files, in both languages", () => {
    for (const lang of ["en", "th"])
      expect(readdirSync(new URL(`${lang}/reports/`, help)).sort()).toEqual(
        REPORT_ARTICLES.map((a) => a.replace("reports/", "")).sort(),
      );
  });
  it.each(REPORT_ARTICLES)("%s has its front matter, the same in both", (path) => {
    const [a, b] = [read(`en/${path}`), read(`th/${path}`)];
    for (const text of [a, b]) {
      for (const name of ["title", "summary", "keywords", "screens", "updated"])
        expect(field(text, name), name).not.toBe("");
      expect(text).toContain(`\n# ${field(text, "title")}\n`);
      expect(field(text, "roles")).toBe("[owner, manager]");
      expect(field(text, "keywords")).toMatch(/[฀-๿]/);
      expect(text).not.toContain("—");
    }
    expect(field(b, "screens")).toBe(field(a, "screens"));
    for (const word of words(field(a, "keywords")))
      expect(words(field(b, "keywords"))).toContain(word);
  });
  it.each(REPORT_ARTICLES)("%s uses the screen's own words", (path) => {
    for (const lang of ["en", "th"] as const) {
      const body = read(`${lang}/${path}`).split("\n---\n").slice(1).join("");
      const bold = [...body.matchAll(/\*\*"?([^"*]+)"?\*\*/g)].map((m) => plain(m[1]));
      expect(bold.length).toBeGreaterThan(3);
      for (const quote of bold)
        expect(messages[lang].some((m) => m.includes(quote)), `${lang}: ${quote}`).toBe(true);
    }
  });
  it("names the three things people will ask: the satang, 31 March, why the drawer can differ", () => {
    for (const lang of ["en", "th"]) {
      const sales = read(`${lang}/reports/read-the-sales-page.md`);
      expect(sales).toContain("69.99");
      expect(sales).toMatch(lang === "en" ? /31 March is not in it/ : /ไม่รวมวันที่ 31 มีนาคม/);
      const drawer = read(`${lang}/reports/compare-with-the-cash-close.md`);
      expect(drawer).toContain("1,970.00");
      expect(drawer).toContain("2,170.00");
      // The sentences that name a day.
      expect(drawer).toContain(lang === "en" ? "A close on or after {day}" : "การปิดยอดในวันที่ {day}");
      expect(drawer).toContain(lang === "en" ? "made by {day}" : "ปิดยอดครั้งแรกภายในวันที่ {day}");
    }
  });
  it("says how an extra charge is named, in the list and in the file", () => {
    for (const [lang, m] of [["en", en], ["th", th]] as const) {
      const name = `**${m.OrderPage.chargeName.staff_charge}**`;
      expect(read(`${lang}/reports/read-the-sales-page.md`)).toContain(name);
      expect(read(`${lang}/reports/download-sales-as-csv.md`)).toContain(name);
    }
  });
  it("What each role can do has the reports, for owners and managers only", () => {
    for (const [lang, row] of [
      ["en", "| **Reports** (see [Read the Sales page](../reports/read-the-sales-page.md)), and **Sales** on the Dashboard | Yes | Yes | No | No | No |"],
      ["th", "| **รายงาน** (ดู [อ่านหน้ายอดขาย](../reports/read-the-sales-page.md)) และ **ยอดขาย** ในภาพรวม | ได้ | ได้ | ไม่ได้ | ไม่ได้ | ไม่ได้ |"],
    ])
      expect(read(`${lang}/team/what-each-role-can-do.md`)).toContain(row);
  });
  it("the Dashboard's article names the two figures and what they lead to", () => {
    const text = read("en/dashboard/read-the-dashboard.md");
    expect(text).toContain("**Sales** card");
    expect(text).toContain("../reports/read-the-sales-page.md");
    expect(text).toContain(en.Reports.card.failed);
  });
});
