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
import { limits } from "./content";
import { longName, sample, samples } from "./samples";
import { MARGIN, Sheet, WIDTH } from "./sheet";
import { templates, type TemplateVersion } from "./templates/index";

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

/** A figure that stands there by itself: 300 is not in 3,300. */
const figure = (pages: Awaited<ReturnType<typeof read>>, amount: string) =>
  pages.some((page) =>
    page.runs.some((run) =>
      new RegExp(
        `(?<![\\d.,])${amount.replaceAll(".", "\\.")}(?![\\d]|[.,]\\d)`,
      ).test(run.text),
    ),
  );
const hasFigure = (
  pages: Awaited<ReturnType<typeof read>>,
  ...amounts: string[]
) => {
  for (const amount of amounts)
    expect(figure(pages, amount), amount).toBe(true);
};
/** The lines of a page, top to bottom, each its letters. */
const rowsOf = (page: Awaited<ReturnType<typeof read>>[number]) => {
  // A mark above a letter may stand a little higher than its line.
  const rows: { y: number; text: string }[] = [];
  for (const run of page.runs.filter((r) => !r.turned)) {
    const row = rows.find((r) => Math.abs(r.y - run.y) < 4);
    if (row) row.text += run.text;
    else rows.push({ y: run.y, text: run.text });
  }
  return rows.sort((a, b) => a.y - b.y).map((r) => r.text);
};

describe("every sample", () => {
  it("there are seventeen, with names of their own, one of each kind at least", () => {
    expect(samples).toHaveLength(17);
    expect(new Set(samples.map((s) => s.name)).size).toBe(17);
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
  it("a tone mark over a tall letter is moved to the left, away from its stem", async () => {
    /** How far the mark starts from its letter's right edge. */
    const moved = async (word: string) => {
      const [page] = await read(
        change("01-tax-invoice-company", (p) => (p.content.buyer.name = word)),
      );
      const { runs } = page!;
      const at = runs.findIndex(
        (r) =>
          r.text.startsWith(word[0]!) &&
          Math.abs(r.x - 225) < 1 &&
          r.size === 10,
      );
      const mark = runs.slice(at, at + 3).find((r) => r.text === "\u0E48");
      expect(at, word).toBeGreaterThan(-1);
      expect(mark, word).toBeDefined();
      return mark!.x - (runs[at]!.x + runs[at]!.width);
    };
    expect(Math.abs(await moved("บี่"))).toBeLessThan(0.5);
    for (const tall of ["ปี่", "ฝี่", "ฟี่"])
      expect(await moved(tall), tall).toBeLessThan(-1);
  });
  it("a tone mark typed before its vowel prints as if it had been typed after it", async () => {
    const printed = async (name: string) =>
      (
        await read(
          change(
            "01-tax-invoice-company",
            (p) => (p.content.buyer.name = name),
          ),
        )
      ).map((p) => p.content);
    expect(await printed("ท\u0E48\u0E35 สิทธ\u0E4C\u0E34")).toEqual(
      await printed("ท\u0E35\u0E48 สิทธ\u0E34\u0E4C"),
    );
  });
  it("a very long shop name loses none, on the first page and in the short head", async () => {
    const name = "ห้างหุ้นส่วนจำกัดผู้ให้เช่ารถจักรยานยนต์ที่น้ำใส"
      .repeat(5)
      .slice(0, limits.name);
    const pages = await read(
      change(
        "04-tax-invoice-40-lines",
        (p) => (p.content.seller.legal_name = name),
      ),
    );
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      has(pageText(page), name);
      for (const run of page.runs.filter((r) => !r.turned))
        expect(run.x + run.width).toBeLessThanOrEqual(MARGIN + WIDTH + 0.5);
    }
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
      (p) => (p.content.buyer.address = "ก\n".repeat(limits.address / 2)),
    );
    expect((await read(paper)).length).toBeGreaterThan(2);
  });
  // Its own limit: it draws many papers, one after the other.
  it("the table's heading never stands alone at a page's end, nor twice: buyer's addresses of 1 to 60 lines", async () => {
    const heading = "Amount incl. VAT";
    for (let lines = 1; lines <= 60; lines++) {
      const pages = await read(
        change("03-tax-invoice-english-canceled", (p) => {
          p.content.buyer.address = Array(lines).fill("a").join("\n");
        }),
      );
      for (const [i, page] of pages.entries()) {
        const rows = rowsOf(page);
        const at = rows.flatMap((r, n) => (r.includes(heading) ? [n] : []));
        const where = `${lines} lines, page ${i + 1}`;
        expect(at.length, where).toBeLessThanOrEqual(1);
        if (at.length === 1)
          expect(rows.slice(at[0]! + 1).join(), where).toMatch(
            /Honda Click|Helmet/,
          );
      }
    }
  }, 30_000);
  // Its own limit: it draws many papers, one after the other.
  it('"Papers already issued" never stands alone either', async () => {
    for (let lines = 1; lines <= 50; lines++) {
      const pages = await read(
        change("14-order-summary-yen", (p) => {
          p.content.buyer.address = Array(lines).fill("a").join("\n");
        }),
      );
      for (const page of pages) {
        const text = pageText(page);
        if (text.includes("Papers already issued"))
          expect(text, `${lines} lines`).toContain("TI-2026-00001");
      }
    }
  }, 30_000);
});

describe("how the money moved stands with the total", () => {
  it.each([
    ["01-tax-invoice-company", "Total", ["Paid by"]],
    ["05-receipt-long-name", "Total", ["Paid by"]],
    ["07-credit-note", "Total returned", ["Returned by"]],
    ["09-refund-receipt", "Total returned", ["Returned by"]],
    ["10-deposit-slip", "Total", ["Paid by", "Deposit still held"]],
    [
      "11-deposit-return-slip",
      "Total returned",
      ["Returned by", "Deposit still held"],
    ],
  ])(
    "%s: buyer's addresses of 1 to 48 lines",
    async (name, total, with_) => {
      for (let lines = 1; lines <= 48; lines++) {
        const pages = await read(
          change(name, (p) => {
            p.content.buyer.address = Array(lines).fill("a").join("\n");
          }),
        );
        const on = (part: string) =>
          pages.findLastIndex((p) =>
            letters(pageText(p)).includes(letters(part)),
          );
        for (const part of with_)
          expect(on(part), `${lines} lines: ${part}`).toBe(on(total));
      }
    },
    30_000,
  );
});

describe("the shop's last lines", () => {
  const footer = (text: string, name = "04-tax-invoice-40-lines") =>
    change(name, (p) => (p.content.seller.footer = text));
  it.each([1, 2, 3])(
    "%i of them: all printed on every page, under everything else",
    async (count) => {
      const lines = ["first of the last", "second of the last", "third"].slice(
        0,
        count,
      );
      for (const page of await read(footer(lines.join("\n")))) {
        const y = (text: string) =>
          page.runs.find((r) => r.text.startsWith(text))?.y;
        for (const line of lines) expect(y(line.split(" ")[0]!)).toBeDefined();
        const top = y("first")!;
        const last = y(lines.at(-1)!.split(" ")[0]!)!;
        expect(last).toBeLessThan(841.89 - 18);
        for (const run of page.runs) {
          if (run.turned || run.y >= top - 0.01) continue;
          expect(run.y, run.text).toBeLessThan(top - 10);
        }
      }
    },
  );
  it("blank lines between are dropped, not counted", async () => {
    const [page] = await read(footer("one\n\n \ntwo\n\u200B\nthree"));
    const y = (text: string) => page!.runs.find((r) => r.text === text)!.y;
    expect(y("two") - y("one")).toBeCloseTo(12);
    expect(y("three") - y("two")).toBeCloseTo(12);
  });
  it("one long line that wraps is printed whole", async () => {
    const text = "ขอบคุณที่ใช้บริการ Thank you for riding with us. "
      .repeat(5)
      .trim();
    has(paperText(await read(footer(text, "01-tax-invoice-company"))), text);
  });
  it("more than three are refused, by the field's name", async () => {
    for (const text of ["a\nb\nc\nd", "word ".repeat(100).trim()])
      await expect(
        drawPaper(footer(text), { test: true, copy: false }),
      ).rejects.toMatchObject({
        name: "PaperContentError",
        problems: ["content.seller.footer: more than three lines"],
      });
  });
});

describe("no line is wider than its cell, and every letter comes back", () => {
  let state = 20261224;
  const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
  const kinds: (() => string)[] = [
    () => "กขคงจฉชซญฎฐฒณดตถทธนบปผฝพฟภมยรลวศษสหฬอฮ"[next(38)]!,
    () =>
      ["น้ำ", "ที่", "ผู้", "เช่า", "ปี่", "ไม้", "สิทธิ์", "ฐุ", "ญู"][
        next(9)
      ]!,
    () => "ๆฯะาเแโใไ"[next(9)]!,
    () => "abcdeWMfijl"[next(11)]!,
    () => "ÅéßŁễ"[next(5)]!,
    () => "0123456789"[next(10)]!,
    () => ".,;:!?%)]}”’»"[next(13)]!,
    () => '([{“‘"«'[next(7)]!,
    () => "-/_#&@+=*"[next(9)]!,
    () => " ",
    () => "\u200B",
    () => "\n",
  ];
  /** Runs of one kind (a row of dots), mixed. */
  const madeUp = () => {
    let text = "";
    for (let part = 0; part < 1 + next(8); part++) {
      const kind = kinds[next(kinds.length)]!;
      for (let i = 0; i < 1 + next(60); i++) text += kind();
    }
    return text;
  };
  it("1,000 made-up texts in the papers' own widths and sizes", () => {
    const sheet = new Sheet({
      compress: false,
      title: "",
      language: "th",
      date: "2026-12-24",
      footer: null,
    });
    for (let i = 0; i < 1000; i++) {
      const text = madeUp();
      const width = [75, 120, 215, 285, 330, WIDTH][next(6)]!;
      const style = { size: [8, 9, 10, 11, 17][next(5)]!, bold: next(2) === 1 };
      const lines = sheet.lines(text, width, style);
      for (const line of lines)
        expect(
          sheet.doc.widthOfString(line),
          JSON.stringify([text, width, style]),
        ).toBeLessThanOrEqual(width);
      expect(letters(lines.join("")), JSON.stringify(text)).toBe(
        letters(text.normalize("NFC")),
      );
    }
  });
  it.each([
    ["dots", "."],
    ["exclamation marks", "!"],
    ["closing marks", ")"],
    ["opening marks", "("],
  ])("a name of %s stays on the paper", async (_, sign) => {
    const name = `a${sign.repeat(limits.name - 1)}`;
    const pages = await read(
      change("01-tax-invoice-company", (p) => (p.content.buyer.name = name)),
    );
    for (const run of pages.flatMap((p) => p.runs).filter((r) => !r.turned))
      expect(run.x + run.width).toBeLessThanOrEqual(MARGIN + WIDTH + 0.5);
    has(paperText(pages), name);
  });
});

describe("the largest papers", () => {
  /** Real words, as long as the field may be. */
  const long = (n: number) =>
    "ผู้เช่าต้องคืนรถในสภาพเดิม the same condition 1234 "
      .repeat(Math.ceil(n / 50))
      .slice(0, n)
      .trim()
      .padEnd(n, "x");
  const lettersIn = (value: unknown): number =>
    typeof value === "string"
      ? value.length
      : value && typeof value === "object"
        ? Object.values(value).reduce((n: number, v) => n + lettersIn(v), 0)
        : 0;
  /** Every list and text as long as it may be, and all of it together too. */
  const biggest = (name: string, words: (n: number) => string) =>
    change(name, (p) => {
      const { seller, buyer, agreement } = p.content;
      seller.legal_name = words(limits.name);
      seller.trade_name = words(limits.name);
      seller.address = words(limits.address);
      seller.footer = "a\nb\nc";
      buyer.name = words(limits.name);
      buyer.address = words(limits.address);
      p.content.order.place = words(limits.name);
      if (agreement) {
        agreement.terms = words(limits.terms);
        agreement.vehicles = Array.from({ length: limits.vehicles }, () => ({
          ...agreement.vehicles[0]!,
          damage: [],
        }));
        const each = Math.floor(
          (limits.paper - lettersIn(p)) / limits.vehicles / 8,
        );
        for (const v of agreement.vehicles)
          v.damage = Array(8).fill(words(each));
      } else {
        const { lines } = p.content;
        const [line] = lines;
        p.content.lines = Array.from({ length: limits.lines }, (_, i) => ({
          ...line!,
          plate: `LINE${1000 + i}`,
          title: "",
          amount: 1070,
        }));
        const each = Math.floor((limits.paper - lettersIn(p)) / limits.lines);
        for (const l of p.content.lines) l.title = words(each);
        p.total = 1070 * limits.lines;
        const vat = 70 * limits.lines;
        p.content.rate_groups = [
          { rate_bp: 700, gross: p.total, net: p.total - vat, vat },
        ];
      }
      expect(lettersIn(p)).toBeGreaterThan(limits.paper * 0.98);
    });
  /** The same without one space: every line is parted letter by letter. */
  const solid = (n: number) => "ผู้เช่าน้ำที่".repeat(n).slice(0, n);
  it.each([
    ["01-tax-invoice-company", "words", long],
    ["01-tax-invoice-company", "no space", solid],
    ["12-agreement", "words", long],
    ["12-agreement", "no space", solid],
  ] as const)(
    "%s with everything as long as it may be, %s: drawn whole, within a few seconds",
    async (name, what, words) => {
      const paper = biggest(name, words);
      const started = performance.now();
      const pdf = await drawPaper(paper, { test: true, copy: true });
      const took = performance.now() - started;
      const pages = (await read(paper)).length;
      console.info(
        `largest ${name}, ${what}: ${pages} pages, ${Math.round(pdf.byteLength / 1024)} KB, ${Math.round(took)} ms`,
      );
      expect(took).toBeLessThan(10_000);
    },
    60_000,
  );
  it.each([
    ["words", long],
    ["no space", solid],
  ] as const)(
    "a pin: every one of its 500 lines is there once, with its number, whole title and amount, %s",
    async (_, words) => {
      const paper = biggest("01-tax-invoice-company", words);
      const { lines } = paper.content;
      const runs = (await read(paper)).flatMap((p) => p.runs);
      const plates = runs
        .map((r) => /LINE\d{4}/.exec(r.text)?.[0])
        .filter(Boolean);
      expect(plates).toEqual(lines.map((l) => l.plate));
      // The title's column alone, size 10; in it nothing but the titles.
      const titles = runs.filter(
        (r) =>
          !r.turned &&
          r.size === 10 &&
          r.x >= 63 &&
          r.x < 350 &&
          r.font === "Sarabun-Regular",
      );
      const text = letters(titles.map((r) => r.text).join(""));
      const one = letters(`ค่าเช่า / Rental: ${lines[0]!.title}`);
      expect(text.split(one).length - 1).toBe(limits.lines);
      expect(
        runs.filter((r) => r.size === 10 && r.text.trim() === "10.70"),
      ).toHaveLength(limits.lines);
      const numbers = runs
        .filter((r) => r.size === 9 && r.x === MARGIN && /^\d+$/.test(r.text))
        .map((r) => Number(r.text));
      expect(numbers).toEqual(lines.map((_l, i) => i + 1));
    },
    60_000,
  );
  it("terms without a space, as long as they may be, lose no letter", async () => {
    const paper = change(
      "12-agreement",
      (p) => (p.content.agreement!.terms = solid(limits.terms)),
    );
    const pages = await read(paper);
    const terms = pages.flatMap((p) => p.runs).filter((r) => r.size === 9.5);
    expect(letters(terms.map((r) => r.text).join(""))).toBe(
      letters(solid(limits.terms)),
    );
  }, 60_000);
  it("the largest amount stands on one line", async () => {
    const most = limits.money;
    const vat = Math.round((most * 7) / 107);
    const pages = await read(
      change("01-tax-invoice-company", (p) => {
        p.total = most;
        p.content.lines[0]!.amount = most;
        p.content.rate_groups = [
          { rate_bp: 700, gross: most, net: most - vat, vat },
        ];
      }),
    );
    hasFigure(pages, "9,999,999,999.99");
    expect(
      pages[0]!.runs.filter((r) => r.text.startsWith("9,999,999,999.99")),
    ).toHaveLength(2);
  });
  it("a shop's head that fills the page ends with our own error, not without end", async () => {
    const paper = change("01-tax-invoice-company", (p) => {
      p.content.seller.address = "a\n".repeat(limits.address / 2);
    });
    await expect(
      drawPaper(paper, { test: true, copy: false }),
    ).rejects.toMatchObject({
      name: "PaperContentError",
      problems: ["content.seller: too long for the head of a page"],
    });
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
    hasFigure(
      await readSample("02-tax-invoice-discount-copy"),
      "1,500.00",
      "150.00",
      "1,350.00",
      "94.50",
      "1,444.50",
    );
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
    const pages = await readSample("07-credit-note");
    const text = paperText(pages);
    for (const part of ["ใบลดหนี้", "TI-2026-00042"]) has(text, part);
    hasFigure(pages, "1,401.87", "934.58", "467.29", "32.71", "500.00");
    has(text, "Shorter rental");
  });
  it("a second note on one invoice names the first, starts from what it left, and money on no charge has its line", async () => {
    const [first, second] = ["07-credit-note", "08-credit-note-second"].map(
      (name) => sample(name).paper,
    );
    expect(second!.content.corrects).toMatchObject({
      number: first!.content.corrects!.number,
      earlier: [first!.number],
      figures: { original: first!.content.corrects!.figures!.right },
    });
    expect(second!.content.buyer).toEqual(first!.content.buyer);
    const pages = await readSample("08-credit-note-second");
    const text = paperText(pages);
    for (const part of ["CN-2026-00003", "Money returned"]) has(text, part);
    hasFigure(pages, "934.58", "747.66", "186.92", "13.08", "200.00");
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
  it("a deposit return slip: taken, what was kept for what, what came back before, and now", async () => {
    const pages = await readSample("11-deposit-return-slip");
    const text = paperText(pages);
    for (const part of ["Kept for", "Damage", "กระจกมองข้างซ้ายแตก"])
      has(text, part);
    hasFigure(pages, "3,000.00", "1,200.00", "1,800.00", "0.00");
    hasNot(text, "Returned earlier");
    const more = await readSample("16-deposit-return-in-parts");
    has(paperText(more), "Returned earlier");
  });
  it("two deposits, a charge that is gone: each slip with its amount, and no word of a damage", async () => {
    const pages = await readSample("17-deposit-return-two-slips");
    const text = paperText(pages);
    for (const part of [
      "DP-2026-00011",
      "DP-2026-00014",
      "ย้ายไปเป็นเครดิตของออเดอร์",
      "Moved to the order's credit",
    ])
      has(text, part);
    for (const part of ["Kept for", "Damage", "หักไว้สำหรับ"])
      hasNot(text, part);
    hasFigure(
      pages,
      "2,000.00",
      "1,000.00",
      "3,000.00",
      "1,200.00",
      "1,800.00",
    );
  });
  it("an order with a credit line, overpaid: the line and its VAT below 0, and the credit", async () => {
    const summary = (paid: number, credit: number) =>
      read(
        change("14-order-summary-yen", (p) => {
          const line = p.content.lines[0]!;
          p.content.lines = [line, { ...line, amount: -1100, rates: [null] }];
          p.content.rate_groups.push({
            rate_bp: null,
            gross: -1100,
            net: -1100,
            vat: 0,
          });
          p.total = 2200;
          p.content.bill = {
            order_total: 2200,
            paid,
            due: 0,
            credit,
            due_on: null,
            papers: [],
          };
        }),
      );
    const pages = await summary(3000, 800);
    hasFigure(pages, "−1,100", "2,200", "3,000", "800");
    expect(rowsOf(pages[0]!)).toContain("Credit800 JPY");
    expect(rowsOf((await summary(2200, 0))[0]!).join("\n")).not.toContain(
      "Credit",
    );
  });
  it("a buyer with a branch and no tax ID: the branch has a name of its own", async () => {
    const at = async (branch: Paper["content"]["buyer"]["branch"]) =>
      rowsOf(
        (
          await read(
            change("03-tax-invoice-english-canceled", (p) => {
              p.content.buyer = { ...p.content.buyer, tax_id: null, branch };
            }),
          )
        )[0]!,
      );
    const number = await at({ type: "branch", number: "00002" });
    expect(number).toContain("Branch00002");
    expect(number.join("\n")).not.toMatch(/Tax ID.*00002/);
    expect(await at({ type: "head_office" })).toContain("BranchHead office");
  });
  it("a Thai paper says every rental's days in English too", async () => {
    const text = paperText(await readSample("01-tax-invoice-company"));
    for (const part of [
      "24 ธ.ค. 2569 10:00 – 27 ธ.ค. 2569 10:00",
      "24 Dec 2026 10:00 – 27 Dec 2026 10:00",
    ])
      has(text, part);
  });
  it("an invoice: what is owed, the papers issued, not a receipt", async () => {
    const pages = await readSample("13-invoice");
    const text = paperText(pages);
    for (const part of ["ใบแจ้งหนี้", "TI-2026-00046", "Not a receipt"])
      has(text, part);
    hasFigure(pages, "1,000.00", "500.00");
  });
  it("an invoice: how to pay in the shop's words, and the due date, under the amount due", async () => {
    const { paper } = sample("13-invoice");
    const [page] = await readSample("13-invoice");
    const rows = rowsOf(page!).map(letters);
    const at = (part: string) =>
      rows.findIndex((r) => r.includes(letters(part)));
    const due = at("Amount due");
    expect(due).toBeGreaterThan(-1);
    expect(at("ครบกำหนด / Due")).toBeGreaterThan(due);
    expect(rows[at("ครบกำหนด / Due")]).toContain("27Dec2026");
    expect(at("วิธีชำระเงิน / How to pay")).toBeGreaterThan(due);
    for (const line of paper.content.seller.how_to_pay!.split("\n"))
      expect(at(line), line).toBeGreaterThan(due);
  });
  it("an invoice without them prints neither label", async () => {
    const text = paperText(
      await read(
        change("13-invoice", (p) => {
          p.content.seller.how_to_pay = null;
          p.content.bill!.due_on = null;
        }),
      ),
    );
    hasNot(text, "How to pay");
    hasNot(text, "ครบกำหนด");
  });
  it("how to pay: three printed lines at most, a fourth is refused by name", async () => {
    const at = (text: string) =>
      read(change("13-invoice", (p) => (p.content.seller.how_to_pay = text)));
    has(paperText(await at("one\ntwo\nthree")), "three");
    for (const text of ["a\nb\nc\nd", "word ".repeat(60).trim()])
      await expect(at(text)).rejects.toMatchObject({
        name: "PaperContentError",
        problems: ["content.seller.how_to_pay: more than three lines"],
      });
  });
  // Its own limit: it draws many papers, one after the other.
  it("how to pay never stands on another page than the amount due", async () => {
    for (let lines = 1; lines <= 50; lines++) {
      const pages = await read(
        change("13-invoice", (p) => {
          p.content.buyer.address = Array(lines).fill("a").join("\n");
        }),
      );
      const on = (part: string) =>
        pages.findIndex((p) => letters(pageText(p)).includes(letters(part)));
      expect(on("How to pay"), `${lines} lines`).toBeGreaterThan(-1);
      expect(on("How to pay"), `${lines} lines`).toBe(on("Amount due"));
    }
  }, 30_000);
  it("yen without decimals", async () => {
    const pages = await readSample("14-order-summary-yen");
    const text = paperText(pages);
    has(text, "JPY");
    hasFigure(pages, "3,300", "3,000", "300");
    // The helper itself: 300 is not found inside 3,300.
    expect(figure(await readSample("01-tax-invoice-company"), "500.00")).toBe(
      false,
    );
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
  it("on a Thai paper the return time stands in English too", async () => {
    has(paperText(await readSample("12-agreement")), "27 Dec 2026 10:00");
  });
  it("the shop's words wrap between words, no line too wide, none lost", async () => {
    const { terms } = sample("12-agreement").paper.content.agreement!;
    const pages = await readSample("12-agreement");
    const rows = pages.flatMap((page) =>
      rowsOf({ ...page, runs: page.runs.filter((r) => r.size === 9.5) }),
    );
    const paragraphs = terms.split("\n\n");
    // It really wraps: more lines than paragraphs.
    expect(rows.length).toBeGreaterThan(paragraphs.length + 3);
    expect(letters(rows.join(""))).toBe(letters(terms));
    // Every line ends where a word, a space or a paragraph does.
    const ends = new Set<number>();
    let at = 0;
    for (const word of terms.split(/[\s\u200B]+/))
      ends.add((at += letters(word).length));
    at = 0;
    for (const row of rows)
      expect(ends.has((at += letters(row).length)), row).toBe(true);
  });
  // Its own limit: it draws many papers, one after the other.
  it("the signatures never stand alone: the renter's name, the date, the agreement's order and the version of the words stand with them", async () => {
    for (let paragraphs = 1; paragraphs <= 45; paragraphs++) {
      const pages = await read(
        change("12-agreement", (p) => {
          p.content.agreement!.terms = Array(paragraphs)
            .fill("Some words.")
            .join("\n\n");
          p.content.agreement!.terms_version = 7;
        }),
      );
      const last = rowsOf(pages.at(-1)!);
      const from = last.findIndex(
        (r) =>
          r.includes("Rental agreement ·") || r.includes("Rental agreement  ·"),
      );
      const sign = last.findIndex((r) => r.includes("Signature"));
      expect(from, `${paragraphs}`).toBeGreaterThan(-1);
      expect(sign).toBeGreaterThan(from);
      const block = letters(last.slice(from).join(""));
      for (const part of [
        "Anna Sampleson",
        "#1042",
        "24 Dec 2026",
        "version 7",
      ])
        expect(block, `${paragraphs}: ${part}`).toContain(letters(part));
    }
  }, 30_000);
  it("a blank passport number prints the line to fill in", async () => {
    expect(
      paperText(await readSample("12-agreement", { passportNumber: " " })),
    ).toBe(
      paperText(await readSample("12-agreement", { passportNumber: null })),
    );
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
    const two: Record<number, TemplateVersion> = {
      ...templates,
      2: {
        ...templates[1]!,
        draw: {
          ...templates[1]!.draw,
          tax_invoice: ({ sheet }) => sheet.text("version two"),
        },
        read: (value) => ({
          ...templates[1]!.read({ ...(value as Paper), template_version: 1 }),
          template_version: 2,
        }),
        title: () => "Second title",
        canceled: () => "VOID",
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
    // The window's title and the word across are the version's own too.
    const canceled = await drawPaper(
      { ...paper, template_version: 2, status: "canceled" },
      { test: true, copy: false, templates: two, compress: false },
    );
    expect(Buffer.from(canceled).toString("latin1")).toContain("Second title");
    has(paperText(readPdf(canceled)), "VOID");
    hasNot(paperText(readPdf(canceled)), "CANCELED");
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
