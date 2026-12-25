/** A line with bold in the middle: where it breaks, and that no letter is lost. */
import { describe, expect, it } from "vitest";
import type { Words } from "../agreement/terms";
import { breakWords, wrapWords } from "./rich";
import { BREAK, clusters } from "./thai";

/** Every letter 1 wide, a bold one 2; marks have no width. */
const measure = (text: string, bold: boolean) =>
  [...text.replace(/\p{M}/gu, "")].length * (bold ? 2 : 1);
const w = (text: string): Words =>
  text
    .split("*")
    .map((part, i) => ({ text: part, bold: i % 2 === 1 }))
    .filter((p) => p.text !== "");
const show = (lines: Words[]) =>
  lines.map((l) => l.map((p) => (p.bold ? `*${p.text}*` : p.text)).join(""));
const plain = (lines: Words[]) =>
  lines.map((l) => l.map((p) => p.text).join(""));

describe("a line with bold in the middle", () => {
  it("breaks at spaces, and counts bold letters as wide as they are", () => {
    expect(show(wrapWords(w("one *two* three"), 10, measure))).toEqual([
      "one *two*",
      "three",
    ]);
    expect(show(wrapWords(w("one two three"), 13, measure))).toEqual([
      "one two three",
    ]);
    expect(show(wrapWords(w("one *two* three"), 13, measure))).toEqual([
      "one *two*",
      "three",
    ]);
  });
  it("a word that is bold in its middle isn't parted there", () => {
    expect(show(wrapWords(w("aa bb*cc*dd ee"), 8, measure))).toEqual([
      "aa",
      "bb*cc*dd",
      "ee",
    ]);
  });
  it("bold that goes on over a line's end stays bold", () => {
    expect(show(wrapWords(w("a *bb cc dd* e"), 6, measure))).toEqual([
      "a *bb*",
      "*cc*",
      "*dd* e",
    ]);
  });
  it("a word wider than a line is parted between clusters, never inside one", () => {
    const text = "ที่นี่น้ำผู้เช่า";
    const lines = plain(wrapWords([{ text, bold: true }], 6, measure));
    expect(lines.join("")).toBe(text);
    const ends = new Set<number>();
    let at = 0;
    for (const c of clusters(text)) ends.add((at += c.length));
    at = 0;
    for (const line of lines) expect(ends.has((at += line.length))).toBe(true);
    expect(lines.length).toBeGreaterThan(2);
  });
  it("Thai breaks between its words, across a change of weight too; the break points aren't printed", () => {
    const words = breakWords(w("ผู้เช่าคืนรถ*ตรงเวลา*เสมอ"));
    expect(words.map((p) => p.text).join("")).toContain(BREAK);
    const lines = wrapWords(words, 9, measure);
    expect(plain(lines).join("")).toBe("ผู้เช่าคืนรถตรงเวลาเสมอ");
    expect(plain(lines).join("")).not.toContain(BREAK);
    expect(
      lines
        .flat()
        .filter((p) => p.bold)
        .map((p) => p.text)
        .join(""),
    ).toBe("ตรงเวลา");
    // Between words, so far as each fits: none of these is cut.
    for (const word of ["ผู้เช่า", "คืน", "ตรง", "เสมอ"])
      expect(
        plain(lines).some((l) => l.includes(word)),
        word,
      ).toBe(true);
  });
  it("break points that are there already are kept as they are", () => {
    const words = [{ text: `คืน${BREAK}รถตรงเวลา`, bold: false }];
    expect(breakWords(words)).toEqual(words);
  });
  it("a mark that stands behind the change of weight goes to its letter", () => {
    expect(
      wrapWords(
        [
          { text: "ก", bold: true },
          { text: "่า", bold: false },
        ],
        9,
        measure,
      ),
    ).toEqual([
      [
        { text: "ก่", bold: true },
        { text: "า", bold: false },
      ],
    ]);
  });
  it("no words are one empty line", () => {
    expect(wrapWords([], 9, measure)).toEqual([[]]);
  });
});
