/**
 * Thai text on paper: which letters belong together, where a line may end,
 * and typing slips that would set a mark in the wrong place.
 *
 * Thai puts no space between words, and its vowels and tone marks stand
 * above, below, before and after the letter they belong to. A line may end
 * at a space or at a break point; a word too long for a line is parted
 * between clusters, never inside one.
 *
 * Shared by every version of the papers: see the rule in sheet.ts.
 */

import { limits } from "./content";

/** A break point: a line may end here, and nothing is printed. */
export const BREAK = "\u200B";

/** Vowels written before their letter: เ แ โ ใ ไ. */
const LEADS = /[\u0E40-\u0E44]/;
/** What follows the letter it belongs to: ะ า ำ ๅ ๆ ฯ, vowels and tone marks. */
const FOLLOWS = /[\u0E2F-\u0E3A\u0E45-\u0E4E\p{M}]/u;
const OPENS = /[([{“‘"«]/;
const CLOSES = /[)\]}”’»,.;:!?%]/;
/** A letter silenced by ์, with a vowel of its own perhaps: ต์, ธิ์. */
const SILENCED = /^[\u0E01-\u0E2E][\u0E34-\u0E3A]?\u0E4C/;

/** A letter with the marks above and below it, ำ too: never parted. */
const LETTER = /[^]\p{M}*\u0E33?/gu;

/** The pieces a line is parted into, if it can be. */
export function clusters(text: string): string[] {
  const parts: string[] = [];
  let open = true;
  for (let i = 0; i < text.length;) {
    const c = String.fromCodePoint(text.codePointAt(i)!);
    const joins =
      open ||
      FOLLOWS.test(c) ||
      CLOSES.test(c) ||
      SILENCED.test(text.slice(i, i + 3));
    if (joins && parts.length > 0) parts[parts.length - 1] += c;
    else parts.push(c);
    open = LEADS.test(c) || OPENS.test(c);
    i += c.length;
  }
  return parts;
}

/**
 * Text as it is drawn. The letters stay what they are; only what would be
 * drawn in the wrong place or as an empty box is put right: a tone mark or
 * ์ typed before the vowel above or below its letter (ท ่ ี; ็ stands in the
 * vowel's place, so it is moved like one), a tone mark typed after ำ, ำ typed
 * as its two halves, invisible characters, odd spaces.
 */
export function clean(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(/[\t\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ")
    .replace(
      /[\u00AD\u200C\u200D\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g,
      "",
    )
    .replace(/([\u0E48-\u0E4C]+)([\u0E31\u0E34-\u0E3A\u0E47]+)/g, "$2$1")
    .replace(/\u0E4D([\u0E48-\u0E4B]?)\u0E32/g, "$1\u0E33")
    .replace(/\u0E33([\u0E48-\u0E4B])/g, "$1\u0E33");
}

/** What is wrong with a text that is to be printed; null if nothing is. */
export function textProblem(
  value: string,
  most: number,
): { code: "too_long" | "empty" | "marks"; message: string } | null {
  if (value.length > most)
    return { code: "too_long", message: `longer than ${most}` };
  const shown = clean(value);
  if (shown.replace(/[\s\u200B\p{M}\p{Cc}]+/gu, "") === "")
    return { code: "empty", message: "empty" };
  if (new RegExp(`\\p{M}{${limits.marks + 1}}`, "u").test(shown))
    return { code: "marks", message: "too many marks on one letter" };
  return null;
}

/** The width of a piece of text on one line. */
export type Measure = (text: string) => number;

/**
 * Text in lines no wider than `width`. Every letter comes back: only the
 * spaces at a line's end and the break points are gone. A word too wide for
 * a line is parted between clusters, and a cluster too wide for one (a row
 * of dots, "!!!!") between its letters.
 */
export function wrapText(
  text: string,
  width: number,
  measure: Measure,
): string[] {
  return text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let line = "";
    const fits = (more: string) => measure((line + more).trimEnd()) <= width;
    const end = () => {
      lines.push(line.trimEnd());
      line = "";
    };
    // Each piece with the spaces after it; break points end a piece too.
    for (const piece of paragraph.match(/[^ \u200B]*[ \u200B]*/g) ?? []) {
      const word = piece.replaceAll(BREAK, "");
      if (word === "") continue;
      if (fits(word)) {
        line += word;
        continue;
      }
      if (line !== "") end();
      if (fits(word)) {
        line = word;
        continue;
      }
      // Wider than a whole line: part it between clusters.
      for (const cluster of clusters(word))
        for (const part of measure(cluster.trimEnd()) <= width
          ? [cluster]
          : (cluster.match(LETTER) ?? [])) {
          if (line !== "" && !fits(part)) end();
          line += part;
        }
    }
    if (line !== "" || lines.length === 0) end();
    return lines;
  });
}

/**
 * Long Thai text with a break point between words, for the agreement's
 * terms. **Called once, when the paper is issued, and frozen with it**: the
 * word list is Node's and changes with its version, so drawing never asks it.
 */
export function withBreakPoints(text: string): string {
  const plain = text.replaceAll(BREAK, "");
  const ends = new Set<number>();
  let at = 0;
  for (const cluster of clusters(plain)) ends.add((at += cluster.length));
  const words = new Intl.Segmenter("th", { granularity: "word" });
  let out = "";
  at = 0;
  for (const { segment } of words.segment(plain)) {
    out += segment;
    at += segment.length;
    const between =
      /[\u0E00-\u0E7F]$/.test(segment) &&
      /[\u0E00-\u0E7F]/.test(plain[at] ?? "");
    if (between && ends.has(at)) out += BREAK;
  }
  return out;
}
