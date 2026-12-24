/**
 * Reads an uncompressed PDF that pdfkit wrote (drawPaper with compress:
 * false): each page's pieces of text with their place, size and width, and
 * the page's content as it stands in the file. Just enough of the format
 * for our own papers; no library.
 */
export type Run = {
  text: string;
  font: string;
  size: number;
  /** From the paper's left edge, in points, unturned text only. */
  x: number;
  /** The baseline, from the paper's top. */
  y: number;
  width: number;
  /** Turned text: TEST and CANCELED across the paper. */
  turned: boolean;
};
export type ReadPage = {
  width: number;
  height: number;
  content: string;
  runs: Run[];
};

/** "ำ" is drawn as its two parts and comes back as two: even them out. */
export const evenOut = (text: string) =>
  text
    .replace(/\u0E33/g, "\u0E4D\u0E32")
    .replace(/([\u0E48-\u0E4B])\u0E4D/g, "\u0E4D$1");

/** A page's or paper's letters without any space, evened out. */
export const letters = (text: string) =>
  evenOut(text).replace(/[\s\u200B]+/g, "");

export function readPdf(bytes: Uint8Array): ReadPage[] {
  const file = Buffer.from(bytes).toString("latin1");
  const objects = new Map<number, string>();
  // Font programs may hold anything, "endobj" included: walk by /Length.
  let at = 0;
  for (;;) {
    const head = /(\d+) 0 obj\n/g;
    head.lastIndex = at;
    const found = head.exec(file);
    if (!found) break;
    const start = head.lastIndex;
    const streamAt = file.indexOf("stream\n", start);
    const endAt = file.indexOf("endobj", start);
    let end = endAt;
    if (streamAt !== -1 && streamAt < endAt) {
      const length = Number(
        /\/Length (\d+)/.exec(file.slice(start, streamAt))![1],
      );
      end = file.indexOf("endobj", streamAt + 7 + length);
    }
    objects.set(Number(found[1]), file.slice(start, end));
    at = end;
  }
  const object = (ref: string | undefined) => objects.get(Number(ref)) ?? "";
  const stream = (text: string) => {
    const start = text.indexOf("stream\n") + 7;
    return text.slice(start, text.lastIndexOf("\nendstream"));
  };

  const fonts = new Map<
    string,
    { name: string; text: Map<number, string>; widths: number[] }
  >();
  const font = (ref: string) => {
    let known = fonts.get(ref);
    if (!known) {
      const type0 = object(ref);
      const name = /\/BaseFont \/\S*?\+?([A-Za-z]+-?[A-Za-z]*)\n/.exec(
        type0,
      )![1]!;
      const map = stream(object(/\/ToUnicode (\d+) 0 R/.exec(type0)?.[1]));
      const text = new Map<number, string>();
      for (const range of map.matchAll(/<(\w+)> <(\w+)> \[([^\]]*)\]/g)) {
        let code = parseInt(range[1]!, 16);
        for (const entry of range[3]!.matchAll(/<([\w ]*)>/g))
          text.set(
            code++,
            Buffer.from(entry[1]!.replaceAll(" ", ""), "hex")
              .swap16()
              .toString("utf16le"),
          );
      }
      const cid = object(/\/DescendantFonts \[(\d+) 0 R\]/.exec(type0)?.[1]);
      const widths = /\/W \[0 \[([^\]]*)\]\]/
        .exec(cid)![1]!
        .trim()
        .split(/\s+/)
        .map(Number);
      known = { name, text, widths };
      fonts.set(ref, known);
    }
    return known;
  };

  const kids = [...objects.values()].find((o) => /\/Type \/Pages\b/.test(o))!;
  const refs = [
    .../\/Kids \[([^\]]*)\]/.exec(kids)![1]!.matchAll(/(\d+) 0 R/g),
  ];
  return refs.map((ref) => {
    const page = object(ref[1]);
    const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(page)!;
    const height = Number(box[2]);
    const names = object(/\/Resources (\d+) 0 R/.exec(page)?.[1]);
    const content = stream(object(/\/Contents (\d+) 0 R/.exec(page)?.[1]));
    const runs: Run[] = [];
    let current = { ref: "", size: 0 };
    let x = 0;
    let y = 0;
    const turnedAt: boolean[] = [];
    let turned = false;
    for (const row of content.split("\n")) {
      let m: RegExpExecArray | null;
      if (row === "q") turnedAt.push(turned);
      else if (row === "Q") turned = turnedAt.pop() ?? false;
      else if ((m = /^(\S+) (\S+) (\S+) (\S+) (\S+) (\S+) cm$/.exec(row))) {
        if (Number(m[2]) !== 0) turned = true;
      } else if ((m = /^1 0 0 1 (\S+) (\S+) Tm$/.exec(row))) {
        x = Number(m[1]);
        y = Number(m[2]);
      } else if ((m = /^\/(F\d+) (\S+) Tf$/.exec(row)))
        current = {
          ref: new RegExp(`/${m[1]} (\\d+) 0 R`).exec(names)![1]!,
          size: Number(m[2]),
        };
      else if (row.endsWith(" TJ")) {
        const f = font(current.ref);
        let text = "";
        let width = 0;
        for (const part of row.matchAll(/<([0-9a-f]+)>|(-?[\d.]+)/g))
          if (part[1])
            for (const code of part[1].match(/.{4}/g)!) {
              const glyph = parseInt(code, 16);
              // Glyph 0 is the empty box: never on a paper.
              text += glyph === 0 ? "\uFFFD" : (f.text.get(glyph) ?? "\uFFFD");
              width += f.widths[glyph] ?? 0;
            }
          else width -= Number(part[2]);
        runs.push({
          text,
          font: f.name,
          size: current.size,
          x,
          y: height - y,
          width: (width * current.size) / 1000,
          turned,
        });
        x += (width * current.size) / 1000;
      }
    }
    return { width: Number(box[1]), height, content, runs };
  });
}

/** Everything a page says, in the order it was drawn. */
export const pageText = (page: ReadPage) =>
  page.runs.map((r) => r.text).join("");
/** Everything a paper says. */
export const paperText = (pages: ReadPage[]) => pages.map(pageText).join("");
