import "server-only";
/**
 * The two texts a shop writes for its papers, measured **before they are
 * saved** with the very code that draws them (sheet.ts, and the newest
 * version's own place for "How to pay"). For Settings, Documents, which says
 * what is wrong, and for whoever writes them to the database: a paper with a
 * text that can't be drawn already has its number, and could never be
 * printed. shop-texts.test.ts holds this answer to the drawing's.
 */
import { limits } from "./content";
import { unprintable } from "./fonts";
import { FEW_LINES, Sheet } from "./sheet";
import { LATEST_TEMPLATE, templates } from "./templates/index";
import { textProblem } from "./thai";

export type ShopTexts = {
  /** The last lines of every paper; null for none. */
  footer: string | null;
  /** On an invoice; null for none. */
  how_to_pay: string | null;
};

export type ShopTextProblem = { field: keyof ShopTexts } & (
  | { problem: "empty" }
  /** `most` letters. */
  | { problem: "too_long"; most: number }
  /** `most` printed lines, blank ones not counted. */
  | { problem: "too_many_lines"; most: number }
  /** More marks on one letter than a letter carries. */
  | { problem: "marks" }
  /** Letters the papers' font hasn't. */
  | { problem: "unprintable"; characters: string[] }
);

/** What is wrong with each text; empty if both can be printed. */
export function shopTextProblems(texts: ShopTexts): ShopTextProblem[] {
  const sheet = new Sheet({
    compress: false,
    title: "",
    language: "en",
    date: "2026-01-01",
    footer: null,
  });
  const lines = {
    footer: (text: string) => sheet.footerLines(text),
    how_to_pay: (text: string) =>
      templates[LATEST_TEMPLATE]!.howToPayLines(sheet, text),
  };
  return (["footer", "how_to_pay"] as const).flatMap(
    (field): ShopTextProblem[] => {
      const text = texts[field];
      if (text === null) return [];
      const wrong = textProblem(text, limits[field])?.code;
      if (wrong === "too_long")
        return [{ field, problem: wrong, most: limits[field] }];
      if (wrong) return [{ field, problem: wrong }];
      const characters = unprintable(text);
      if (characters.length > 0)
        return [{ field, problem: "unprintable", characters }];
      return lines[field](text).length > FEW_LINES
        ? [{ field, problem: "too_many_lines", most: FEW_LINES }]
        : [];
    },
  );
}
