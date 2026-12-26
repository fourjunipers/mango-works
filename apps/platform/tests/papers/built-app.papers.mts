/**
 * A sample drawn inside the app as it is built and served: `npm run build`,
 * `next start`, then the PDF over HTTP. It proves what no unit test can:
 * pdfkit runs from the server's bundle, and the fonts are where the built
 * code looks for them. Beside it, the build's own list of files for the
 * route (what Netlify packs) must be enough to draw a paper with nothing else
 * there, and no other page may carry the fonts or pdfkit.
 *
 * Netlify itself is not proven here: open the same address on a branch
 * deploy with PAPERS_SAMPLE_ROUTE=on and PAPERS_ENVIRONMENT=preview.
 *
 * Heavy (a production build): `npm run test:papers-built -w @mango/platform`.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  copyFileSync,
  globSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agreementSamples } from "../../lib/agreement/pdf-samples";
import { samples } from "../../lib/papers/samples";

const APP = join(import.meta.dirname, "../..");
const REPO = join(APP, "../..");
const NEXT = join(REPO, "node_modules/next/dist/bin/next");
/**
 * The pages and routes that draw a paper: the samples, and the route that
 * sends a real one (part 2.1), and the one that sends a rental agreement.
 * Then everything that starts a run of the outbox's sender (sendSoon() and
 * the timer's route): any run may meet a paper's email and draws its PDF.
 * An order's actions do too: each may close a payment link's page, and money
 * that turns out to have arrived there sends its email.
 */
const DRAWS = [
  "app/api/papers/sample/route.js",
  "app/[tenant]/papers/[id]/pdf/route.js",
  "app/[tenant]/orders/[id]/agreement/[agreement]/pdf/route.js",
  "app/[tenant]/dashboard/page.js",
  "app/[tenant]/orders/[id]/page.js",
  "app/api/outbox/send/route.js",
  "app/api/payments/messages/[provider]/[account]/route.js",
  "app/api/payments/work/route.js",
  "app/book/[shop]/page.js",
  "app/[tenant]/calendar/page.js",
  "app/[tenant]/maintenance/units/[id]/page.js",
  "app/[tenant]/new-order/page.js",
  "app/[tenant]/settings/online-booking/page.js",
  "app/pay/link/[secret]/page.js",
  "app/pay/link/back/page.js",
];
const SERVER = join(APP, ".next/server");
const ROUTE = join(SERVER, DRAWS[0]!);
/** What a page or route is packed with, as full paths. */
const packedWith = (list: string) =>
  (JSON.parse(readFileSync(list, "utf8")) as { files: string[] }).files.map(
    (f) => resolve(dirname(list), f),
  );
const inRepo = (file: string) => relative(REPO, file).replaceAll("\\", "/");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NEXT_PUBLIC_MW_SIGN_IN: "",
  // A closed port: no build here ever reaches a real project.
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "placeholder-not-a-key",
  PAPERS_SAMPLE_ROUTE: "on",
  PAPERS_ENVIRONMENT: "test",
};

const servers: ChildProcess[] = [];
let base = "";

async function serve(settings: Record<string, string>): Promise<string> {
  const port = await new Promise<number>((done, fail) => {
    const s = createServer().once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const at = s.address() as { port: number };
      s.close(() => done(at.port));
    });
  });
  const address = `http://127.0.0.1:${port}/api/papers/sample`;
  const server = spawn(
    process.execPath,
    [NEXT, "start", "--port", String(port), "--hostname", "127.0.0.1"],
    { cwd: APP, env: { ...env, ...settings }, stdio: "ignore" },
  );
  servers.push(server);
  for (let i = 0; ; i++) {
    try {
      await fetch(`${address}?name=nobody`, { redirect: "manual" });
      return address;
    } catch (cause) {
      if (i > 200 || server.exitCode !== null) throw cause;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

beforeAll(async () => {
  if (process.env.MW_BUILT_SKIP_BUILD !== "1") {
    const build = spawnSync("npm", ["run", "build"], {
      cwd: APP,
      env,
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    if (build.status !== 0)
      throw new Error(`build:\n${(build.stdout + build.stderr).slice(-3000)}`);
  }
  base = await serve({});
});
afterAll(() => {
  for (const server of servers) server.kill();
});

describe("papers in the built app", () => {
  it("draws every sample, signed out, in under a second once warm", async () => {
    const times: string[] = [];
    for (const [i, { name }] of [...samples, ...agreementSamples].entries()) {
      const started = performance.now();
      const answer = await fetch(`${base}?name=${name}`, {
        redirect: "manual",
      });
      const body = Buffer.from(await answer.arrayBuffer());
      const ms = Math.round(performance.now() - started);
      expect(answer.status, name).toBe(200);
      expect(body.subarray(0, 5).toString()).toBe("%PDF-");
      expect(body.byteLength).toBeLessThan(200_000);
      if (i > 0) expect(ms).toBeLessThan(1000);
      times.push(`${name}: ${ms} ms, ${Math.round(body.byteLength / 1024)} KB`);
    }
    console.log(times.join("\n"));
  });
  it("the agreement's own route: nothing for a signed-out person, for HEAD or for a prefetch", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    for (const which of [id, "to-sign"]) {
      const address = `${new URL(base).origin}/some-shop/orders/${id}/agreement/${which}/pdf`;
      const ask = async (init: RequestInit) => {
        const answer = await fetch(address, { redirect: "manual", ...init });
        expect(await answer.text()).not.toContain("%PDF");
        return answer;
      };
      // Our own page's guard answers first and sends them to sign in.
      const out = await ask({});
      expect([out.status, out.headers.get("location")]).toEqual([307, expect.stringContaining("/login")]);
      for (const init of [{ method: "HEAD" }, { headers: { "sec-purpose": "prefetch" } }]) {
        const answer = await ask(init);
        expect(answer.status).not.toBe(200);
      }
    }
  });
  it("is not there with either setting missing, as on a deployed site", async () => {
    const closed = await Promise.all([
      serve({ PAPERS_SAMPLE_ROUTE: "", PAPERS_ENVIRONMENT: "" }),
      serve({ PAPERS_SAMPLE_ROUTE: "", PAPERS_ENVIRONMENT: "staging" }),
      serve({ PAPERS_SAMPLE_ROUTE: "on", PAPERS_ENVIRONMENT: "live" }),
    ]);
    for (const address of closed)
      for (const query of ["", `?name=${samples[0]!.name}`]) {
        const answer = await fetch(address + query, { redirect: "manual" });
        expect(answer.status).toBe(404);
        expect(await answer.text()).not.toContain("%PDF");
      }
  });
  it("the files packed with the route are enough: a paper is drawn with nothing else there", () => {
    const list = `${ROUTE}.nft.json`;
    const files = [ROUTE, ...packedWith(list)];
    const alone = mkdtempSync(join(tmpdir(), "papers-packed-"));
    try {
      for (const file of files) {
        const copy = join(alone, inRepo(file));
        mkdirSync(dirname(copy), { recursive: true });
        // The build links to pdfkit. A link stays one: followed, it would
        // bring the whole package and hide a file the list lacks.
        if (lstatSync(file).isSymbolicLink())
          symlinkSync(
            join(alone, inRepo(realpathSync(file))),
            copy,
            "junction",
          );
        else copyFileSync(file, copy);
      }
      const app = join(alone, "apps/platform");
      writeFileSync(
        join(app, "draw.cjs"),
        `const { routeModule } = require("./.next/server/${DRAWS[0]}");
        routeModule.ensureUserland()
          .then(() => routeModule.userland.GET(new Request("http://localhost/api/papers/sample?name=12-agreement")))
          .then(async (r) => {
            const pdf = Buffer.from(await r.arrayBuffer());
            console.log(r.status, pdf.subarray(0, 5).toString(), pdf.length > 20000);
          });`,
      );
      const run = spawnSync(process.execPath, ["draw.cjs"], {
        cwd: app,
        env: { ...env, NODE_PATH: "" },
        encoding: "utf8",
      });
      expect(run.stdout.trim(), run.stderr).toBe("200 %PDF- true");
    } finally {
      rmSync(alone, { recursive: true, force: true });
    }
  });
  it("the fonts, their licence and pdfkit are packed with what draws a paper, and with no other page", () => {
    const parts = [
      "assets/fonts/sarabun/Sarabun-Regular.ttf",
      "assets/fonts/sarabun/Sarabun-Bold.ttf",
      "assets/fonts/sarabun/OFL.txt",
      "node_modules/pdfkit/",
      "node_modules/fontkit/",
    ];
    const lists = globSync("**/*.nft.json", { cwd: join(APP, ".next") });
    expect(lists.length).toBeGreaterThan(50);
    const found = Object.fromEntries(parts.map((p) => [p, [] as string[]]));
    for (const list of lists) {
      const files = packedWith(join(APP, ".next", list)).map(inRepo);
      for (const part of parts)
        if (files.some((f) => f.includes(part)))
          found[part]!.push(
            list
              .replaceAll("\\", "/")
              .replace(/^server\//, "")
              .replace(/\.nft\.json$/, ""),
          );
    }
    for (const routes of Object.values(found)) routes.sort();
    expect(found).toEqual(
      Object.fromEntries(parts.map((p) => [p, [...DRAWS].sort()])),
    );
  });
});
