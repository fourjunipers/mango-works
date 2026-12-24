/**
 * The letters of an agreement: which can be printed (the list and the
 * papers' font held together), what is taken out, and what a paste becomes.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fileText, lettersInBoth, lettersOf } from "../../scripts/agreement-letters.mts";
import { inventedText, inventedThai } from "./invented-text";
import { cleanText, letterName, MARKS, pastedText, unprintable } from "./letters";
import { limits } from "../papers/content";
import { clean } from "../papers/thai";

const path = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const font = (weight: string) =>
  readFileSync(path(`../../assets/fonts/sarabun/Sarabun-${weight}.ttf`));

describe("the letters that can be printed", () => {
  it("the list is the papers' two font files', letter for letter: npm run agreement:letters writes it", () => {
    const written = readFileSync(path("./font-letters.ts"), "utf8").replace(/\r\n/g, "\n");
    expect(written).toBe(fileText(lettersInBoth(font("Regular"), font("Bold"))));
  });

  it("is read from the font rightly: every letter from space to ~, Thai, accents and signs; no Cyrillic, Chinese or emoji", () => {
    const letters = new Set(lettersOf(font("Regular")));
    for (let c = 0x20; c <= 0x7e; c++) expect(letters.has(c), String.fromCharCode(c)).toBe(true);
    for (let c = 0x0e01; c <= 0x0e5b; c++)
      expect(letters.has(c), c.toString(16)).toBe(c < 0x0e3b || c > 0x0e3e);
    for (const c of "ÀÿŁőŞžơỹ€฿¥£–·−×“”•") expect(letters.has(c.codePointAt(0)!), c).toBe(true);
    for (const c of "Ж山☎😀") expect(letters.has(c.codePointAt(0)!), c).toBe(false);
  });

  it("names each line with a letter that can't be printed, and each such letter once", () => {
    expect(unprintable("fine\nCall ☎ or ☎\n\n山 and Ж ฿100")).toEqual([
      { line: 2, letters: ["☎"] },
      { line: 4, letters: ["山", "Ж"] },
    ]);
    expect(unprintable("half of a pair: \ud83d")).toHaveLength(1);
    expect(unprintable(inventedText)).toEqual([]);
    expect(unprintable(inventedThai)).toEqual([]);
  });

  it("a letter nobody can see is named by its number", () => {
    expect(letterName("☎")).toBe("☎");
    expect(letterName("\uF0B7")).toBe("U+F0B7");
    expect(letterName("\uFFFC")).toBe("U+FFFC");
  });
});

/** Made-up strings of the letters cleanText() touches, the same at every run. */
function mixtures(): string[] {
  const pieces = [..."ก\u0E31\u0E34\u0E38\u0E3A\u0E47\u0E48\u0E49\u0E4C\u0E4D\u0E32\u0E33 e\u0301\u0323\u200B\u00AD\u202E\u2011-\u000B\u0085\r\n\t\u00A0\u2000"];
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  return Array.from({ length: 20_000 }, () =>
    Array.from({ length: 2 + next(7) }, () => pieces[next(pieces.length)]).join(""),
  );
}

describe("cleanText()", () => {
  it("takes out what is invisible, the signs that turn the writing direction among them", () => {
    expect(cleanText("฿\u202E001\u202C a\u200Bb\u00ADc\uFEFF\u2066d\u2069\u0000\u0007\uFE0F")).toBe(
      "฿001 abcd",
    );
  });
  it("one kind of line end, one kind of space, letters and accents together", () => {
    expect(cleanText("a\r\nb\rc\u2028d\u00A0e\tf\u3000g")).toBe("a\nb\nc\nd e f g");
    expect(cleanText("e\u0301")).toBe("é");
  });
  it("the rare line ends (Word's own among them) are line ends: no two words grow together", () => {
    expect(cleanText("a\u000Bb\u000Cc\u0085d\u2029e")).toBe("a\nb\nc\nd\ne");
  });
  it("several spaces are one, except at a line's start", () => {
    expect(cleanText("  a   b \u00A0 c\n    d  \u200B  e\t\tf")).toBe("  a b c\n    d e f");
  });
  it("the hyphen that never breaks is an ordinary one", () => {
    expect(cleanText("081\u2011234")).toBe("081-234");
  });
  it("Thai marks stand where they are drawn: a tone mark after its vowel, ำ in one piece with its tone before it", () => {
    expect(cleanText("ท\u0E48\u0E35 ส\u0E4C\u0E34 ก\u0E48\u0E47")).toBe("ท\u0E35\u0E48 ส\u0E34\u0E4C ก\u0E47\u0E48");
    expect(cleanText("น\u0E4D\u0E49\u0E32 ท\u0E4D\u0E32 น\u0E33\u0E49")).toBe("น\u0E49\u0E33 ท\u0E33 น\u0E49\u0E33");
  });
  it("an accent joins its letter when what stood between them is gone", () => {
    expect(cleanText("e\u200B\u0301")).toBe("é");
  });
  it("cleaning twice changes nothing, whatever is mixed", () => {
    for (const text of mixtures()) expect(cleanText(cleanText(text)), JSON.stringify(text)).toBe(cleanText(text));
  });
  it("the papers' own clean() finds nothing left to do: what is signed is what is printed", () => {
    for (const text of [...mixtures(), inventedText, inventedThai, "น\u0E4D\u0E49\u0E32 ท\u0E48\u0E35 น\u0E33\u0E49"])
      expect(clean(cleanText(text)), JSON.stringify(text)).toBe(cleanText(text));
    expect(MARKS).toBe(limits.marks);
  });
  it("leaves every ordinary letter and the spaces in front of a line", () => {
    const text = `  - **a** <script>alert("1")</script> &amp; 'x' \\n # 4.2 ก่อน`;
    expect(cleanText(text)).toBe(text);
    expect(cleanText(inventedText)).toBe(inventedText);
  });
});

describe("pastedText(): words, paragraphs and typed numbers stay", () => {
  it("numbers stay as they were typed, whatever stands between them and the words", () => {
    expect(pastedText("1.\tFuel\r\n4.2\tMirror\r\n\r\na)\tleft")).toBe(
      "1. Fuel\n4.2 Mirror\n\na) left",
    );
  });
  it("a bullet of Word, a web page or a PDF becomes the sign for a bullet", () => {
    for (const bullet of ["•\t", "· ", "▪\t", "● ", "\uF0B7\t", "o\t", "§\t"])
      expect(pastedText(`${bullet}Helmet`), bullet).toBe("- Helmet");
    expect(pastedText("\t•\tDeeper")).toBe("  - Deeper");
  });
  it("two tabs in front are two levels", () => {
    expect(pastedText("a\n\tb\n\t\tc\n\t\t•\td")).toBe("a\n  b\n    c\n    - d");
  });
  it("a tick, a cross or an empty box is no bullet, Word's symbol font too: it stays, and Save names it", () => {
    for (const sign of ["✓", "✔", "✗", "✘", "☑", "□", "☐", "\uF0FC", "\uF0FB", "\uF0A8", "\uF071"]) {
      expect(pastedText(`${sign}\tHelmet`), sign).toBe(`${sign} Helmet`);
      expect(unprintable(pastedText(`${sign} Helmet`)), sign).toEqual([{ line: 1, letters: [sign] }]);
    }
  });
  it("a table's row, two tabs or more after its number, keeps its cells apart", () => {
    expect(pastedText("Part\tNew\tUsed\n1.\tMirror\t500\t300\n•\tLever\t\t90\n2\tKey\t5")).toBe(
      "Part | New | Used\n1. Mirror | 500 | 300\n- Lever | | 90\n2 | Key | 5",
    );
    expect(pastedText("1.\tMirror\t500\nLever\t90\n\t\tDeep\tword")).toBe("1. Mirror 500\nLever 90\n    Deep word");
  });
  it("Word's line break inside a paragraph is a line end", () => {
    expect(pastedText("one\u000Btwo\u000B•\tthree")).toBe("one\ntwo\n- three");
  });
  it("a word that only looks like one stays", () => {
    for (const text of ["o sole mio", "3 · 4", "-5 degrees", "§ 5 of the law"])
      expect(pastedText(text)).toBe(text);
  });
  it("tags are letters", () => {
    expect(pastedText("<b>x</b><script>y</script>")).toBe("<b>x</b><script>y</script>");
  });
});
