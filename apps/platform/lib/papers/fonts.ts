/**
 * Sarabun regular and bold (SIL Open Font License, assets/fonts/sarabun/
 * OFL.txt), from github.com/cadsondemak/Sarabun at 854cdbc6afa0. Read once
 * per server process. next.config.ts puts the files beside the server's
 * code, because nothing imports them.
 *
 * Shared by every version of the papers: see the rule in sheet.ts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import { BREAK, clean } from "./thai";

export type Weight = "regular" | "bold";
export const fontFiles: Record<Weight, string> = {
  regular: "Sarabun-Regular.ttf",
  bold: "Sarabun-Bold.ttf",
};

const loaded = new Map<Weight, Buffer>();

export function fontData(weight: Weight): Buffer {
  let data = loaded.get(weight);
  if (!data) {
    data = readFileSync(
      join(process.cwd(), "assets", "fonts", "sarabun", fontFiles[weight]),
    );
    loaded.set(weight, data);
  }
  return data;
}

/** Sarabun as pdfkit has read it, to ask which letters it holds. */
let sarabun: { hasGlyphForCodePoint(codePoint: number): boolean } | null = null;

/**
 * The letters of a text that can't be printed, each once: for drawPaper(),
 * which refuses them, and for "Take payment", which asks for the name in
 * English letters. Both weights hold the same letters (fonts.test.ts).
 */
export function unprintable(
  text: string,
  weight: Weight = "regular",
): string[] {
  const font =
    weight === "regular" ? (sarabun ??= readFont(weight)) : readFont(weight);
  return [...new Set(clean(text))].filter(
    (c) =>
      c !== "\n" &&
      c !== BREAK &&
      !font.hasGlyphForCodePoint(c.codePointAt(0)!),
  );
}

function readFont(weight: Weight) {
  const doc = new PDFDocument({
    size: "A4",
    margin: 0,
    font: null,
    compress: false,
    bufferPages: false,
    info: {},
  });
  // pdfkit's own, not promised in its guide: its version is pinned, and
  // fonts.test.ts fails if an update moves it.
  return doc.registerFont(weight, fontData(weight)).font(weight)._font.font;
}
