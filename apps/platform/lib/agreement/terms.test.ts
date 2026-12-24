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
        ? `i${b.level} ${b.mark ?? "•"} ${b.lines.map(text).join(" / ")}`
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
    expect(short(readTerms("- a\n  - b\n    - c\n      - d\n\n   text"))).toEqual([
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

  it("a plain line directly under a point belongs to it, however far it is moved in, until an empty line", () => {
    expect(
      short(readTerms("1. The renter\npays.\n    In cash.\n\nNew.\n  - b\nmore\n# H\nunder it\n\n  a) c\n\n  after")),
    ).toEqual([
      "i0 1. The renter / pays. / In cash.",
      "p0 New.",
      "i1 • b / more",
      "h H",
      "p0 under it",
      "i1 a) c",
      "p1 after",
    ]);
  });

  it("a paragraph has its own level: a line at another level begins a new one", () => {
    expect(short(readTerms("a\n  b\n  c\n    d\n\n      e"))).toEqual(["p0 a", "p1 b / c", "p2 d", "p2 e"]);
  });

  it("capital letters are numbers too", () => {
    expect(short(readTerms("A. one\nB) two\nIV. four\nXII) twelve"))).toEqual([
      "i0 A. one",
      "i0 B) two",
      "i0 IV. four",
      "i0 XII) twelve",
    ]);
  });

  it("stars that mark a footnote stay: behind a number, or with no word after them", () => {
    for (const line of [
      "Mirror 500 (**), lever 300 (**)",
      "500**/900**",
      "500**a**",
      "๕๐๐**ก**",
      "(**) without tax, (**) again",
      "**, or **",
      "**- a**",
    ])
      expect(readTerms(line), line).toEqual([
        { kind: "paragraph", level: 0, lines: [[{ text: line, bold: false }]] },
      ]);
  });

  it("bold never ends directly behind an opening bracket: a footnote's stars inside it stay", () => {
    expect(readTerms("**Damage 500 (**)**")).toEqual([
      { kind: "paragraph", level: 0, lines: [[{ text: "Damage 500 (**)", bold: true }]] },
    ]);
    const open = "**Only scooters. See 500 (**)";
    expect(readTerms(open)).toEqual([
      { kind: "paragraph", level: 0, lines: [[{ text: open, bold: false }]] },
    ]);
  });

  it("bold begins with a letter, a digit, a currency's sign, a quote or an opening bracket", () => {
    for (const word of ["word", "คำ", "เงิน", "500", "๕๐๐", "฿500", "$5", '"so"', "“so”", "'so'", "«so»", "(so)", "[so]"])
      expect(readTerms(`(**${word}**)`), word).toEqual([
        {
          kind: "paragraph",
          level: 0,
          lines: [[{ text: "(", bold: false }, { text: word, bold: true }, { text: ")", bold: false }]],
        },
      ]);
    expect(readTerms("500**, **b**")).toEqual([
      { kind: "paragraph", level: 0, lines: [[{ text: "500**, ", bold: false }, { text: "b", bold: true }]] },
    ]);
  });

  it("no word and no sign is lost: the invented agreement of about 1,500 words comes back whole, stars too", () => {
    const words = (s: string) => s.split(/\s+/).filter(Boolean);
    const typed = (inline: { text: string; bold: boolean }[]) =>
      inline.map((i) => (i.bold ? `**${i.text}**` : i.text)).join("");
    const blocks = readTerms(inventedText);
    const back = blocks
      .map((b) =>
        b.kind === "heading"
          ? `# ${typed(b.words)}`
          : `${b.kind === "item" ? (b.mark ?? "-") : ""} ${b.lines.map(typed).join("\n")}`,
      )
      .join("\n");
    expect(words(back)).toEqual(words(inventedText));
    expect(inventedText).toContain("(**)");
    expect(words(inventedText).length).toBeGreaterThan(1300);
    expect(words(inventedText).length).toBeLessThan(1900);
    expect(blocks.filter((b) => b.kind === "heading")).toHaveLength(11);
    expect(new Set(blocks.map((b) => (b.kind === "item" ? b.level : 0)))).toEqual(new Set([0, 1, 2]));
  });
});
