/**
 * Writes the fourteen sample papers (lib/papers/samples.ts, invented names
 * only) as PDF files, for a person to look at and for the CI job that turns
 * them into pictures.
 *
 *   npm run papers:samples -w @mango/platform -- <folder> [--plain]
 *
 * --plain leaves the files uncompressed. TEST stands across every one.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { drawPaper } from "../lib/papers/draw";
import { samples } from "../lib/papers/samples";

const [folder] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!folder) throw new Error("Name a folder to write the samples to");
const out = resolve(process.env.INIT_CWD ?? ".", folder);
mkdirSync(out, { recursive: true });
for (const s of samples) {
  const started = performance.now();
  const pdf = await drawPaper(s.paper, {
    test: true,
    copy: s.copy,
    passportNumber: s.passportNumber,
    compress: !process.argv.includes("--plain"),
  });
  writeFileSync(resolve(out, `${s.name}.pdf`), pdf);
  console.log(
    `${s.name}.pdf  ${Math.round(pdf.byteLength / 1024)} KB  ${Math.round(performance.now() - started)} ms`,
  );
}
