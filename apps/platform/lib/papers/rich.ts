/**
 * A line with bold in the middle, in lines that fit. The rules of a line's
 * end are thai.ts's: at a space or a break point, else between clusters.
 * A change of weight is no place to break.
 */
import type { Words } from "../agreement/terms";
import { BREAK, clusters, withBreakPoints } from "./thai";

export type MeasureWords = (text: string, bold: boolean) => number;

const LETTER = /[^]\p{M}*\u0E33?/gu;

/** Marks that stand first in a piece belong to the letter before it. */
function settled(words: Words): Words {
  const out: Words = [];
  for (const { text, bold } of words) {
    const marks = out.length > 0 ? /^\p{M}*/u.exec(text)![0] : "";
    if (marks) out[out.length - 1]!.text += marks;
    if (text.length > marks.length)
      out.push({ text: text.slice(marks.length), bold });
  }
  return out;
}

export function wrapWords(
  words: Words,
  width: number,
  measure: MeasureWords,
): Words[] {
  let text = "";
  const bold: boolean[] = [];
  /** Where a line may end: behind spaces, at break points, at the end. */
  const ends = new Set<number>();
  for (const word of settled(words))
    for (const unit of word.text.split("")) {
      if (unit === BREAK) {
        ends.add(text.length);
        continue;
      }
      if (unit !== " " && text.endsWith(" ")) ends.add(text.length);
      text += unit;
      bold.push(word.bold);
    }
  ends.add(text.length);

  const cut = (from: number, to: number): Words => {
    const pieces: Words = [];
    const end = from + text.slice(from, to).trimEnd().length;
    for (let at = from; at < end;) {
      let next = at + 1;
      while (next < end && bold[next] === bold[at]) next++;
      pieces.push({ text: text.slice(at, next), bold: bold[at]! });
      at = next;
    }
    return pieces;
  };
  const wide = (pieces: Words) =>
    pieces.reduce((sum, p) => sum + measure(p.text, p.bold), 0);
  const fits = (from: number, to: number) => wide(cut(from, to)) <= width;

  const lines: Words[] = [];
  let start = 0;
  let at = 0;
  const end = () => {
    lines.push(cut(start, at));
    start = at;
  };
  for (const stop of [...ends].sort((a, b) => a - b)) {
    if (!fits(start, stop)) {
      if (at > start) end();
      if (!fits(start, stop)) {
        // Wider than a whole line: part it between clusters.
        for (const cluster of clusters(text.slice(start, stop)))
          for (const part of fits(at, at + cluster.length)
            ? [cluster]
            : cluster.match(LETTER)!) {
            if (at > start && !fits(start, at + part.length)) end();
            at += part.length;
          }
      }
    }
    at = stop;
  }
  if (at > start || lines.length === 0) end();
  return lines;
}

/**
 * Break points between Thai words, over changes of weight too. Asked while
 * drawing, because a signed text is stored without them: the word list is
 * Node's, so another version of it may end a line elsewhere, never change a
 * letter. A text that has break points keeps its own.
 */
export function breakWords(words: Words): Words {
  const joined = words.map((w) => w.text).join("");
  if (joined.includes(BREAK) || !/[\u0E00-\u0E7F]{2}/.test(joined))
    return words;
  const broken = withBreakPoints(joined);
  let at = 0;
  return words.map(({ text, bold }) => {
    const from = at;
    for (let left = text.length; left > 0; at++)
      if (broken[at] !== BREAK) left--;
    if (broken[at] === BREAK) at++;
    return { text: broken.slice(from, at), bold };
  });
}
