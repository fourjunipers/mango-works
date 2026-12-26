/**
 * The bill (part 2.4), as it comes out: what the order costs, what is paid,
 * what is open and until when, and the deposit apart. It is no tax paper and
 * must never look like one, in English or in Thai.
 */
import { describe, expect, it } from "vitest";
import { letters, pageText, paperText, readPdf } from "@/tests/papers/read-pdf";
import { parsePaper, PaperContentError } from "./check";
import type { Paper } from "./content";
import { drawPaper } from "./draw";
import { sample } from "./samples";

const change = (name: string, edit: (paper: Paper) => void) => {
  const paper = structuredClone(sample(name).paper);
  edit(paper);
  return paper;
};
const read = async (paper: Paper) =>
  readPdf(
    await drawPaper(paper, { test: false, copy: false, compress: false }),
  );
const text = async (paper: Paper) => letters(paperText(await read(paper)));
const problems = (value: unknown): string[] => {
  try {
    parsePaper(value);
    return [];
  } catch (error) {
    if (!(error instanceof PaperContentError)) throw error;
    return error.problems;
  }
};

const BILLS = ["13-invoice", "14-order-summary-yen"];
const both = BILLS.flatMap((name) =>
  (["th", "en"] as const).map((l) => [name, l] as const),
);
const bill = (name: string, language: "th" | "en") =>
  change(name, (p) => {
    p.content.language = language;
    p.content.bill!.deposit = { held: 100000, due: 200000 };
  });

describe("a bill never looks like a tax paper", () => {
  it.each(both)(
    "%s, %s: no word of one stands on it",
    async (name, language) => {
      const all = await text(bill(name, language));
      for (const word of [
        "receipt",
        "tax invoice",
        "ใบเสร็จ",
        "ใบกำกับ",
        "หลักฐานการรับเงิน",
        "ต้นฉบับ",
        "original",
      ])
        expect(all.toLowerCase(), word).not.toContain(
          letters(word).toLowerCase(),
        );
    },
  );
  it.each(both)(
    "%s, %s: no VAT is worked out on it",
    async (name, language) => {
      const all = await text(bill(name, language));
      for (const word of [
        "Before VAT",
        "VAT 7%",
        "VAT 10%",
        "ภาษีมูลค่าเพิ่ม",
        "มูลค่าก่อนภาษี",
      ])
        expect(all, word).not.toContain(letters(word));
    },
  );
  it("the amounts are said to have their VAT inside, where there is one", async () => {
    expect(await text(bill("13-invoice", "en"))).toContain(
      letters("Amount incl. VAT"),
    );
    const none = change("13-invoice", (p) => {
      p.content.rate_groups = [
        { rate_bp: null, gross: 150000, net: 150000, vat: 0 },
      ];
      for (const line of p.content.lines) line.rates = [null];
    });
    expect(await text(none)).not.toContain("VAT");
  });
  it.each([
    ["en", "A bill. It confirms no payment."],
    ["th", "ใบแจ้งยอดที่ยังค้างชำระ ไม่ใช่การยืนยันว่าได้รับเงินแล้ว"],
  ] as const)("the invoice says what it is (%s)", async (language, words) => {
    expect(await text(bill("13-invoice", language))).toContain(letters(words));
  });
  it("the order summary asks for nothing and doesn't say it is a bill", async () => {
    const all = await text(bill("14-order-summary-yen", "en"));
    expect(all).toContain(
      letters("An overview of the order. It confirms no payment."),
    );
    expect(all).not.toContain(letters("A bill for"));
  });
});

describe("the deposit stands apart", () => {
  const at = async (deposit: { held: number; due: number } | null) => {
    const [page] = await read(
      change("13-invoice", (p) => {
        p.content.language = "en";
        p.content.bill!.deposit = deposit;
      }),
    );
    return pageText(page!);
  };
  it("under the amount due, not a sale, and in no sum", async () => {
    const page = letters(await at({ held: 100000, due: 200000 }));
    const heading = page.indexOf(
      letters("Deposit: not a sale, not in the amount above"),
    );
    expect(heading).toBeGreaterThan(page.indexOf(letters("Amount due")));
    expect(page.indexOf(letters("2,000.00 THB"))).toBeGreaterThan(heading);
    expect(page.indexOf(letters("1,000.00 THB"), heading)).toBeGreaterThan(
      heading,
    );
  });
  it("only what there is: nothing held, or nothing to pay, has no line", async () => {
    const due = letters(await at({ held: 0, due: 200000 }));
    expect(due).toContain(letters("Deposit still to pay"));
    expect(due).not.toContain(letters("Deposit still held"));
    const held = letters(await at({ held: 100000, due: 0 }));
    expect(held).toContain(letters("Deposit still held"));
    expect(held).not.toContain(letters("Deposit still to pay"));
    expect(letters(await at(null))).not.toContain("Deposit");
  });
  it("an empty one is no deposit, and is refused", () => {
    expect(
      problems(
        change(
          "13-invoice",
          (p) => (p.content.bill!.deposit = { held: 0, due: 0 }),
        ),
      ),
    ).toEqual(["content.bill.deposit: nothing in it"]);
  });
  it("is never on another page than the amount due", async () => {
    for (let lines = 1; lines <= 50; lines++) {
      const pages = await read(
        change("13-invoice", (p) => {
          p.content.language = "en";
          p.content.buyer.address = Array(lines).fill("a").join("\n");
          p.content.bill!.deposit = { held: 100000, due: 200000 };
        }),
      );
      const on = (part: string) =>
        pages.findIndex((p) => letters(pageText(p)).includes(letters(part)));
      expect(on("Deposit still to pay"), `${lines} lines`).toBe(
        on("Amount due"),
      );
    }
  }, 60_000);
});

it("money given back stands among the papers with a minus", async () => {
  const paper = change("13-invoice", (p) => {
    p.content.bill!.papers.push({
      number: "CN-2026-00003",
      date: "2026-12-25",
      total: -20000,
    });
  });
  expect(await text(paper)).toContain(letters("−200.00"));
});
