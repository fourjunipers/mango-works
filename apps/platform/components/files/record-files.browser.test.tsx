/**
 * A record's files in a real browser (components/files/record-files.tsx):
 * the list, a photo that is added, one that does not arrive, and a delete.
 * No page shows it until the customer's page does, so it stands here by
 * itself: our own component, served by Vitest's own Vite, with a made-up
 * answer for each of our routes. Nothing leaves this machine.
 *
 * It needs a Chromium browser, as lib/files/shrink.browser.test.ts does;
 * where none starts it is skipped and says so.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { createViteServer } from "vitest/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordFileRow } from "./record-files";

const ROOT = process.cwd();
const RECORD = "11111111-1111-4111-8111-111111111111";
const FILE = "22222222-2222-4222-8222-222222222222";

const ENTRY = `
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { NextIntlClientProvider } from "next-intl";
  import en from "@/messages/en.json";
  import th from "@/messages/th.json";
  import { RecordFiles } from "@/components/files/record-files";
  let root;
  window.show = (locale, props) => {
    root?.unmount();
    window.refreshed = 0;
    root = createRoot(document.getElementById("app"));
    root.render(h(NextIntlClientProvider, { locale, messages: locale === "th" ? th : en, timeZone: "Asia/Bangkok" }, h(RecordFiles, props)));
  };
  window.isReady = true;
`;
const NAVIGATION = `export const useRouter = () => router; const router = { refresh() { window.refreshed += 1; } };`;

let browser: Browser | null = null;
let page: Page;
let server: Awaited<ReturnType<typeof createViteServer>> | null = null;
let cacheDir = "";
/** What our routes were asked, and what they answer. */
let asked: { path: string; body: string }[] = [];
let answers: Record<string, { status: number; body: object }> = {};
/** An answer waits for this, so that what the page says meanwhile can be read. */
let held: Promise<void> = Promise.resolve();

// Its own limit: a real browser, a click at a time.
vi.setConfig({ testTimeout: 30_000 });

beforeAll(async () => {
  for (const channel of ["msedge", "chrome", undefined]) {
    try {
      browser = await chromium.launch({ channel, headless: true });
      break;
    } catch {
      browser = null;
    }
  }
  if (!browser) {
    console.warn("record-files.browser.test.tsx: no Chromium browser starts on this machine; skipped.");
    return;
  }
  cacheDir = mkdtempSync(join(tmpdir(), "mw-record-files-"));
  server = await createViteServer({
    configFile: false,
    root: ROOT,
    cacheDir,
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    resolve: { alias: { "@": ROOT } },
    optimizeDeps: { noDiscovery: true, include: ["react", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "next-intl"] },
    plugins: [
      {
        name: "record-files-page",
        enforce: "pre",
        resolveId: (id: string) => (id === "next/navigation" ? "\0navigation" : id === "/entry.js" ? "\0entry" : null),
        load: (id: string) => (id === "\0navigation" ? NAVIGATION : id === "\0entry" ? ENTRY : null),
      },
    ],
  });
  await server.listen();
  const address = server.httpServer!.address() as { port: number };
  page = await browser.newPage({ viewport: { width: 375, height: 700 } });
  await page.route("**/api/files**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    asked.push({ path, body: route.request().postDataBuffer()?.toString("latin1") ?? "" });
    const answer = answers[path] ?? { status: 404, body: {} };
    await held;
    await route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
  });
  await page.route("**/show", (route) =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div><script type="module" src="/entry.js"></script>' }),
  );
  await page.goto(`http://127.0.0.1:${address.port}/show`);
  await page.waitForFunction(() => (window as unknown as { isReady?: boolean }).isReady === true, undefined, { timeout: 60_000 });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
  if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
  // Closing a browser takes long on a busy computer.
}, 60_000);

beforeEach((context) => {
  if (!browser) context.skip();
  asked = [];
  answers = {};
  held = Promise.resolve();
});

const row = (more: Partial<RecordFileRow> = {}): RecordFileRow => ({
  id: FILE, fileType: "passport", state: "ready", problem: null, added: "3 Dec 2026", by: "Nok", ...more,
});
async function show(files: RecordFileRow[], more: { connected?: boolean; mayConnect?: boolean } = {}, locale = "en") {
  await page.evaluate(
    ([l, props]) => (window as unknown as { show(l: string, props: object): void }).show(l as string, props as object),
    [locale, { slug: "shop-a", recordKind: "customer", recordId: RECORD, files, connected: true, mayConnect: false, ...more }] as const,
  );
}
const refreshed = () => page.evaluate(() => (window as unknown as { refreshed: number }).refreshed);
/** A photo as a phone makes one: a real JPEG, by the browser itself. */
async function choose() {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 200;
    canvas.getContext("2d")!.fillRect(20, 20, 200, 90);
    const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), "image/jpeg"));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.locator('input[type="file"]').setInputFiles({ name: "IMG_1.jpg", mimeType: "image/jpeg", buffer: Buffer.from(bytes) });
}

describe("a record's files, in the browser", () => {
  it("the list says what, when and by whom, in English and Thai; 'Open' is a plain link to a new tab", async () => {
    await show([row(), row({ id: RECORD, fileType: "visa", by: null })]);
    await page.getByText("Passport, added on 3 Dec 2026 by Nok").waitFor();
    await page.getByText("Visa, added on 3 Dec 2026", { exact: true }).waitFor();
    const open = page.getByRole("link", { name: "Open" }).first();
    expect(await open.getAttribute("href")).toBe(`/api/files/${FILE}?shop=shop-a`);
    expect(await open.getAttribute("target")).toBe("_blank");
    await show([row()], {}, "th");
    await page.getByText("หนังสือเดินทาง เพิ่มเมื่อ 3 Dec 2026 โดย Nok").waitFor();
    expect(asked).toEqual([]);
  });

  it("a photo is sent with the type that was chosen, says 'Sending…' meanwhile, and the page is shown again", async () => {
    answers["/api/files"] = { status: 200, body: { ok: true, fileId: FILE } };
    await show([]);
    await page.getByText("No photo yet.").waitFor();
    await page.getByLabel("Kind of document").selectOption({ label: "Driving licence" });
    let letGo = () => {};
    held = new Promise((done) => (letGo = done));
    await choose();
    await page.getByText("Sending…").waitFor();
    expect(await refreshed()).toBe(0);
    letGo();
    await expect.poll(refreshed).toBe(1);
    expect(asked.map((a) => a.path)).toEqual(["/api/files"]);
    for (const [name, value] of [["shop", "shop-a"], ["recordKind", "customer"], ["recordId", RECORD], ["fileType", "driving_licence"]])
      expect(asked[0].body).toMatch(new RegExp(`name="${name}"\\r\\n\\r\\n${value}\\r\\n`));
    expect(asked[0].body).toMatch(/name="fingerprint"\r\n\r\n[0-9a-f]{64}\r\n/);
    // The photo's own name says where it came from: it is not sent.
    expect(asked[0].body).not.toContain("IMG_1");
  });

  it("a photo that does not arrive is said in words, with no button; a refusal says why", async () => {
    answers["/api/files"] = { status: 503, body: { ok: false, reason: "no_answer" } };
    await show([]);
    await choose();
    await page.getByRole("alert").getByText("This photo didn't arrive. Refresh the page and add it again.").waitFor();
    expect(await page.locator("button").count()).toBe(0);
    answers["/api/files"] = { status: 409, body: { ok: false, reason: "drive_full" } };
    await choose();
    await page.getByRole("alert").getByText("The shop's Google Drive is full.").waitFor();
  });

  it("a delete is asked about first; 'no' sends nothing", async () => {
    answers[`/api/files/${FILE}/delete`] = { status: 200, body: { ok: true, state: "to_delete" } };
    await show([row()]);
    page.once("dialog", (dialog) => void dialog.dismiss());
    await page.getByRole("button", { name: "Delete" }).click();
    expect(asked).toEqual([]);
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("status").getByText("Marked for deletion.").waitFor();
    expect(asked).toEqual([{ path: `/api/files/${FILE}/delete`, body: '{"shop":"shop-a"}' }]);
    expect(await refreshed()).toBe(1);
  });

  it("a photo still being checked: our server is asked once, and it can't be opened yet", async () => {
    answers["/api/files/settle"] = { status: 200, body: { ok: true, finished: 1, failed: 0 } };
    await show([row({ state: "uploading" })]);
    await page.getByText("1 photo is still being checked.").waitFor();
    await expect.poll(refreshed).toBe(1);
    expect(asked).toEqual([{ path: "/api/files/settle", body: JSON.stringify({ shop: "shop-a", recordKind: "customer", recordId: RECORD }) }]);
    expect(await page.getByRole("link", { name: "Open" }).count()).toBe(0);
  });

  it("no Drive: nothing can be added or opened; the owner gets the way to Settings, the others 'Ask the owner'", async () => {
    await show([row()], { connected: false, mayConnect: true });
    const link = page.getByRole("link", { name: "Connect Google Drive in Settings to add photos." });
    expect(await link.getAttribute("href")).toBe("/shop-a/settings/files");
    expect(await page.locator('input[type="file"]').count()).toBe(0);
    expect(await page.getByRole("link", { name: "Open" }).count()).toBe(0);
    await show([row()], { connected: false });
    await page.getByText("Google Drive is not connected. Ask the owner.").waitFor();
  });

  it("the time was up while a photo was sent: one sentence says it is being checked, and nothing says it didn't arrive", async () => {
    answers["/api/files"] = { status: 503, body: { ok: false, reason: "no_answer", fileId: FILE, checking: true } };
    for (const [locale, words] of [["en", "1 photo is still being checked."], ["th", "ยังตรวจรูปอยู่ 1 รูป"]]) {
      await show([], {}, locale);
      await choose();
      await page.getByRole("status").getByText(words).waitFor();
      await expect.poll(refreshed).toBe(1);
      expect(await page.getByRole("alert").count()).toBe(0);
      expect(await page.getByRole("status").count()).toBe(1);
    }
  });

  // Last: from here on the page's clock is Playwright's.
  it("a photo that is still being checked is asked about again every minute, not once per loading", async () => {
    answers["/api/files/settle"] = { status: 200, body: { ok: true, finished: 0, failed: 0 } };
    await page.clock.install();
    await show([row({ state: "uploading" })]);
    await expect.poll(refreshed).toBe(1);
    await page.clock.runFor(61_000);
    await expect.poll(refreshed).toBe(2);
    await page.clock.runFor(60_000);
    await expect.poll(refreshed).toBe(3);
    expect(asked.map((a) => a.path)).toEqual(Array(3).fill("/api/files/settle"));
    // Nothing is waiting any more: nobody is asked.
    await show([row()]);
    await page.clock.runFor(120_000);
    expect(asked).toHaveLength(3);
  });
});
