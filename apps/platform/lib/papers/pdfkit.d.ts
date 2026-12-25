/** The part of pdfkit 0.21.0 that papers use. It ships no types of its own. */
declare module "pdfkit" {
  import type { Readable } from "node:stream";

  type Origin = { origin?: [number, number] };
  export default class PDFDocument extends Readable {
    constructor(options: {
      size: "A4";
      margin: number;
      /** null: load no standard font (they are files of pdfkit's own). */
      font: null;
      compress: boolean;
      bufferPages: boolean;
      lang?: string;
      info: Record<string, string | Date>;
    });
    /** The font in use. Not in pdfkit's guide; fonts.ts says why it is here. */
    readonly _font: {
      font: { hasGlyphForCodePoint(codePoint: number): boolean };
    };
    /** The file's own catalogue, for "Print" (sheet.ts); pdfkit writes it at the end. */
    readonly _root: { data: Record<string, unknown> };
    ref(data: Record<string, unknown>): { end(): void };
    readonly page: { width: number; height: number };
    addPage(): this;
    registerFont(name: string, data: Buffer): this;
    font(name: string): this;
    fontSize(size: number): this;
    fillColor(color: string): this;
    strokeColor(color: string): this;
    lineWidth(width: number): this;
    lineCap(cap: "round"): this;
    lineJoin(join: "round"): this;
    fillOpacity(opacity: number): this;
    widthOfString(text: string): number;
    text(
      text: string,
      x: number,
      y: number,
      options: { lineBreak: false },
    ): this;
    moveTo(x: number, y: number): this;
    lineTo(x: number, y: number): this;
    stroke(): this;
    save(): this;
    restore(): this;
    rotate(degrees: number, options?: Origin): this;
    bufferedPageRange(): { start: number; count: number };
    switchToPage(page: number): this;
    end(): void;
  }
}
