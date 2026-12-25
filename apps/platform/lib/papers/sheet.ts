/**
 * The paper itself: A4 pages, text in lines that fit, rows that never part
 * over a page's end, and a head and foot that come back on every page.
 * Templates say what is printed; this says where.
 *
 * **Every version of the papers is drawn with this file, format.ts, thai.ts
 * and the two fonts: a change in any of them must leave the expected files
 * (tests/papers/expected/) of every old version as they are.**
 *
 * pdfkit's own line breaking is never used (`lineBreak: false`): it doesn't
 * know Thai. Every line comes from wrapText().
 */
import PDFDocument from "pdfkit";
import type { Language } from "./format";
import { PaperContentError } from "./errors";
import { fontData, type Weight } from "./fonts";
import type { Words } from "../agreement/terms";
import { wrapWords } from "./rich";
import { clean, wrapText } from "./thai";

export const MARGIN = 40;
const PAGE = { width: 595.28, height: 841.89 };
export const WIDTH = PAGE.width - 2 * MARGIN;
const FOOT = { size: 8, width: WIDTH - 60 };
/** Printed lines the shop's own short texts may take. */
export const FEW_LINES = 3;
/** A paper longer than this is refused: it is a mistake, not a paper. */
const PAGES = 100;
/** Line height: Thai marks stand above and below the letters. */
const LEADING = 1.5;

export type Style = { size?: number; bold?: boolean; color?: string };
export type Cell = {
  text: string;
  x: number;
  width: number;
  align?: "left" | "right";
} & Style;
const INK = "#111111";
export const SOFT = "#555555";

export class Sheet {
  readonly doc: PDFDocument;
  /** Where the next thing goes, from the top. */
  y = MARGIN;
  /** Comes back at the top of every page. */
  private head: (() => void) | null = null;
  private headHeight = 0;
  /** The shop's last lines, at the foot of every page. */
  private readonly footer: string[];
  /** The rule over the foot; the text ends a little above it. */
  private readonly foot: number;
  private pages = 1;
  /** Measuring for keep(): nothing is drawn and no page is begun. */
  private trying = false;

  constructor(options: {
    compress: boolean;
    title: string;
    language: Language;
    date: string;
    /** Printed whole on every page, in three lines at most. */
    footer: string | null;
  }) {
    this.doc = new PDFDocument({
      size: "A4",
      margin: 0,
      font: null,
      compress: options.compress,
      bufferPages: true,
      lang: options.language,
      info: {
        Title: options.title,
        Producer: "Mango Works",
        Creator: "Mango Works",
        // The paper's date, not today's: the same paper is the same file.
        CreationDate: new Date(`${options.date}T00:00:00Z`),
      },
    });
    for (const weight of ["regular", "bold"] satisfies Weight[])
      this.doc.registerFont(weight, fontData(weight));
    this.footer = this.footerLines(options.footer ?? "");
    if (this.footer.length > FEW_LINES)
      throw new PaperContentError([
        "content.seller.footer: more than three lines",
      ]);
    this.foot =
      PAGE.height -
      50 -
      Math.max(this.footer.length - 1, 0) * FOOT.size * LEADING;
  }

  /** Above this the text ends; the foot stands below. */
  private get floor() {
    return this.foot - 12;
  }

  /** What a page holds under the head that comes back. */
  private get holds() {
    return this.floor - MARGIN - this.headHeight;
  }

  /** How high `draw` is. Nothing is drawn, and no page is begun. */
  private height(draw: () => void): number {
    const before = { y: this.y, trying: this.trying };
    this.y = 0;
    this.trying = true;
    draw();
    const height = this.y;
    Object.assign(this, before);
    return height;
  }

  private use({ size = 10, bold = false, color = INK }: Style) {
    this.doc
      .font(bold ? "bold" : "regular")
      .fontSize(size)
      .fillColor(color);
    return size * LEADING;
  }

  /** Text in lines no wider than `width`. */
  lines(text: string, width: number, style: Style = {}): string[] {
    this.use(style);
    return wrapText(clean(text), width, (t) => this.doc.widthOfString(t));
  }

  /** The same without the blank ones: for the shop's own short texts. */
  filledLines(text: string, width: number, style: Style = {}): string[] {
    return this.lines(text, width, style).filter((line) => line.trim() !== "");
  }

  footerLines(text: string): string[] {
    return this.filledLines(text, FOOT.width, FOOT);
  }

  /**
   * `first` now, `again` at the top of every page after this one. Text goes
   * on under them, so neither may fill a page.
   */
  repeat(first: () => void, again: () => void) {
    this.headHeight = this.height(again);
    if (
      this.height(first) > (this.floor * 2) / 3 ||
      this.headHeight > this.floor / 3
    )
      throw new PaperContentError([
        "content.seller: too long for the head of a page",
      ]);
    first();
    this.head = again;
  }

  /**
   * A second thing to repeat under the first, until `stop` is called. It
   * begins on a page that has room for `next` under it, so it never stands
   * alone at a page's end.
   */
  repeatAlso(more: () => void, next: () => void): { stop: () => void } {
    const before = { head: this.head, headHeight: this.headHeight };
    const height = this.height(more);
    this.need(Math.min(height + this.height(next), this.holds));
    more();
    this.head = () => {
      before.head?.();
      more();
    };
    this.headHeight += height;
    return { stop: () => void Object.assign(this, before) };
  }

  /** A new page if `height` doesn't fit on this one. */
  need(height: number) {
    if (!this.trying && this.y + height > this.floor) this.newPage();
  }

  private newPage() {
    if (++this.pages > PAGES)
      throw new PaperContentError([`paper: more than ${PAGES} pages`]);
    this.doc.addPage();
    this.y = MARGIN;
    this.head?.();
  }

  gap(height: number) {
    this.y += height;
  }

  rule(color = "#BBBBBB") {
    if (!this.trying)
      this.doc
        .lineWidth(0.6)
        .strokeColor(color)
        .moveTo(MARGIN, this.y)
        .lineTo(MARGIN + WIDTH, this.y)
        .stroke();
    this.y += 4;
  }

  private put(line: string, cell: Cell, y: number) {
    if (line === "" || this.trying) return;
    this.use(cell);
    const x =
      cell.align === "right"
        ? cell.x + cell.width - this.doc.widthOfString(line)
        : cell.x;
    this.doc.text(line, x, y, { lineBreak: false });
  }

  /**
   * Cells side by side, each in its own lines. The row stays on one page
   * if a page can hold it; only one longer than a page goes on over the end.
   */
  row(cells: Cell[]) {
    const set = cells.map((cell) => ({
      cell,
      lines: this.lines(cell.text, cell.width, cell),
      step: (cell.size ?? 10) * LEADING,
    }));
    const height = Math.max(...set.map((s) => s.lines.length * s.step));
    if (height <= this.holds) this.need(height);
    const step = Math.max(...set.map((s) => s.step));
    const count = Math.max(...set.map((s) => s.lines.length));
    if (this.trying || this.y + height <= this.floor) {
      for (const s of set)
        for (const [i, line] of s.lines.entries())
          this.put(line, s.cell, this.y + i * s.step);
      this.y += height;
      return;
    }
    for (let i = 0; i < count; i++) {
      this.need(step);
      for (const s of set) this.put(s.lines[i] ?? "", s.cell, this.y);
      this.y += step;
    }
  }

  /**
   * What `draw` draws stays on one page if a page can hold it. It is drawn
   * twice: first on nothing, to see how high it is.
   */
  keep(draw: () => void) {
    const height = this.height(draw);
    if (height <= this.holds) this.need(height);
    draw();
  }

  /** Two columns that start at one height; goes on under the longer one. */
  beside(one: () => void, other: () => void) {
    const top = this.y;
    one();
    const end = this.y;
    this.y = top;
    other();
    this.y = Math.max(this.y, end);
  }

  /** One text over the whole width, or from `x`. */
  text(text: string, style: Style & { x?: number; width?: number } = {}) {
    this.row([{ text, x: MARGIN, width: WIDTH, ...style }]);
  }

  // For the signed agreement (agreement/v2.ts). Papers use none of these. ---------------

  /** How wide a short text is on one line. */
  wide(text: string, style: Style = {}): number {
    this.use(style);
    return this.doc.widthOfString(clean(text));
  }

  /**
   * Lines with bold in the middle, and before the first of them a list's
   * mark. Together on one page if a page can hold them, as a row().
   */
  rich(
    lines: Words[],
    at: {
      x: number;
      width: number;
      size?: number;
      mark?: { text: string; x: number };
    },
  ) {
    const { x, width, size = 10, mark } = at;
    const measure = (text: string, bold: boolean) => {
      this.use({ size, bold });
      return this.doc.widthOfString(text);
    };
    const rows = lines.flatMap((words) =>
      wrapWords(
        words.map((w) => ({ ...w, text: clean(w.text) })),
        width,
        measure,
      ),
    );
    const step = size * LEADING;
    if (rows.length * step <= this.holds) this.need(rows.length * step);
    for (const [i, row] of rows.entries()) {
      this.need(step);
      if (i === 0 && mark)
        this.put(mark.text, { ...mark, width, size }, this.y);
      let from = x;
      for (const { text, bold } of row) {
        this.put(text, { text, x: from, width, size, bold }, this.y);
        from += measure(text, bold);
      }
      this.y += step;
    }
  }

  /** A box to tick at the height of a line of `size`; the text comes after it. */
  tickBox(x: number, size: number, ticked: boolean) {
    if (this.trying) return;
    const side = size * 0.85;
    const top = this.y + size * 0.3;
    this.path(
      [[x, top, x + side, top, x + side, top + side, x, top + side, x, top]],
      0.8,
    );
    if (ticked)
      this.path(
        [
          [
            x + side * 0.2,
            top + side * 0.5,
            x + side * 0.42,
            top + side * 0.75,
            x + side * 0.82,
            top + side * 0.22,
          ],
        ],
        1.4,
      );
  }

  /** Strokes of a pen, in their proportions, as large as the field allows. */
  strokes(
    strokes: number[][],
    field: { x: number; width: number; height: number },
  ) {
    const all = strokes.flat();
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < all.length; i += 2) {
      left = Math.min(left, all[i]!);
      right = Math.max(right, all[i]!);
      top = Math.min(top, all[i + 1]!);
      bottom = Math.max(bottom, all[i + 1]!);
    }
    const scale = Math.min(
      field.width / Math.max(right - left, 1),
      field.height / Math.max(bottom - top, 1),
    );
    if (!this.trying) {
      const down = this.y + (field.height - (bottom - top) * scale) / 2;
      this.path(
        strokes.map((stroke) =>
          stroke.map((n, i) =>
            i % 2 ? down + (n - top) * scale : field.x + (n - left) * scale,
          ),
        ),
        1.3,
      );
    }
    this.y += field.height;
  }

  /** Lines through points, "x, y, x, y, …" each; one point alone is a dot. */
  private path(lines: number[][], width: number) {
    const round = (n: number) => Math.round(n * 100) / 100;
    this.doc
      .save()
      .lineWidth(width)
      .lineCap("round")
      .lineJoin("round")
      .strokeColor(INK);
    for (const line of lines) {
      this.doc.moveTo(round(line[0]!), round(line[1]!));
      if (line.length === 2) this.doc.lineTo(round(line[0]!), round(line[1]!));
      for (let i = 2; i < line.length; i += 2)
        this.doc.lineTo(round(line[i]!), round(line[i + 1]!));
      this.doc.stroke();
    }
    this.doc.restore();
  }

  /** The foot, page numbers and marks, once every page is there; the file. */
  async finish(marks: {
    test: boolean;
    /** Ask the reader to open its print window (a named action of PDF itself). */
    print?: boolean;
    across: string | null;
  }): Promise<Uint8Array> {
    const { count } = this.doc.bufferedPageRange();
    for (let page = 0; page < count; page++) {
      this.doc.switchToPage(page);
      this.y = this.foot;
      this.rule();
      const style = { size: FOOT.size, color: SOFT };
      for (const [i, text] of this.footer.entries())
        this.put(
          text,
          { text, x: MARGIN, width: FOOT.width, ...style },
          this.y + i * FOOT.size * LEADING,
        );
      const number = `${page + 1} / ${count}`;
      this.put(
        number,
        {
          text: number,
          x: MARGIN + WIDTH - 50,
          width: 50,
          align: "right",
          ...style,
        },
        this.y,
      );
      if (marks.test) this.across("TEST", 170, "#7A7A7A", 0.17, 0);
      if (marks.across)
        this.across(marks.across, 62, "#C00000", 0.45, marks.test ? -190 : 0);
    }
    if (marks.print) {
      const action = this.doc.ref({ S: "Named", N: "Print" });
      action.end();
      this.doc._root.data.OpenAction = action;
    }
    const chunks: Buffer[] = [];
    return new Promise((resolve, reject) => {
      this.doc.on("data", (chunk: Buffer) => chunks.push(chunk));
      this.doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
      this.doc.on("error", reject);
      this.doc.end();
    });
  }

  /** A word from corner to corner. See-through, so the figures stay legible. */
  private across(
    word: string,
    size: number,
    color: string,
    opacity: number,
    up: number,
  ) {
    const [cx, cy] = [PAGE.width / 2, PAGE.height / 2 + up];
    this.use({ size, bold: true, color });
    const width = this.doc.widthOfString(word);
    this.doc
      .save()
      .rotate(-35, { origin: [cx, cy] })
      .fillOpacity(opacity)
      .text(word, cx - width / 2, cy - size * 0.65, { lineBreak: false })
      .restore();
  }
}
