/**
 * One of our own components in a real browser, by itself: served by Vitest's
 * own Vite, with stand-ins for our server's actions and made-up answers for
 * our routes. Nothing leaves this machine. (The same way as
 * components/files/record-files.browser.test.tsx, for more than one file.)
 *
 * It needs a Chromium browser; where none starts, `start` answers null and
 * the tests are skipped and say so.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import { createViteServer } from "vitest/node";

const ROOT = process.cwd();
const NAVIGATION = `
  export const useRouter = () => router;
  export const usePathname = () => "/";
  const router = { refresh() { window.refreshed += 1; }, push(to) { window.went.push(to); }, replace(to) { window.went.push(to); } };
`;
const LINK = `
  import { createElement as h } from "react";
  export default function Link({ href, children, ...rest }) { return h("a", { href, ...rest }, children); }
`;

export type Asked = { path: string; body: string };
export type Kit = {
  page: Page;
  asked: Asked[];
  /** What a route answers, by its path; a list is used up one by one. */
  answers: Record<string, { status: number; body: object } | { status: number; body: object }[]>;
  hold(until: Promise<void>): void;
  /** A page of its own: a phone, or a computer. */
  open(as: "phone" | "computer"): Promise<Page>;
  stop(): Promise<void>;
};

/**
 * `entry`: the module that defines window.show(). `actions`: by the end of
 * its path, what stands in for a module of server actions; its functions
 * call window.server(name, args), which a test sets.
 */
export async function start(entry: string, actions: Record<string, string[]>): Promise<Kit | null> {
  let browser: Browser | null = null;
  for (const channel of ["msedge", "chrome", undefined]) {
    try {
      browser = await chromium.launch({ channel, headless: true });
      break;
    } catch {
      browser = null;
    }
  }
  if (!browser) {
    console.warn("no Chromium browser starts on this machine; skipped.");
    return null;
  }
  const running = browser;
  const cacheDir = mkdtempSync(join(tmpdir(), "mw-browser-kit-"));
  const standIn = (id: string) => Object.keys(actions).findIndex((end) => id.endsWith(end));
  const server = await createViteServer({
    configFile: false,
    root: ROOT,
    cacheDir,
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    resolve: { alias: { "@": ROOT } },
    optimizeDeps: {
      noDiscovery: true,
      include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "next-intl", "lucide-react"],
    },
    plugins: [
      {
        name: "kit-page",
        enforce: "pre",
        resolveId: (id: string) =>
          id === "next/navigation" ? "\0navigation"
          : id === "next/link" ? "\0link"
          : id === "/entry.js" ? "\0entry"
          : standIn(id) >= 0 ? `\0actions${standIn(id)}`
          : null,
        load: (id: string) => {
          if (id === "\0navigation") return NAVIGATION;
          if (id === "\0link") return LINK;
          if (id === "\0entry") return entry;
          if (!id.startsWith("\0actions")) return null;
          return Object.values(actions)[Number(id.slice(8))]
            .map((name) => `export const ${name} = (...args) => window.server("${name}", args);`)
            .join("\n");
        },
      },
    ],
  });
  await server.listen();
  const { port } = server.httpServer!.address() as { port: number };
  let held: Promise<void> = Promise.resolve();
  const kit: Kit = {
    page: null as unknown as Page,
    asked: [],
    answers: {},
    hold: (until) => {
      held = until;
    },
    open: async (as) => {
      const size: BrowserContextOptions =
        as === "phone"
          ? { viewport: { width: 375, height: 700 }, hasTouch: true, isMobile: true }
          : { viewport: { width: 1280, height: 800 } };
      const page = await (await running.newContext(size)).newPage();
      await page.route("**/api/files**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        kit.asked.push({ path, body: route.request().postDataBuffer()?.toString("latin1") ?? "" });
        const known = kit.answers[path];
        const answer = (Array.isArray(known) ? known.shift() : known) ?? { status: 404, body: {} };
        await held;
        await route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
      });
      await page.route("**/show", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div><script>window.refreshed=0;window.went=[];window.calls=[]</script><script type="module" src="/entry.js"></script>',
        }),
      );
      await page.goto(`http://127.0.0.1:${port}/show`);
      await page.waitForFunction(() => (window as unknown as { isReady?: boolean }).isReady === true, undefined, { timeout: 60_000 });
      kit.page = page;
      return page;
    },
    stop: async () => {
      await running.close();
      await server.close();
      rmSync(cacheDir, { recursive: true, force: true });
    },
  };
  return kit;
}

/** A photo as a phone makes one: a real JPEG, by the browser itself. */
export async function jpeg(page: Page, name = "IMG_1.jpg", width = 320) {
  const bytes = await page.evaluate(async (w) => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = 200;
    canvas.getContext("2d")!.fillRect(20, 20, 200, 90);
    const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), "image/jpeg"));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, width);
  return { name, mimeType: "image/jpeg", buffer: Buffer.from(bytes) };
}
