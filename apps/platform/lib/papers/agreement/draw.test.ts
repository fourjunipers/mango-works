/**
 * The signed agreement as a PDF, drawn uncompressed and read back: every
 * letter the customer read is there, the signature is its strokes, and what
 * isn't signed says so. How it looks is in the pictures.
 */
import { describe, expect, it } from "vitest";
import {
  agreementSamples,
  erasedAgreement,
  longEnglishAgreement,
  longThaiAgreement,
  sampleOffer,
  sampleOrder,
  shortAgreement,
  shortTexts,
  type AgreementSample,
} from "@/lib/agreement/pdf-samples";
import { readTerms } from "@/lib/agreement/terms";
import { pdfWords } from "@/lib/agreement/words/pdf-v2";
import { fill, words } from "@/lib/agreement/words/v2";
import { letters, pageText, paperText, readPdf } from "@/tests/papers/read-pdf";
import { PaperContentError } from "../errors";
import { SIGN } from "../signs";
import type { SignedAnswer } from "./content";
import { drawAgreement, drawAgreementToSign } from "./draw";

const plain = { test: false, compress: false };
const read = async (signed: unknown) =>
  readPdf(await drawAgreement(signed, plain));
const readOffer = async (offer: unknown = sampleOffer) =>
  readPdf(
    await drawAgreementToSign(offer, {
      ...plain,
      printedAt: "2026-12-25T02:00:00Z",
    }),
  );
const drawn = (s: AgreementSample, compress: boolean) =>
  "signed" in s
    ? drawAgreement(s.signed, { test: true, compress })
    : drawAgreementToSign(s.offer, {
        test: true,
        compress,
        printedAt: s.printedAt,
      });
const change = (edit: (a: SignedAnswer) => void, from = shortAgreement) => {
  const copy = structuredClone(from);
  edit(copy);
  return copy;
};
const has = (text: string, part: string) =>
  expect(letters(text)).toContain(letters(part));
const hasNot = (text: string, part: string) =>
  expect(letters(text)).not.toContain(letters(part));
/** Every letter of a shop's text, without its signs, in its order. */
const termsLetters = (text: string) =>
  readTerms(text).map((b) =>
    letters(
      (b.kind === "item" ? (b.mark ?? "•") : "") +
        (b.kind === "heading" ? [b.words] : b.lines)
          .flat()
          .map((w) => w.text)
          .join(""),
    ),
  );
/** Black lines without a colour of their own: the signature's paths. */
const curves = (content: string) =>
  content.split("\n").filter((l) => / l$/.test(l)).length;

describe("every sample", () => {
  it.each(agreementSamples.map((s) => [s.name, s] as const))(
    "%s: whole letters, inside the margins, which order and which page on each",
    async (_, s) => {
      const pages = readPdf(await drawn(s, false));
      const order = "signed" in s ? s.signed.content.order : s.offer.order;
      for (const [i, page] of pages.entries()) {
        expect(pageText(page)).not.toContain("\uFFFD");
        expect(pageText(page)).not.toContain("\u200B");
        for (const run of page.runs.filter((r) => !r.turned)) {
          expect(run.x, run.text).toBeGreaterThanOrEqual(39);
          expect(run.x + run.width, run.text).toBeLessThanOrEqual(595.28 - 39);
          expect(run.y, run.text).toBeLessThan(841.89 - 18);
        }
        has(
          pageText(page),
          fill(words["signed" in s ? s.signed.language : "en"].order, {
            number: order.number,
          }),
        );
        has(pageText(page), `${i + 1} / ${pages.length}`);
      }
    },
  );
  it.each(agreementSamples.map((s) => [s.name, s] as const))(
    "%s: drawn twice, the same bytes, under 200 KB",
    async (_, s) => {
      const [one, two] = [await drawn(s, true), await drawn(s, true)];
      expect(Buffer.from(one).equals(two)).toBe(true);
      expect(one.byteLength).toBeLessThan(200_000);
    },
  );
});

describe("what was signed", () => {
  it("shop, order, details, rental, lines, total, deposit, terms, ticks, answer, time: all of it", async () => {
    const text = paperText(await read(shortAgreement));
    for (const part of [
      "Rental agreement",
      "Order 1042",
      "Sample Scooters Co., Ltd.",
      "99/9 Example Road",
      "Bangkok 10999",
      "Anna Berg",
      "Sweden",
      "+66812345678",
      "anna@example.test",
      "Beach Hotel",
      "Room 12",
      shortTexts.notice!,
      "Honda Click 125",
      "1กข 999",
      "25 December 2026, 10:00",
      "28 December 2026, 10:00",
      "Sample Scooters, Old Town",
      "Asia/Bangkok",
      "2 × Helmet",
      "900.00",
      "100.00",
      "1,000.00 THB",
      "3,000.00 THB",
      ...shortTexts.ticks,
      shortTexts.question!.ask,
      shortTexts.question!.yes,
      shortTexts.question!.no,
      words.en.answerTotal,
      "Terms, version 3",
      "25 December 2026, 10:31",
      pdfWords.en.onDevice,
    ])
      has(text, part);
    for (const block of termsLetters(shortTexts.terms)) has(text, block);
    // Our words are the agreement's language alone, and nothing isn't signed about it.
    hasNot(text, "สัญญาเช่า");
    hasNot(text, pdfWords.en.notSigned);
    // Per order, not per line: no VAT line when none comes on top.
    hasNot(text, "VAT");
  });
  it.each([
    ["English", longEnglishAgreement],
    ["Thai", longThaiAgreement],
  ] as const)(
    "%s, 1,500 words: every block of the terms, in its order, no letter lost",
    async (_, signed) => {
      const pages = await read(signed);
      expect(pages.length).toBeGreaterThan(2);
      const text = letters(
        paperText(
          pages.map((p) => ({
            // Without head and foot, which stand between two halves of a block.
            ...p,
            runs: p.runs.filter((r) => r.y > 60 && r.y < 790),
          })),
        ),
      );
      let at = 0;
      for (const block of termsLetters(signed.texts.terms)) {
        const found = text.indexOf(block, at);
        expect(found, block).toBeGreaterThanOrEqual(at);
        at = found + block.length;
      }
    },
  );
  it("no vehicle's frame number but for one without a plate; no plate at all: no empty label", async () => {
    const order = structuredClone(sampleOrder);
    order.bikes[0]!.units = [{ frame_number: "MLHJF999" }];
    const text = paperText(
      await read(change((a) => (a.content.order = order))),
    );
    has(text, "Frame number MLHJF999");
    hasNot(text, "Plate");
    order.bikes[0]!.units = [{ frame_number: null }];
    const none = paperText(
      await read(change((a) => (a.content.order = order))),
    );
    hasNot(none, "Frame number");
    hasNot(none, "Plate");
  });
  it("a long rental's months stand by their dates, whatever order they are stored in; other lines keep their place", async () => {
    const line = sampleOrder.lines[0]!;
    const month = (
      from: string,
      to: string,
      amount: number,
      id = line.rental_id,
    ) => ({
      ...line,
      rental_id: id,
      from: `${from}T03:00:00.000Z`,
      to: `${to}T03:00:00.000Z`,
      amount,
    });
    const second = "00000000-0000-4000-8000-0000000000b2";
    const agreement = change((a) => {
      a.content.order.lines = [
        month("2027-02-25", "2027-03-25", 333300),
        month("2027-01-05", "2027-02-05", 555500, second),
        month("2026-12-25", "2027-01-25", 111100),
        {
          ...line,
          kind: "fee",
          name: null,
          from: null,
          to: null,
          amount: 444400,
        },
        month("2027-01-25", "2027-02-25", 222200),
        month("2026-12-05", "2027-01-05", 666600, second),
      ];
    });
    const stored = structuredClone(agreement);
    const text = letters(paperText(await read(agreement)));
    const amounts = [
      "1,111.00",
      "6,666.00",
      "2,222.00",
      "4,444.00",
      "3,333.00",
      "5,555.00",
    ];
    const at = amounts.map((amount) => text.indexOf(amount));
    expect(Math.min(...at)).toBeGreaterThan(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(agreement).toEqual(stored);
  });
  it("a paid bike that was canceled: one bike, five lines, credits below zero, the total", async () => {
    const line = sampleOrder.lines[0]!;
    const text = paperText(
      await read(
        change((a) => {
          a.content.order.others = [];
          a.content.order.lines = [
            { ...line, amount: 300_000 },
            { ...line, name: "Honda PCX", amount: 300_000 },
            { ...line, amount: 300_000 },
            { ...line, kind: "credit", amount: -300_000 },
            { ...line, kind: "credit", name: "Honda PCX", amount: -300_000 },
          ];
          a.content.order.total = 300_000;
        }),
      ),
    );
    has(text, "Credit, Honda PCX");
    expect(text.match(/−3,000\.00/g)).toHaveLength(2);
    has(text, "Total 3,000.00 THB");
  });
  it("kinds in our words: an extra charge without a name; VAT on top as a line of its own", async () => {
    const line = sampleOrder.lines[0]!;
    const text = paperText(
      await read(
        change((a) => {
          a.content.order.lines.push({
            ...line,
            kind: "fee",
            name: null,
            from: null,
            to: null,
            amount: 5_000,
          });
          a.content.order.vat_on_top = 7_350;
          a.content.order.total = 112_350;
        }),
      ),
    );
    has(text, "Extra charge");
    has(text, "VAT 73.50");
  });
  it("no legal name and no address: the shop's name and the place's, and no empty label", async () => {
    const text = paperText(
      await read(
        change((a) => {
          a.content.order.shop = {
            name: "Sample Scooters",
            legal_name: null,
            address: null,
            place: "Old Town",
          };
        }),
      ),
    );
    has(text, "Sample Scooters");
    has(text, "Old Town");
    hasNot(text, "Co., Ltd.");
  });
  it("yen has no decimals", async () => {
    const text = paperText(
      await read(
        change((a) => {
          Object.assign(a.content.order, {
            currency: "JPY",
            decimals: 0,
            total: 3_300,
          });
        }),
      ),
    );
    has(text, "3,300 JPY");
  });
});

describe("the cover question", () => {
  const ticksOn = async (signed: SignedAnswer) =>
    (await read(signed)).map(
      (p) => p.content.match(/^% ?|\d w\n/g)?.length ?? 0,
    );
  it("both answers stand there; which one is ticked changes the drawing", async () => {
    const yes = change((a) => {
      a.answer = "yes";
      a.content.cover = {
        answer: "yes",
        question: shortTexts.question!.ask,
        chosen: shortTexts.question!.yes,
      };
    });
    const [no, other] = [await read(shortAgreement), await read(yes)];
    expect(paperText(no)).toBe(paperText(other));
    expect(no.map((p) => p.content)).not.toEqual(other.map((p) => p.content));
    expect(await ticksOn(yes)).toEqual(await ticksOn(shortAgreement));
  });
  it("not asked: nothing of it; on the order: the sentence alone", async () => {
    const none = paperText(
      await read(
        change((a) => {
          a.answer = "not_asked";
          a.content.cover = {
            answer: "not_asked",
            question: null,
            chosen: null,
          };
          a.texts.question = null;
        }),
      ),
    );
    hasNot(none, words.en.answerTotal);
    hasNot(none, words.en.cover);
    const on = paperText(
      await read(
        change((a) => {
          a.answer = "on_order";
          a.content.cover = {
            answer: "on_order",
            question: null,
            chosen: null,
          };
          a.content.order.cover = true;
          a.content.order.lines[0]!.cover = true;
        }),
      ),
    );
    has(on, words.en.coverOnOrder);
    hasNot(on, shortTexts.question!.ask);
  });
  it("two vehicles: the answer counts for both, and the paper says so; one doesn't", async () => {
    const two = change(
      (a) => void a.content.order.bikes.push(a.content.order.bikes[0]!),
    );
    has(paperText(await read(two)), "Your answer counts for all 2 vehicles");
    hasNot(paperText(await read(shortAgreement)), "Your answer counts for");
  });
});

describe("the signature", () => {
  it("is drawn from its strokes, inside its field, in its proportions", async () => {
    const page = (await read(shortAgreement)).at(-1)!;
    const without = (
      await read(
        change((a) => (a.strokes = [[0, 0, 100, 0, 100, 40, 0, 40, 0, 0]])),
      )
    ).at(-1)!;
    expect(curves(page.content)).toBeGreaterThan(curves(without.content));
    // 100 wide and 40 high, whatever the size: read back as they are drawn.
    // The last such path: the ticked boxes are drawn before it.
    const path = [
      ...without.content.matchAll(
        /(\S+) (\S+) m\n(\S+) (\S+) l\n(\S+) (\S+) l\n(\S+) (\S+) l\n(\S+) (\S+) l\nS/g,
      ),
    ].at(-1)!;
    const n = path.slice(1).map(Number);
    expect((n[2]! - n[0]!) / (n[5]! - n[3]!)).toBeCloseTo(100 / 40, 1);
    expect(n[0]).toBeGreaterThanOrEqual(40);
    expect(n[2]).toBeLessThanOrEqual(555.28);
  });
  it("a dot and a flat line are drawn too", async () => {
    const erased = change((a) => {
      a.strokes = null;
      a.erased_at = "2027-01-03T18:00:00Z";
    });
    const none = curves((await read(erased)).at(-1)!.content);
    for (const strokes of [
      [[10, 60, 90, 60, 170, 60, 200, 60, 230, 60]],
      [
        [5, 5],
        [10, 60, 40, 12, 90, 70, 130, 20],
      ],
    ])
      expect(
        curves(
          (await read(change((a) => (a.strokes = strokes)))).at(-1)!.content,
        ),
      ).toBeGreaterThan(none);
  });
  it("the largest one the database takes stays under 200 KB", async () => {
    const strokes = Array.from({ length: 200 }, (_, s) =>
      Array.from({ length: 100 }, (_, i) =>
        i % 2 ? (s * 37 + i * 91) % 10_000 : (s * 53 + i * 67) % 10_000,
      ),
    );
    const pdf = await drawAgreement(
      change((a) => (a.strokes = strokes)),
      { test: true },
    );
    expect(pdf.byteLength).toBeLessThan(200_000);
  });
  it("after Delete customer: the paper says that it was erased, and when; name and figures stay", async () => {
    const pages = await read(erasedAgreement);
    const text = paperText(pages);
    has(text, "ลายเซ็น โทรศัพท์ อีเมล และที่พัก ถูกลบเมื่อ");
    // 18:00 in UTC is the next day in Bangkok.
    has(text, "4 มกราคม 2570");
    has(text, "สมหญิง ผู้เช่าตัวอย่าง");
    has(text, "1,000.00 THB");
    has(text, pdfWords.th.erased);
    const english = change((a) => {
      a.strokes = null;
      a.erased_at = erasedAgreement.erased_at;
      Object.assign(a.details, { phone: null, email: null, address: null });
    });
    has(
      paperText(await read(english)),
      "The signature, phone, email and address were erased on 4 January 2027",
    );
  });
  it("gone without having been erased is no paper", async () => {
    await expect(read(change((a) => (a.strokes = null)))).rejects.toThrow(
      PaperContentError,
    );
  });
});

describe("letters the font hasn't", () => {
  it("one sign for each, a line that says what it means, and the rest is there", async () => {
    const pages = await read(
      change((a) => {
        a.content.order.bikes[0]!.name = "ホンダ Click";
        a.content.order.shop.name = a.content.order.shop.legal_name =
          "Мото Sample";
        a.texts.terms = "# Rules\n\n**日本** is far ☎ away";
      }),
    );
    const text = paperText(pages);
    has(text, `${SIGN.repeat(3)} Click`);
    has(text, `${SIGN.repeat(4)} Sample`);
    has(text, `${SIGN.repeat(2)} is far ${SIGN} away`);
    expect(text).not.toContain("*");
    for (const page of pages) has(pageText(page), pdfWords.en.signMeans(SIGN));
    hasNot(paperText(await read(shortAgreement)), pdfWords.en.signMeans(SIGN));
  });
});

describe("the page's end", () => {
  const terms = (n: number, end: string) =>
    Array.from({ length: n }, (_, i) => `Line ${i}`).join("\n\n") + end;
  // Its own limit: it draws many papers, one after the other.
  it("a heading never stands alone at a page's foot, a list's first point under it", async () => {
    // The second page's end, met at several heights: longer addresses move it.
    for (const more of [0, 1, 2]) {
      const pagesOf = (text: string) =>
        read(
          change((a) => {
            a.content.order.shop.address += "\nLine of the address".repeat(
              more,
            );
            a.texts.terms = text;
          }),
        );
      const long = (await pagesOf(terms(90, "")))
        .slice(0, 2)
        .map(pageText)
        .join();
      const end = long.match(/Line \d/g)!.length;
      const seen = new Set<number>();
      for (const n of [end - 3, end - 2, end - 1, end]) {
        const pages = await pagesOf(terms(n, "\n\n# HEADING\n\n- POINT"));
        const at = pages.findIndex((p) => pageText(p).includes("HEADING"));
        expect(pageText(pages[at]!), `${more}, ${n} lines before`).toContain(
          "POINT",
        );
        seen.add(at);
      }
      expect([...seen]).toEqual([1, 2]);
    }
  }, 30_000);
  // Its own limit: it draws many papers, one after the other.
  it("nor does a part's name: the terms begin under theirs", async () => {
    const on = new Set<number>();
    for (let more = 0; more < 12; more++) {
      const pages = await read(
        change((a) => (a.content.order.shop.address += "\nLine".repeat(more))),
      );
      const at = pages.findIndex((p) =>
        p.runs.some((r) => r.text === words.en.terms),
      );
      expect(pageText(pages[at]!), `${more} lines more`).toContain(
        "The rider of this example",
      );
      on.add(at);
    }
    expect([...on]).toEqual([0, 1]);
  }, 30_000);
  // Its own limit: it draws many papers, one after the other.
  it("the signature stays with its name, its date and its total", async () => {
    for (let n = 20; n < 60; n += 3) {
      const pages = await read(change((a) => (a.texts.terms = terms(n, ""))));
      const page = pages.find((p) => pageText(p).includes(words.en.signature))!;
      for (const part of ["Anna Berg", "1,000.00 THB", words.en.signature])
        has(pageText(page), part);
    }
  }, 30_000);
  it("lists in lists stand further in, their words under each other", async () => {
    const pages = await read(shortAgreement);
    const runs = pages.flatMap((p) => p.runs);
    const x = (text: string) => runs.find((r) => r.text.startsWith(text))!.x;
    expect(x("The scooter comes back")).toBeLessThan(x("with its two helmets"));
    expect(x("with its two helmets")).toBeLessThan(x("never without a smile"));
    expect(x("with the key")).toBe(x("with its two helmets"));
    // Bold in the middle: the next piece goes on where the last one ends.
    const [before, bold] = [
      runs.find((r) => r.text.startsWith("Fuel goes back"))!,
      runs.find((r) => r.text === "as it was")!,
    ];
    expect(bold.font).toBe("Sarabun-Bold");
    expect(bold.y).toBe(before.y);
    expect(bold.x).toBeCloseTo(before.x + before.width, 1);
  });
  it("a shop's address as long as a page still makes a paper", async () => {
    const pages = await read(
      change((a) => (a.content.order.shop.address = "Long road\n".repeat(80))),
    );
    expect(pages.length).toBeGreaterThan(1);
  });
});

describe("to sign by hand", () => {
  it("the same shop, rental, terms, ticks and question; says that nobody signed, on every page", async () => {
    const pages = await readOffer();
    const text = paperText(pages);
    for (const part of [
      "Rental agreement",
      "Order 1042",
      "Sample Scooters Co., Ltd.",
      "Honda Click 125",
      "1,000.00 THB",
      ...shortTexts.ticks,
      shortTexts.question!.ask,
      shortTexts.question!.yes,
      shortTexts.question!.no,
      "25 December 2026",
      "Terms, version 3",
    ])
      has(text, part);
    for (const block of termsLetters(shortTexts.terms)) has(text, block);
    for (const page of pages) has(pageText(page), pdfWords.en.notSigned);
    hasNot(text, pdfWords.en.onDevice);
  });
  it("lines to write on for the name, the details, the date and the signature; no customer's detail, even if the offer has it", async () => {
    const text = paperText(
      await readOffer({
        ...sampleOffer,
        customer: { name: "MARKED", phone: "MARKED" },
      }),
    );
    hasNot(text, "MARKED");
    // Name, nationality, phone, email, address; name again, date, signature.
    expect(text.match(/\.{40,}/g)).toHaveLength(8);
  });
  it("in the language the offer is in", async () => {
    const offer = structuredClone(sampleOffer);
    offer.terms.language = "th";
    offer.terms.texts = { en: shortTexts, th: longThaiAgreement.texts };
    const text = paperText(await readOffer(offer));
    has(text, "สัญญาเช่า");
    has(text, pdfWords.th.notSigned);
    hasNot(text, "Rental agreement");
  });
});

describe("what isn't a right agreement is no paper", () => {
  it.each([
    [
      "another drawing",
      (a: SignedAnswer) => void ((a as { drawing: number }).drawing = 3),
    ],
    [
      "another format of the terms",
      (a: SignedAnswer) =>
        void ((a.content.terms as { format: number }).format = 2),
    ],
    [
      "a field that isn't known",
      (a: SignedAnswer) =>
        void ((a.content.order as Record<string, unknown>).more = 1),
    ],
    [
      "a total missing",
      (a: SignedAnswer) =>
        void delete (a.content.order as Partial<typeof a.content.order>).total,
    ],
    [
      "no time zone",
      (a: SignedAnswer) => void (a.content.order.time_zone = "Nowhere/Land"),
    ],
    [
      "ticks other than the version's",
      (a: SignedAnswer) => void (a.content.ticks = ["MARKED"]),
    ],
  ])("%s: refused, and the error repeats nothing", async (_, edit) => {
    const error = await drawAgreement(
      change((a) => {
        a.details.name = "MARKED";
        edit(a);
      }),
      plain,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaperContentError);
    expect(String(error)).not.toContain("MARKED");
  });
});
