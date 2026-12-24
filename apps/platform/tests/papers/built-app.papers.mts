/**
 * A sample drawn inside the app as it is built and served: `npm run build`,
 * `next start`, then the PDF over HTTP. It proves what no unit test can:
 * pdfkit runs from the server's bundle, and the fonts are where the built
 * code looks for them. Beside it, the build's own list of files for the
 * route (what Netlify packs) must name both fonts.
 *
 * Netlify itself is not proven here: open the same address on a branch
 * deploy with PAPERS_SAMPLE_ROUTE=on and PAPERS_ENVIRONMENT=preview.
 *
 * Heavy (a production build): `npm run test:papers-built -w @mango/platform`.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { samples } from "../../lib/papers/samples";

const APP = join(import.meta.dirname, "../..");
const NEXT = join(APP, "../../node_modules/next/dist/bin/next");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NEXT_PUBLIC_MW_SIGN_IN: "",
  // A closed port: no build here ever reaches a real project.
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "placeholder-not-a-key",
  PAPERS_SAMPLE_ROUTE: "on",
  PAPERS_ENVIRONMENT: "test",
};

let server: ChildProcess;
let base = "";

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
  const port = await new Promise<number>((done, fail) => {
    const s = createServer().once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const at = s.address() as { port: number };
      s.close(() => done(at.port));
    });
  });
  base = `http://127.0.0.1:${port}/api/papers/sample`;
  server = spawn(
    process.execPath,
    [NEXT, "start", "--port", String(port), "--hostname", "127.0.0.1"],
    { cwd: APP, env, stdio: "ignore" },
  );
  for (let i = 0; ; i++) {
    try {
      await fetch(`${base}?name=nobody`, { redirect: "manual" });
      break;
    } catch (cause) {
      if (i > 200 || server.exitCode !== null) throw cause;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
});
afterAll(() => {
  server?.kill();
});

describe("papers in the built app", () => {
  it("draws every sample, signed out, in under a second once warm", async () => {
    const times: string[] = [];
    for (const [i, { name }] of samples.entries()) {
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
  it("the files packed with the route hold both fonts, their licence and pdfkit", () => {
    const { files } = JSON.parse(
      readFileSync(
        join(APP, ".next/server/app/api/papers/sample/route.js.nft.json"),
        "utf8",
      ),
    ) as { files: string[] };
    for (const part of [
      "assets/fonts/sarabun/Sarabun-Regular.ttf",
      "assets/fonts/sarabun/Sarabun-Bold.ttf",
      "assets/fonts/sarabun/OFL.txt",
      "node_modules/pdfkit/js/pdfkit",
    ])
      expect(
        files.some((f) => f.includes(part)),
        part,
      ).toBe(true);
  });
});
