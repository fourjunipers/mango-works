/**
 * The paper itself: A4 pages, text in lines that fit, rows that never part
 * over a page's end, and a head and foot that come back on every page.
 * Templates say what is printed; this says where.
 *
 * pdfkit's own line breaking is never used (`lineBreak: false`): it doesn't
 * know Thai. Every line comes from wrapText().
 */
import PDFDocument from "pdfkit";
import type { Language } from "./format";
import { fontData, type Weight } from "./fonts";
import { clean, wrapText } from "./thai";

export const MARGIN = 40;
const PAGE = { width: 595.28, height: 841.89 };
export const WIDTH = PAGE.width - 2 * MARGIN;
/** Above this the text ends; the foot stands below. */
const FLOOR = PAGE.height - 62;
/** What a page surely holds under a head that came back. */
const HOLDS = FLOOR - MARGIN - 160;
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
  private head: (() => void) | null = null;
  /** Measuring for keep(): nothing is drawn and no page is begun. */
  private trying = false;

  constructor(options: {
    compress: boolean;
    title: string;
    language: Language;
    date: string;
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

  /** Runs now and at the top of every page after this one. */
  repeat(head: () => void) {
    this.head = head;
    head();
  }

  /** A second thing to repeat under the first, until `stop` is called. */
  repeatAlso(more: () => void): { stop: () => void } {
    const before = this.head;
    this.head = () => {
      before?.();
      more();
    };
    more();
    return { stop: () => (this.head = before) };
  }

  /** A new page if `height` doesn't fit on this one. */
  need(height: number) {
    if (!this.trying && this.y + height > FLOOR) this.newPage();
  }

  private newPage() {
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
    if (height <= HOLDS) this.need(height);
    const step = Math.max(...set.map((s) => s.step));
    const count = Math.max(...set.map((s) => s.lines.length));
    if (this.trying || this.y + height <= FLOOR) {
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
    const start = this.y;
    this.y = 0;
    this.trying = true;
    draw();
    const height = this.y;
    this.trying = false;
    this.y = start;
    if (this.y + height > FLOOR && height <= HOLDS) this.newPage();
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

  /** The foot, page numbers and marks, once every page is there; the file. */
  async finish(foot: {
    left: string;
    test: boolean;
    across: string | null;
  }): Promise<Uint8Array> {
    const { count } = this.doc.bufferedPageRange();
    for (let page = 0; page < count; page++) {
      this.doc.switchToPage(page);
      this.y = PAGE.height - 50;
      this.rule();
      const style = { size: 8, color: SOFT };
      const [left = ""] = this.lines(foot.left, WIDTH - 60, style);
      this.put(
        left,
        { text: left, x: MARGIN, width: WIDTH - 60, ...style },
        this.y,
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
      if (foot.test) this.across("TEST", 170, "#7A7A7A", 0.17, 0);
      if (foot.across)
        this.across(foot.across, 62, "#C00000", 0.45, foot.test ? -190 : 0);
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
