/**
 * The shop's own texts are measured before they are saved: the answer must
 * be the drawing's own, or every paper with that text could never be printed.
 */
import { expect, it, describe } from "vitest";
import { limits } from "./content";
import { drawPaper } from "./draw";
import { sample } from "./samples";
import { shopTextProblems, type ShopTexts } from "./shop-texts";

const none: ShopTexts = { footer: null, how_to_pay: null };
const fields = ["footer", "how_to_pay"] as const;

/** What the drawing says, in the function's words. */
async function drawn(field: (typeof fields)[number], text: string) {
  const paper = structuredClone(sample("13-invoice").paper);
  Object.assign(paper.content.seller, none, { [field]: text });
  try {
    await drawPaper(paper, { test: true, copy: false });
    return [];
  } catch (error) {
    const e = error as Error & {
      problems?: string[];
      field?: string;
      characters?: string[];
    };
    if (e.name === "UnprintableTextError") {
      expect(e.field).toBe(`seller.${field}`);
      return [{ field, problem: "unprintable", characters: e.characters }];
    }
    expect(e.name).toBe("PaperContentError");
    const words: Record<string, object> = {
      empty: { problem: "empty" },
      "more than three lines": { problem: "too_many_lines", most: 3 },
      "too many marks on one letter": { problem: "marks" },
      [`longer than ${limits[field]}`]: {
        problem: "too_long",
        most: limits[field],
      },
    };
    return e.problems!.map((p) => {
      const [at, what] = p.split(": ");
      expect(at).toBe(`content.seller.${field}`);
      return { field, ...words[what!] };
    });
  }
}

describe("a shop's own text, measured before it is saved", () => {
  it("nothing written is nothing wrong", () => {
    expect(shopTextProblems(none)).toEqual([]);
  });
  it("names each wrong text", () => {
    expect(
      shopTextProblems({ footer: "a\nb\nc\nd", how_to_pay: "銀行 KBank" }),
    ).toEqual([
      { field: "footer", problem: "too_many_lines", most: 3 },
      { field: "how_to_pay", problem: "unprintable", characters: ["銀", "行"] },
    ]);
  });
  it.each(fields)(
    "%s: the drawing gives the same answer",
    async (field) => {
      let state = 42;
      const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
      const words =
        "KBank 000-0-00000-0, บริษัท มะม่วงทดสอบ จำกัด ชำระเงินภายในวันครบกำหนด Thank you PromptPay ................ WWWWWWWW iiii".split(
          " ",
        );
      const texts = [
        " ",
        "\u200B\n",
        "a\n\n\nb\n \nc",
        "\n\na\nb\nc\n\n",
        "a\nb\nc\nd",
        "x".repeat(limits[field] + 1),
        "Ж",
        `a${"\u0301".repeat(9)}`,
      ];
      // Around the length where three lines are full.
      for (let i = 0; i < 40; i++) {
        let text = "";
        const length = Math.min(limits[field], 100 + next(260));
        while (text.length < length)
          text +=
            words[next(words.length)]! + ["", " ", " ", " ", "\n"][next(5)]!;
        texts.push(text.slice(0, limits[field]));
      }
      const answers: number[] = [];
      for (const text of texts) {
        const measured = shopTextProblems({ ...none, [field]: text });
        expect(measured, JSON.stringify(text)).toEqual(
          await drawn(field, text),
        );
        answers.push(measured.length);
      }
      // Both answers came up among the made-up ones.
      expect(new Set(answers.slice(8)).size).toBe(2);
    },
    30_000,
  );
});
