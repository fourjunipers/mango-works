/**
 * The letters of an agreement: which can be printed (the list and the
 * papers' font held together), what is taken out, and what a paste becomes.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fileText, lettersInBoth, lettersOf } from "../../scripts/agreement-letters.mts";
import { inventedText, inventedThai } from "./invented-text";
import { cleanText, letterName, pastedText, unprintable } from "./letters";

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
  it("a word that only looks like one stays", () => {
    for (const text of ["o sole mio", "3 · 4", "-5 degrees", "§ 5 of the law"])
      expect(pastedText(text)).toBe(text);
  });
  it("tags are letters", () => {
    expect(pastedText("<b>x</b><script>y</script>")).toBe("<b>x</b><script>y</script>");
  });
});
