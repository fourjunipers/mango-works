/**
 * The letters of the shop's agreement. A version can never be corrected, so
 * a letter the papers' font can't draw is refused before it is saved, and
 * nothing that can't be seen is kept: every text goes through cleanText()
 * when it is pasted and again when it is saved.
 *
 * **For the part that signs:** check the letters there again, with
 * unprintable() and overmarkedLine(). The database can't, and a text that
 * went round Settings would be signed and then not printed.
 */
import { fontLetters } from "./font-letters";
import { numberInFront } from "./terms";

/** The most marks (vowels, tone marks, accents) the papers print on one letter. */
export const MARKS = 4;

/**
 * One kind of line end (Word's break inside a paragraph is \v), one kind of
 * space, tabs left for a paste to read; what is invisible is gone, the signs
 * that turn the writing direction among them (฿100 would read as ฿001).
 */
const visible = (text: string): string =>
  text
    .replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, "\n")
    .replace(/\p{Zs}/gu, " ")
    .replace(/[^\P{Cc}\n\t]|\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/\u2011/g, "-");

/**
 * Letters and their marks in one order: accents joined to their letters, and
 * the three repairs of the papers' own clean() (lib/papers/thai.ts): a tone
 * mark or ์ typed before the vowel above or below its letter, ำ typed as its
 * two halves, a tone mark typed after ำ. One repair can make room for
 * another, so they go on until nothing moves.
 */
function joined(text: string): string {
  for (;;) {
    const next = text
      .normalize("NFC")
      .replace(/([\u0E48-\u0E4C]+)([\u0E31\u0E34-\u0E3A\u0E47]+)/g, "$2$1")
      .replace(/\u0E4D([\u0E48-\u0E4B]?)\u0E32/g, "$1\u0E33")
      .replace(/\u0E33([\u0E48-\u0E4B])/g, "$1\u0E33");
    if (next === text) return text;
    text = next;
  }
}

/**
 * The one text that the page shows, a version keeps, a signature is worked
 * out from and the PDF prints: cleaning it again, here or on the paper,
 * changes nothing. Several spaces are one, except at a line's start, where
 * they are its level. Every letter somebody can see stays.
 */
export function cleanText(text: string): string {
  return joined(visible(text).replace(/\t/g, " ").replace(/([^ \n]) {2,}/g, "$1 "));
}

/**
 * A detail a customer typed: cleaned as every text here, but several spaces
 * stay several, and a tab is one. The shop's record may hold two spaces, and
 * a name that is only signed again must not count as changed.
 */
export const cleanTyped = (text: string): string => joined(visible(text).replace(/\t/g, " "));

/**
 * A bullet at the start of a line: signs no word starts with, the bullets of
 * Word's symbol fonts, and Word's "o" and "§", which are bullets only with a
 * tab behind them. Never a tick, a cross or an empty box: those mean
 * something, so they stay, and Save names them.
 */
const BULLET =
  /^([ \t]*)(?:[•·‣◦▪▫●○■➢\uF0B7\uF0A7\uF0D8\uF076\uF06E\uF06C][ \t]+|[o§]\t[ \t]*)/u;

/** A pasted line: its level, its bullet, and a table's row with its cells apart. */
function pastedLine(typed: string): string {
  const line = typed.replace(BULLET, "$1- ").replace(/^\t+/, (tabs) => "  ".repeat(tabs.length));
  const start = (numberInFront.exec(line) ?? /^\s*(?:- )?/.exec(line)!)[0];
  const words = line.slice(start.length);
  const tabs = words.split("\t").length - 1;
  return start + (tabs >= 2 ? words.replace(/\t/g, " | ") : words);
}

/**
 * What a paste becomes: its words, its lines and its typed numbers. The
 * browser's plain text is asked for and nothing else, so colours, sizes,
 * pictures and links are gone already. A tab in front of a line is one
 * level, as two spaces are.
 */
export function pastedText(text: string): string {
  return cleanText(visible(text).split("\n").map(pastedLine).join("\n"));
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
