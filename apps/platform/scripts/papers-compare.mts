/**
 * Compares two folders of sample pictures, made on one computer with one
 * browser: the main branch's and this branch's. A picture that differs, or is
 * gone, fails, unless its expected content (tests/papers/expected/) changes
 * in the same pull request, where a person sees it. So this finds what the
 * content doesn't show: another font file, other glyph outlines.
 *
 *   node scripts/papers-compare.mts <before> <after> [names meant to change]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [before, after, ...meant] = process.argv.slice(2);
if (!before || !after) throw new Error("Name both folders");
const pictures = (folder: string) =>
  readdirSync(folder).filter((f) => f.endsWith(".png"));
const old = pictures(before);
if (old.length === 0) throw new Error(`No pictures in ${before}`);
let wrong = 0;
for (const name of old) {
  const sample = name.replace(/(-\d+)?\.png$/, "");
  const same =
    existsSync(join(after, name)) &&
    readFileSync(join(before, name)).equals(readFileSync(join(after, name)));
  if (same) continue;
  if (meant.some((m) => m === sample || name === `${m}.png`)) {
    console.log(`${name}: changed, and so did its expected content`);
    continue;
  }
  wrong++;
  console.log(`::error::${name} looks different, but its content is the same`);
}
console.log(`${old.length} pictures compared, ${wrong} wrong`);
if (wrong > 0) process.exit(1);
