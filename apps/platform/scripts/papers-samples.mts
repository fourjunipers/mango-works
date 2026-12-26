/**
 * Writes the sample papers (lib/papers/samples.ts and, for the signed
 * agreement, lib/agreement/pdf-samples.ts; invented names only) as PDF files, for a person to look at and for the CI job that turns
 * them into pictures.
 *
 *   npm run papers:samples -w @mango/platform -- <folder> [--plain]
 *
 * --plain leaves the files uncompressed. TEST stands across every one.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { agreementSamples } from "../lib/agreement/pdf-samples";
import {
  drawAgreement,
  drawAgreementToSign,
} from "../lib/papers/agreement/draw";
import { drawPaper } from "../lib/papers/draw";
import { samples } from "../lib/papers/samples";

const [folder] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!folder) throw new Error("Name a folder to write the samples to");
const out = resolve(process.env.INIT_CWD ?? ".", folder);
mkdirSync(out, { recursive: true });
const compress = !process.argv.includes("--plain");
async function write(name: string, draw: () => Promise<Uint8Array>) {
  const started = performance.now();
  const pdf = await draw();
  writeFileSync(resolve(out, `${name}.pdf`), pdf);
  console.log(
    `${name}.pdf  ${Math.round(pdf.byteLength / 1024)} KB  ${Math.round(performance.now() - started)} ms`,
  );
}
for (const s of samples)
  await write(s.name, () =>
    drawPaper(s.paper, {
      test: true,
      copy: s.copy,
      passportNumber: s.passportNumber,
      compress,
    }),
  );
for (const s of agreementSamples)
  await write(s.name, () =>
    "signed" in s
      ? drawAgreement(s.signed, { test: true, compress })
      : drawAgreementToSign(s.offer, {
          test: true,
          compress,
          printedAt: s.printedAt,
        }),
  );
