/** The signs of an agreement's text, format 1: letters in, blocks out. */
import { describe, expect, it } from "vitest";
import { inventedText } from "./invented-text";
import { readTerms, type Block } from "./terms";

const text = (inline: { text: string }[]) => inline.map((i) => i.text).join("");
/** Blocks in short: "h Fuel", "p1 a / b", "i2 a) left". */
const short = (blocks: Block[]) =>
  blocks.map((b) =>
    b.kind === "heading"
      ? `h ${text(b.words)}`
      : b.kind === "item"
        ? `i${b.level} ${b.mark ?? "•"} ${text(b.words)}`
        : `p${b.level} ${b.lines.map(text).join(" / ")}`,
  );

describe("readTerms()", () => {
  it("headings, paragraphs with their line ends, bullets and numbers as typed", () => {
    expect(
      short(
        readTerms(
          "# Article 3: Fuel\nFull out.\nFull back.\n\nNew.\n- one\n1. first\n4.2 second\n4.2.1. third\na) left\nก) ซ้าย\niv. four\n๑. หนึ่ง",
        ),
      ),
    ).toEqual([
      "h Article 3: Fuel",
      "p0 Full out. / Full back.",
      "p0 New.",
      "i0 • one",
      "i0 1. first",
      "i0 4.2 second",
      "i0 4.2.1. third",
      "i0 a) left",
      "i0 ก) ซ้าย",
      "i0 iv. four",
      "i0 ๑. หนึ่ง",
    ]);
  });

  it("two spaces in front are one level, three levels in all", () => {
    expect(short(readTerms("- a\n  - b\n    - c\n      - d\n   text"))).toEqual([
      "i0 • a",
      "i1 • b",
      "i2 • c",
      "i2 • d",
      "p1 text",
    ]);
  });

  it("the numbers are never counted: a wrong one stays", () => {
    expect(short(readTerms("3. a\n1. b\n1. c"))).toEqual(["i0 3. a", "i0 1. b", "i0 1. c"]);
  });

  it("bold inside a line only; a lone sign stays a letter", () => {
    expect(readTerms("a **b c** d **e**")).toEqual([
      {
        kind: "paragraph",
        level: 0,
        lines: [
          [
            { text: "a ", bold: false },
            { text: "b c", bold: true },
            { text: " d ", bold: false },
            { text: "e", bold: true },
          ],
        ],
      },
    ]);
    for (const line of ["2 ** 3", "**open", "****", "** a **", "#", "#x", "-", "-5", "30 days", "e.g. this"])
      expect(readTerms(line), line).toEqual([
        { kind: "paragraph", level: 0, lines: [[{ text: line, bold: false }]] },
      ]);
  });

  it("nothing is read as HTML: tags are the letters they are", () => {
    const tags = `<script>alert("1")</script><b>x</b> &lt;`;
    expect(short(readTerms(tags))).toEqual([`p0 ${tags}`]);
  });

  it("no word is lost: the invented agreement of about 1,500 words comes back whole", () => {
    const words = (s: string) => s.replace(/\*\*|^ *(#|-) /gm, "").split(/\s+/).filter(Boolean);
    const blocks = readTerms(inventedText);
    const back = blocks
      .map((b) =>
        b.kind === "paragraph"
          ? b.lines.map(text).join(" ")
          : `${b.kind === "item" ? (b.mark ?? "") : ""} ${text(b.words)}`,
      )
      .join(" ");
    expect(words(back)).toEqual(words(inventedText));
    expect(words(inventedText).length).toBeGreaterThan(1300);
    expect(words(inventedText).length).toBeLessThan(1900);
    expect(blocks.filter((b) => b.kind === "heading")).toHaveLength(11);
    expect(new Set(blocks.map((b) => (b.kind === "item" ? b.level : 0)))).toEqual(new Set([0, 1, 2]));
  });
});
