/**
 * Writes lib/agreement/font-letters.ts: the letters both weights of the
 * papers' font hold, read from the font files' own table of letters.
 *
 *   npm run agreement:letters -w @mango/platform
 *
 * lib/agreement/letters.test.ts fails when the list and the files differ.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The code points a TrueType font has a drawing for (its `cmap`), in order. */
export function lettersOf(font: Buffer): number[] {
  const tables = font.readUInt16BE(4);
  let cmap = -1;
  for (let i = 0; i < tables; i++)
    if (font.toString("latin1", 12 + i * 16, 16 + i * 16) === "cmap")
      cmap = font.readUInt32BE(12 + i * 16 + 8);
  if (cmap < 0) throw new Error("The font has no table of letters");
  const found = new Set<number>();
  let read = 0;
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const platform = font.readUInt16BE(cmap + 4 + i * 8);
    const encoding = font.readUInt16BE(cmap + 6 + i * 8);
    // Unicode's tables only: Unicode (0) and Windows (3, 1 and 10).
    if (platform !== 0 && !(platform === 3 && (encoding === 1 || encoding === 10))) continue;
    const at = cmap + font.readUInt32BE(cmap + 8 + i * 8);
    const format = font.readUInt16BE(at);
    if (format === 4) {
      read++;
      const twice = font.readUInt16BE(at + 6);
      const ends = at + 14;
      const starts = ends + twice + 2;
      const deltas = starts + twice;
      const offsets = deltas + twice;
      for (let s = 0; s < twice; s += 2) {
        const end = font.readUInt16BE(ends + s);
        const start = font.readUInt16BE(starts + s);
        const delta = font.readUInt16BE(deltas + s);
        const offset = font.readUInt16BE(offsets + s);
        for (let c = start; c <= end && c < 0xffff; c++) {
          let glyph = offset === 0 ? c : font.readUInt16BE(offsets + s + offset + (c - start) * 2);
          if (offset === 0 || glyph !== 0) glyph = (glyph + delta) & 0xffff;
          if (glyph !== 0) found.add(c);
        }
      }
    } else if (format === 12) {
      read++;
      for (let g = 0; g < font.readUInt32BE(at + 12); g++) {
        const group = at + 16 + g * 12;
        const start = font.readUInt32BE(group);
        for (let c = start; c <= font.readUInt32BE(group + 4); c++)
          if (font.readUInt32BE(group + 8) + c - start !== 0) found.add(c);
      }
    }
  }
  if (read === 0) throw new Error("The font's table of letters is in no form this script reads");
  return [...found].sort((a, b) => a - b);
}

/** What both weights hold: a text can be printed in either. */
export function lettersInBoth(regular: Buffer, bold: Buffer): number[] {
  const other = new Set(lettersOf(bold));
  return lettersOf(regular).filter((c) => other.has(c));
}

/** font-letters.ts for these letters, as runs from one to another. */
export function fileText(letters: number[]): string {
  const runs: [number, number][] = [];
  for (const c of letters) {
    const last = runs.at(-1);
    if (last && last[1] === c - 1) last[1] = c;
    else runs.push([c, c]);
  }
  const hex = (c: number) => `0x${c.toString(16).padStart(4, "0")}`;
  return `/**
 * Written by scripts/agreement-letters.mts from the papers' font files
 * (assets/fonts/sarabun). Never edit it by hand. ${letters.length} letters, in runs
 * from the first to the last.
 */
export const fontLetters: readonly (readonly [number, number])[] = [
${runs.map(([a, b]) => `  [${hex(a)}, ${hex(b)}],`).join("\n")}
];
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = (name: string) => fileURLToPath(new URL(name, import.meta.url));
  const font = (weight: string) =>
    readFileSync(path(`../assets/fonts/sarabun/Sarabun-${weight}.ttf`));
  const letters = lettersInBoth(font("Regular"), font("Bold"));
  writeFileSync(path("../lib/agreement/font-letters.ts"), fileText(letters));
  console.log(`${letters.length} letters written`);
}
