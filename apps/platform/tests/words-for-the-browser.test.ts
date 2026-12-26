/**
 * The root layout sends the browser no words (components/words.tsx). So each
 * part of the app whose own browser code says something has a layout that
 * sends them; without one, a person reads the sentence's name instead of it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";

const APP = join(__dirname, "../app");
const read = (path: string) => readFileSync(path, "utf8");
const speaks = readdirSync(APP, { recursive: true })
  .map(String)
  .filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"))
  .filter((f) => /^["']use client["']/m.test(read(join(APP, f))) && /\buseTranslations\b/.test(read(join(APP, f))));

/** A layout between the file and the root one that hands words over. */
function wordsFrom(file: string): boolean {
  for (let folder = dirname(file); folder !== "."; folder = dirname(folder)) {
    const layout = join(APP, folder, "layout.tsx");
    if (existsSync(layout) && /\bWords\b|NextIntlClientProvider/.test(read(layout))) return true;
  }
  return false;
}

it("the root layout sends none", () => {
  expect(read(join(APP, "layout.tsx"))).toContain("messages={null}");
});
it("every part whose browser code says something sends its words", () => {
  expect(speaks.length).toBeGreaterThan(10);
  expect(speaks.filter((file) => !wordsFrom(file))).toEqual([]);
});
