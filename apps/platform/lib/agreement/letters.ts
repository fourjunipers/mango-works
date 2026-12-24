/**
 * The letters of the shop's agreement. A version can never be corrected, so
 * a letter the papers' font can't draw is refused before it is saved, and
 * nothing that can't be seen is kept: every text goes through cleanText()
 * when it is pasted and again when it is saved.
 */
import { fontLetters } from "./font-letters";

/** The most marks (vowels, tone marks, accents) the papers print on one letter. */
export const MARKS = 4;

/**
 * One kind of line end and one kind of space; what is invisible is gone,
 * the signs that turn the writing direction among them (฿100 would read as
 * ฿001). Every letter somebody can see stays.
 */
export function cleanText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(/[\t\p{Zs}]/gu, " ")
    .replace(/[^\P{Cc}\n]|\p{Default_Ignorable_Code_Point}/gu, "");
}

/**
 * A bullet at the start of a line: signs no word starts with, a letter of a
 * bullet font (Word's Symbol and Wingdings), and Word's "o" and "§", which
 * are bullets only with a tab behind them.
 */
const BULLET = /^([ \t]*)(?:[•·‣◦▪▫●○■□➢✓\uE000-\uF8FF][ \t\u00A0]+|[o§]\t[ \t\u00A0]*)/gmu;

/**
 * What a paste becomes: its words, its lines and its typed numbers. The
 * browser's plain text is asked for and nothing else, so colours, sizes,
 * pictures and links are gone already. A tab in front of a line is one
 * level, as two spaces are.
 */
export function pastedText(text: string): string {
  return cleanText(
    text
      .replace(/\r\n?/g, "\n")
      .replace(BULLET, "$1- ")
      .replace(/^\t+/gm, (tabs) => "  ".repeat(tabs.length)),
  );
}

const printable = (letter: string): boolean => {
  const code = letter.codePointAt(0)!;
  let low = 0;
  let high = fontLetters.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const [from, to] = fontLetters[middle]!;
    if (code < from) high = middle - 1;
    else if (code > to) low = middle + 1;
    else return true;
  }
  return false;
};

export type UnprintableLine = { line: number; letters: string[] };

/** Each line with letters that can't be printed, counted from 1. */
export function unprintable(text: string): UnprintableLine[] {
  return text.split("\n").flatMap((line, i) => {
    const letters = [...new Set(line)].filter((letter) => !printable(letter));
    return letters.length > 0 ? [{ line: i + 1, letters }] : [];
  });
}

/** The first line with more marks on one letter than are printed, or null. */
export function overmarkedLine(text: string): number | null {
  const tooMany = new RegExp(`\\p{M}{${MARKS + 1}}`, "u");
  const at = text.split("\n").findIndex((line) => tooMany.test(line));
  return at < 0 ? null : at + 1;
}

/** A letter as a message shows it: itself, or its number if nothing would be seen. */
export function letterName(letter: string): string {
  if (/^[\p{L}\p{N}\p{P}\p{S}]$/u.test(letter) && letter !== "\uFFFC") return letter;
  return `U+${letter.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
}
