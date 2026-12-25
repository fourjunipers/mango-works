/**
 * The signs of an agreement's text, FORMAT 1 (agreement_versions.format):
 *
 *   # Fuel                     a heading
 *   an empty line              a new paragraph
 *   - text                     a bullet
 *   1. text  4.2 text  a) text a numbered line, its number shown as typed
 *   two spaces in front        one level deeper, three levels in all
 *   **text**                   bold, inside one line
 *
 * A plain line directly under a bullet or a numbered line belongs to it,
 * however far it is moved in, until an empty line. Two stars begin bold only
 * in front of a letter, a digit, a currency's sign, a quote or an opening
 * bracket, and never behind a digit; they end it never directly behind an
 * opening bracket: "500 (**)" and "500**" mark a footnote
 * and keep their stars.
 *
 * Anything else is letters. Nothing is ever read as HTML: whoever shows a
 * text builds its headings and lists from these blocks and puts the letters
 * in as letters.
 *
 * **What format 1 reads never changes**: a customer's signed page is drawn
 * from it for years. Another reading is another format, with its own reader.
 */
export type Words = { text: string; bold: boolean }[];

export type Block =
  | { kind: "heading"; words: Words }
  | { kind: "paragraph"; level: number; lines: Words[] }
  /** `mark`: the number as typed, or null for a bullet. */
  | { kind: "item"; level: number; mark: string | null; lines: Words[] };

const LEVELS = 3;
const HEADING = /^#\s+(\S.*)$/;
const BULLET = /^-\s+(\S.*)$/;
/** 1. 1) 4.2 4.2.1. a) a. ก) iv. and the Thai digits. */
const MARK =
  /(?:[\d๐-๙]{1,3}(?:\.[\d๐-๙]{1,3})+[.)]?|[\d๐-๙]{1,3}[.)]|[a-zก-ฮ][.)]|[ivx]{2,5}[.)])/i;
const NUMBER = new RegExp(`^(${MARK.source})\\s+(\\S.*)$`, "i");
/** A numbered line as far as its words: for a paste (letters.ts). */
export const numberInFront = new RegExp(`^ *${MARK.source}[ \\t]+`, "i");
const BOLD = /(?<!\p{Nd})\*\*(?=[\p{L}\p{Nd}\p{Sc}"'\p{Pi}\p{Ps}])(.*?[^\s*\p{Ps}])\*\*/gu;

function wordsOf(line: string): Words {
  const words: Words = [];
  let at = 0;
  for (const match of line.matchAll(BOLD)) {
    if (match.index > at) words.push({ text: line.slice(at, match.index), bold: false });
    words.push({ text: match[1]!, bold: true });
    at = match.index + match[0].length;
  }
  if (at < line.length) words.push({ text: line.slice(at), bold: false });
  return words;
}

export function readTerms(text: string): Block[] {
  const blocks: Block[] = [];
  /** What a plain line goes on with: the point or the paragraph above it. */
  let open = null as Exclude<Block, { kind: "heading" }> | null;
  for (const typed of text.split("\n")) {
    const line = typed.trim();
    const spaces = typed.length - typed.trimStart().length;
    const level = Math.min(Math.floor(spaces / 2), LEVELS - 1);
    const heading = HEADING.exec(line);
    const bullet = BULLET.exec(line);
    const number = NUMBER.exec(line);
    if (line !== "" && !heading && !bullet && !number) {
      if (open && (open.kind === "item" || open.level === level)) open.lines.push(wordsOf(line));
      else blocks.push((open = { kind: "paragraph", level, lines: [wordsOf(line)] }));
      continue;
    }
    open = null;
    if (heading) blocks.push({ kind: "heading", words: wordsOf(heading[1]!) });
    else if (bullet)
      blocks.push((open = { kind: "item", level, mark: null, lines: [wordsOf(bullet[1]!)] }));
    else if (number)
      blocks.push((open = { kind: "item", level, mark: number[1]!, lines: [wordsOf(number[2]!)] }));
  }
  return blocks;
}
