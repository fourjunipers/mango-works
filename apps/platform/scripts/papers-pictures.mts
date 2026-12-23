/**
 * Turns every PDF of a folder into pictures beside it, one a page, with the
 * Chromium the browser tests use: no library of its own. PAPERS_BROWSER
 * names another browser ("chrome": the one installed on this computer).
 *
 *   npm run papers:pictures -w @mango/platform -- <folder>
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const [given] = process.argv.slice(2);
if (!given) throw new Error("Name the folder the PDF files are in");
const folder = resolve(process.env.INIT_CWD ?? ".", given);
// The full browser, not the headless shell: only it shows a PDF.
const browser = await chromium.launch({
  channel: process.env.PAPERS_BROWSER ?? "chromium",
});
const viewport = { width: 1240, height: 1754 };
for (const file of readdirSync(folder).filter((f) => f.endsWith(".pdf"))) {
  const raw = readFileSync(join(folder, file), "latin1");
  const pages = Number(/\/Type \/Pages\n\/Count (\d+)/.exec(raw)?.[1] ?? 0);
  if (pages === 0) throw new Error(`${file}: can't tell how many pages`);
  for (let number = 1; number <= pages; number++) {
    const page = await browser.newPage({ viewport });
    const blank = await page.screenshot();
    const address = pathToFileURL(join(folder, file)).href;
    await page.goto(`${address}#toolbar=0&navpanes=0&view=Fit&page=${number}`);
    // The viewer says nothing when it is done: two pictures alike, a second
    // apart, and not the empty page.
    let picture = blank;
    for (let tries = 0; ; tries++) {
      await page.waitForTimeout(1000);
      const next = await page.screenshot();
      if (next.equals(picture) && !next.equals(blank)) break;
      if (tries > 30) throw new Error(`${file}: the picture never settled`);
      picture = next;
    }
    const name = file.replace(/\.pdf$/, pages > 1 ? `-${number}.png` : ".png");
    writeFileSync(join(folder, name), picture);
    console.log(name);
    await page.close();
  }
}
await browser.close();
