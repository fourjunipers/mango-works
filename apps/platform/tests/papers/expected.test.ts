/**
 * A paper can't change by itself (the plan's section 10): the uncompressed
 * content of the fourteen samples is what it was. tests/papers/expected/
 * holds, for each, every piece of text with its place and size, and a hash
 * of the pages' whole content (which holds the lines and each glyph's
 * number too). Another pdfkit, another font, a changed label or template
 * makes this red.
 *
 * Red because of something meant? Version 1 is frozen once a real paper was
 * issued with it: write version 2. Before that, or for a new sample:
 *   UPDATE_PAPERS=1 npx vitest run tests/papers/expected.test.ts
 * and look at the difference, and at the pictures.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { drawPaper } from "@/lib/papers/draw";
import { samples } from "@/lib/papers/samples";
import { readPdf } from "./read-pdf";

const folder = fileURLToPath(new URL("./expected/", import.meta.url));

async function asText(s: (typeof samples)[number]) {
  const pages = readPdf(
    await drawPaper(s.paper, {
      test: true,
      copy: s.copy,
      passportNumber: s.passportNumber,
      compress: false,
    }),
  );
  return (
    pages
      .map((page, i) =>
        [
          `page ${i + 1} ${createHash("sha256").update(page.content).digest("hex")}`,
          ...page.runs.map((r) =>
            [
              r.x.toFixed(2),
              r.y.toFixed(2),
              r.size,
              r.font,
              r.turned ? "turned" : "",
              JSON.stringify(r.text),
            ].join(" "),
          ),
        ].join("\n"),
      )
      .join("\n") + "\n"
  );
}

describe("the samples' content", () => {
  it.each(samples.map((s) => [s.name, s] as const))("%s", async (name, s) => {
    const file = `${folder}${name}.txt`;
    const drawn = await asText(s);
    if (process.env.UPDATE_PAPERS === "1" && !process.env.CI)
      writeFileSync(file, drawn);
    expect(existsSync(file), `${file} is missing`).toBe(true);
    expect(drawn).toBe(readFileSync(file, "utf8").replaceAll("\r\n", "\n"));
  });
  it("no file is left over from a sample that is gone", () => {
    expect(readdirSync(folder).sort()).toEqual(
      samples.map((s) => `${s.name}.txt`).sort(),
    );
  });
});
