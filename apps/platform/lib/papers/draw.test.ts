/**
 * The papers as they come out: each is drawn uncompressed and read back.
 * What a person must look at (do the marks sit right?) is in the pictures;
 * here is what a test can hold: every letter is there, in one piece, on the
 * paper, and the figures are the plan's.
 */
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { letters, pageText, paperText, readPdf } from "@/tests/papers/read-pdf";
import { PaperContentError } from "./check";
import type { Paper } from "./content";
import { drawPaper, UnprintableTextError } from "./draw";
import { longName, sample, samples } from "./samples";
import { templates, type TemplateSet } from "./templates/index";

type Options = Parameters<typeof drawPaper>[1];
const read = async (paper: Paper, options: Partial<Options> = {}) =>
  readPdf(
    await drawPaper(paper, {
      test: true,
      copy: false,
      compress: false,
      ...options,
    }),
  );
const readSample = (name: string, options: Partial<Options> = {}) => {
  const s = sample(name);
  return read(s.paper, {
    copy: s.copy,
    passportNumber: s.passportNumber,
    ...options,
  });
};
const change = (name: string, edit: (paper: Paper) => void) => {
  const paper = structuredClone(sample(name).paper);
  edit(paper);
  return paper;
};
const has = (text: string, part: string) =>
  expect(letters(text)).toContain(letters(part));
const hasNot = (text: string, part: string) =>
  expect(letters(text)).not.toContain(letters(part));

describe("every sample", () => {
  it("there are fourteen, with names of their own, one of each kind at least", () => {
    expect(samples).toHaveLength(14);
    expect(new Set(samples.map((s) => s.name)).size).toBe(14);
    expect(new Set(samples.map((s) => s.paper.kind)).size).toBe(9);
  });

  it.each(samples.map((s) => s.name))(
    "%s: whole letters, on the paper, both numbers",
    async (name) => {
      const s = sample(name);
      const pages = await readSample(name);
      for (const [index, page] of pages.entries()) {
        expect(page).toMatchObject({ width: 595.28, height: 841.89 });
        expect(pageText(page)).not.toContain("\uFFFD");
        for (const run of page.runs) {
          expect(run.font).toMatch(/^Sarabun-(Regular|Bold)$/);
          if (run.turned) continue;
          expect(run.x, run.text).toBeGreaterThanOrEqual(36);
          expect(run.x + run.width, run.text).toBeLessThanOrEqual(
            595.28 - 36 + 0.5,
          );
          expect(run.y, run.text).toBeGreaterThan(20);
          expect(run.y, run.text).toBeLessThan(841.89 - 18);
        }
        // Each page says which paper it is, and which page of how many.
        if (s.paper.number) has(pageText(page), s.paper.number);
        has(pageText(page), `${index + 1} / ${pages.length}`);
        has(pageText(page), s.paper.content.seller.legal_name);
      }
    },
  );

  it.each(samples.map((s) => s.name))(
    "%s: drawn twice, the same bytes",
    async (name) => {
      const s = sample(name);
      const options = {
        test: true,
        copy: s.copy,
        passportNumber: s.passportNumber,
      };
      expect(
        Buffer.from(await drawPaper(s.paper, options)).equals(
          await drawPaper(s.paper, options),
        ),
      ).toBe(true);
    },
  );

  it.each(samples.map((s) => s.name))("%s: under 200 KB", async (name) => {
    const s = sample(name);
    const pdf = await drawPaper(s.paper, {
      test: true,
      copy: s.copy,
      passportNumber: s.passportNumber,
    });
    expect(pdf.byteLength).toBeLessThan(200_000);
  });
});

describe("Thai letters", () => {
  it.each(["น้ำ", "ที่", "ผู้เช่า", "กำก", "ปี่", "บริษัท จำกัด"])(
    "%s comes back whole",
    async (word) => {
      const paper = change(
        "01-tax-invoice-company",
        (p) => (p.content.buyer.name = word),
      );
      has(paperText(await read(paper)), word);
    },
  );
  it("a tone mark over a tall letter is moved to the side, not left where it was", async () => {
    const paper = change(
      "01-tax-invoice-company",
      (p) => (p.content.buyer.name = "ปี่"),
    );
    const [page] = await read(paper);
    // The mark is a piece of its own, set at its own place.
    expect(page!.runs.some((r) => r.text === "\u0E48" || r.text === "ี่")).toBe(
      true,
    );
  });
  it("a name of 200 letters loses none, over several lines", async () => {
    expect(longName).toHaveLength(200);
    has(paperText(await readSample("05-receipt-long-name")), longName);
  });
  it("a long address loses none", async () => {
    const s = sample("05-receipt-long-name").paper;
    has(
      paperText(await readSample("05-receipt-long-name")),
      s.content.buyer.address!,
    );
  });
  it("letters the font hasn't are refused, never printed as empty boxes", async () => {
    for (const name of ["Иван", "山田", "محمد", "Νίκος", "Ann 🙂"]) {
      const paper = change(
        "01-tax-invoice-company",
        (p) => (p.content.buyer.name = name),
      );
      await expect(
        drawPaper(paper, { test: true, copy: false }),
      ).rejects.toThrow(UnprintableTextError);
    }
  });
  it("the refusal says where and which, and not the whole name", async () => {
    const paper = change(
      "01-tax-invoice-company",
      (p) => (p.content.buyer.name = "Anna Ж"),
    );
    const error = await drawPaper(paper, { test: true, copy: false }).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ field: "buyer.name", characters: ["Ж"] });
    expect(String(error)).not.toContain("Anna");
  });
  it("Vietnamese and accented names can be printed", async () => {
    const paper = change(
      "01-tax-invoice-company",
      (p) => (p.content.buyer.name = "Nguyễn Zoë Åse Łuk"),
    );
    has(paperText(await read(paper)), "Nguyễn Zoë Åse Łuk");
  });
});

describe("several pages", () => {
  it("40 lines: each once and whole, none parted by a page's end, the head on each", async () => {
    const pages = await readSample("04-tax-invoice-40-lines");
    expect(pages.length).toBeGreaterThan(1);
    const { lines } = sample("04-tax-invoice-40-lines").paper.content;
    for (const line of lines.filter((l) => l.plate)) {
      const on = pages.filter((p) =>
        letters(pageText(p)).includes(letters(line.plate!)),
      );
      expect(on, line.plate!).toHaveLength(1);
    }
    for (const page of pages) has(pageText(page), "ใบกำกับภาษี/ใบเสร็จรับเงิน");
    // The columns' names come back wherever lines go on.
    for (const page of pages.filter((p) => /กข/.test(pageText(p))))
      has(pageText(page), "รายการ");
    // The total stands once, on the last page.
    expect(pages.filter((p) => pageText(p).includes("33,170.00"))).toEqual([
      pages.at(-1),
    ]);
  });
  it("one address that is longer than a page still ends", async () => {
    const paper = change(
      "05-receipt-long-name",
      (p) => (p.content.buyer.address = "ที่อยู่ ".repeat(3000)),
    );
    expect((await read(paper)).length).toBeGreaterThan(2);
  });
});

describe("marks across a paper", () => {
  it.each(samples.map((s) => s.name))(
    "%s: TEST across every page, and none on live",
    async (name) => {
      for (const page of await readSample(name))
        expect(
          page.runs.filter((r) => r.turned && r.text.includes("TEST")),
        ).not.toHaveLength(0);
      for (const page of await readSample(name, { test: false }))
        expect(page.runs.filter((r) => r.text.includes("TEST"))).toHaveLength(
          0,
        );
    },
  );
  it("COPY / สำเนา on every page of a copy only", async () => {
    for (const page of await readSample("04-tax-invoice-40-lines", {
      copy: true,
    })) {
      has(pageText(page), "สำเนา");
      has(pageText(page), "COPY");
    }
    hasNot(paperText(await readSample("04-tax-invoice-40-lines")), "COPY");
    hasNot(paperText(await readSample("04-tax-invoice-40-lines")), "สำเนา");
  });
  it("CANCELED across a canceled paper only, on live too", async () => {
    for (const page of await readSample("03-tax-invoice-english-canceled", {
      test: false,
    }))
      expect(
        page.runs.some((r) => r.turned && r.text.includes("CANCELED")),
      ).toBe(true);
    hasNot(paperText(await readSample("01-tax-invoice-company")), "CANCELED");
  });
  it("a Thai paper says it in Thai too", async () => {
    const paper = change(
      "01-tax-invoice-company",
      (p) => (p.status = "canceled"),
    );
    has(paperText(await read(paper)), "ยกเลิก");
  });
});

describe("what each paper says", () => {
  it("case A: total, before VAT and VAT, buyer, seller, branch, tax IDs, both languages", async () => {
    const text = paperText(await readSample("01-tax-invoice-company"));
    for (const part of [
      "ใบกำกับภาษี/ใบเสร็จรับเงิน",
      "Tax invoice / Receipt",
      "1,500.00",
      "1,401.87",
      "98.13",
      "7%",
      "บริษัท มะม่วงทดสอบ จำกัด",
      "0000000000000",
      "สำนักงานใหญ่",
      "บริษัท ผู้เช่าตัวอย่าง จำกัด",
      "0000000000001",
      "00002",
      "24 ธันวาคม 2569",
      "1กข 1234",
      "เงินสด",
    ])
      has(text, part);
  });
  it("case H2: list price and discount stand under the line", async () => {
    const text = paperText(await readSample("02-tax-invoice-discount-copy"));
    for (const part of ["1,500.00", "150.00", "1,350.00", "94.50", "1,444.50"])
      has(text, part);
  });
  it("case K, in English only: the line without VAT says so", async () => {
    const text = paperText(await readSample("03-tax-invoice-english-canceled"));
    for (const part of [
      "Tax invoice / Receipt",
      "no VAT",
      "2,000.00",
      "1,901.87",
      "98.13",
    ])
      has(text, part);
    hasNot(text, "ใบกำกับภาษี");
  });
  it("a receipt is no tax invoice, and shows no VAT figure", async () => {
    const text = paperText(await readSample("06-receipt-from-deposit"));
    has(text, "ใบเสร็จรับเงิน");
    has(text, "หักจากเงินประกัน");
    hasNot(text, "ใบกำกับภาษี");
    hasNot(text, "Tax invoice");
  });
  it("case G: the credit note names the invoice and gives the four figures and the reason", async () => {
    const text = paperText(await readSample("07-credit-note"));
    for (const part of [
      "ใบลดหนี้",
      "TI-2026-00042",
      "1,401.87",
      "934.58",
      "467.29",
      "32.71",
      "500.00",
    ])
      has(text, part);
    has(text, "Shorter rental");
  });
  it("a second note names the first, and money on no charge has its line", async () => {
    const text = paperText(await readSample("08-credit-note-second"));
    for (const part of [
      "1,121.50",
      "934.58",
      "186.92",
      "13.08",
      "CN-2026-00004",
      "Money returned",
    ])
      has(text, part);
    has(text, "ลูกค้าคืนรถก่อนกำหนดเพราะฝนตก");
  });
  it("money paid in advance has its line", async () => {
    const paper = change("01-tax-invoice-company", (p) => {
      p.content.lines[0]!.amount = 100000;
      p.content.lines.push({
        ...sample("08-credit-note-second").paper.content.lines[0]!,
        kind: "advance",
        amount: 50000,
      });
    });
    has(paperText(await read(paper)), "Paid in advance");
  });
  it("deposit slips: not a sale, no VAT, what is still held", async () => {
    for (const name of ["10-deposit-slip", "11-deposit-return-slip"]) {
      const text = paperText(await readSample(name));
      has(text, "Not a sale, no VAT");
      hasNot(text, "Tax invoice");
    }
    has(paperText(await readSample("11-deposit-return-slip")), "DP-2026-00011");
  });
  it("an invoice: what is owed, the papers issued, not a receipt", async () => {
    const text = paperText(await readSample("13-invoice"));
    for (const part of [
      "ใบแจ้งหนี้",
      "1,000.00",
      "500.00",
      "TI-2026-00046",
      "Not a receipt",
    ])
      has(text, part);
  });
  it("yen without decimals", async () => {
    const text = paperText(await readSample("14-order-summary-yen"));
    for (const part of ["3,300", "3,000", "300", "JPY"]) has(text, part);
    expect(text).not.toMatch(/\d\.\d\d(?!\d)/);
  });
  it("a buyer without a name is a walk-in customer", async () => {
    const paper = change("01-tax-invoice-company", (p) => {
      p.content.buyer = {
        ...p.content.buyer,
        name: null,
        address: null,
        tax_id: null,
        branch: null,
      };
    });
    has(paperText(await read(paper)), "Walk-in customer");
  });
  it("a paper made again says which it replaces", async () => {
    has(
      paperText(await readSample("04-tax-invoice-40-lines")),
      "TI-2026-00041",
    );
  });
});

describe("the agreement", () => {
  it("prints vehicle, dates, odometer, fuel, damage, deposit and the shop's words", async () => {
    const text = paperText(await readSample("12-agreement"));
    for (const part of [
      "SAMPLEFRAME000001",
      "12,480",
      "6/8",
      "กระจกมองข้างขวาหลวม",
      "3,000.00",
      "Danish",
      ...sample("12-agreement").paper.content.agreement!.terms.split("\n\n"),
    ])
      has(text, part);
  });
  it("the passport number comes only from the caller, and only on the agreement", async () => {
    has(paperText(await readSample("12-agreement")), "X0000000");
    const without = paperText(
      await readSample("12-agreement", { passportNumber: undefined }),
    );
    hasNot(without, "X0000000");
    hasNot(without, "not-a-real-one");
    has(without, "Passport no.");
    hasNot(
      paperText(
        await readSample("01-tax-invoice-company", {
          passportNumber: "X0000000",
        }),
      ),
      "X0000000",
    );
  });
  it("is still drawn once the customer's details are erased", async () => {
    const paper = change("12-agreement", (p) => {
      p.content.buyer = {
        ...p.content.buyer,
        address: null,
        tax_id: null,
        passport_encrypted: null,
      };
      p.content.reason_typed = null;
    });
    const text = paperText(await read(paper));
    has(text, "Anna Sampleson");
    hasNot(text, "Invented Street");
  });
});

describe("a paper that can't be right is refused", () => {
  it.each<[string, string, (p: Paper) => void]>([
    [
      "lines that don't add up",
      "01-tax-invoice-company",
      (p) => (p.content.lines[0]!.amount = 149999),
    ],
    [
      "rates that don't add up",
      "01-tax-invoice-company",
      (p) => (p.content.rate_groups[0]!.vat = 9812),
    ],
    [
      "a total that is another",
      "01-tax-invoice-company",
      (p) => (p.total = 150001),
    ],
    [
      "VAT on a receipt",
      "06-receipt-from-deposit",
      (p) =>
        (p.content.rate_groups[0] = {
          rate_bp: 700,
          gross: 120000,
          net: 112150,
          vat: 7850,
        }),
    ],
    [
      "a tax invoice with no VAT rate",
      "01-tax-invoice-company",
      (p) =>
        (p.content.rate_groups[0] = {
          rate_bp: null,
          gross: 150000,
          net: 150000,
          vat: 0,
        }),
    ],
    [
      "a tax invoice without the seller's tax ID",
      "01-tax-invoice-company",
      (p) => (p.content.seller.tax_id = null),
    ],
    [
      "a tax invoice without a number",
      "01-tax-invoice-company",
      (p) => (p.number = null),
    ],
    [
      "a credit note that names no paper",
      "07-credit-note",
      (p) => (p.content.corrects = null),
    ],
    [
      "a credit note with another difference",
      "07-credit-note",
      (p) => (p.content.corrects!.figures!.right = 1),
    ],
    [
      "a bill that doesn't add up",
      "13-invoice",
      (p) => (p.content.bill!.paid = 1),
    ],
    ["half a satang", "01-tax-invoice-company", (p) => (p.total = 150000.5)],
    [
      "a passport number in clear on a tax invoice",
      "01-tax-invoice-company",
      (p) => (p.content.buyer.passport_encrypted = "x"),
    ],
    [
      "a field nobody knows",
      "01-tax-invoice-company",
      (p) => ((p.content as Record<string, unknown>).extra = 1),
    ],
    [
      "a field left out",
      "01-tax-invoice-company",
      (p) => delete (p.content as Partial<Paper["content"]>).reason,
    ],
    [
      "a date that doesn't exist",
      "01-tax-invoice-company",
      (p) => (p.date = "2026-02-30"),
    ],
  ])("%s", async (_, name, edit) => {
    await expect(
      drawPaper(change(name, edit), { test: true, copy: false }),
    ).rejects.toThrow(PaperContentError);
  });
});

describe("templates", () => {
  it("an old one still draws beside a new one", async () => {
    const paper = sample("01-tax-invoice-company").paper;
    const before = await drawPaper(paper, { test: true, copy: false });
    const two: Record<number, TemplateSet> = {
      ...templates,
      2: {
        ...templates[1]!,
        tax_invoice: ({ sheet }) => sheet.text("version two"),
      },
    };
    const old = await drawPaper(paper, {
      test: true,
      copy: false,
      templates: two,
    });
    const next = await read(
      { ...paper, template_version: 2 },
      { templates: two },
    );
    expect(Buffer.from(old).equals(before)).toBe(true);
    has(paperText(next), "version two");
    hasNot(paperText(next), "1,500.00");
  });
  it("a version nobody has is refused", async () => {
    const paper = {
      ...sample("01-tax-invoice-company").paper,
      template_version: 99,
    };
    await expect(drawPaper(paper, { test: true, copy: false })).rejects.toThrow(
      PaperContentError,
    );
  });
});

describe("the file", () => {
  it("is compressed unless asked, and holds the same content", async () => {
    const paper = sample("01-tax-invoice-company").paper;
    const small = Buffer.from(
      await drawPaper(paper, { test: true, copy: false }),
    );
    const plain = await drawPaper(paper, {
      test: true,
      copy: false,
      compress: false,
    });
    expect(small.byteLength).toBeLessThan(plain.byteLength);
    const content = readPdf(plain)[0]!.content;
    const text = small.toString("latin1");
    const found = [...text.matchAll(/stream\n/g)].some((m) => {
      try {
        return (
          inflateSync(small.subarray(m.index! + 7))
            .toString("latin1")
            .trim() === content.trim()
        );
      } catch {
        return false;
      }
    });
    expect(found).toBe(true);
  });
  it("says nothing about the buyer or the day it was drawn in its description", async () => {
    const s = sample("12-agreement");
    const pdf = Buffer.from(
      await drawPaper(s.paper, {
        test: true,
        copy: false,
        passportNumber: "X0000000",
        compress: false,
      }),
    ).toString("latin1");
    expect(pdf).toContain("(D:20261224000000Z)");
    expect(pdf).not.toMatch(/Sampleson|X0000000/);
  });
});
