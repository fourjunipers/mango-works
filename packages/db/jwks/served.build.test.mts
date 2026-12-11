/**
 * "Each registered address answers 200 with no redirect" (neon-move-plan.md
 * §8b.7, §8b.9 row 4.1), against each app as it is built and served: the
 * real `npm run build` (so the prebuild that writes the key set runs as it
 * does on Netlify), then `next start` on a free port, then the key files
 * fetched without following redirects. A redirect is an outage on Neon (T2).
 *
 * The variable holds a current and a previous version, so each build must
 * serve both files, each with its own set, exactly, and nothing else under
 * the folder. Public keys only: no private key is set for these builds.
 *
 * Heavy (two production builds): not in the unit run. `npm run
 * test:jwks-served -w @mango/db`; CI runs it in its own job.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newKeyPair, type PublicJwk } from "../src/signer/keys.ts";

const REPO = join(import.meta.dirname, "../../..");
const NEXT = join(REPO, "node_modules", "next", "dist", "bin", "next");

const A = newKeyPair("served-test-a").publicJwk;
const B = newKeyPair("served-test-b").publicJwk;
const VARIABLE = {
  version: "v2",
  keys: [B],
  previous: { version: "v1", keys: [A, B] },
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

async function waitFor(url: string, child: ChildProcess, limitMs = 120_000) {
  const start = Date.now();
  for (;;) {
    if (child.exitCode !== null)
      throw new Error(`next start exited (${child.exitCode})`);
    try {
      await fetch(url, { redirect: "manual" });
      return;
    } catch {
      if (Date.now() - start > limitMs)
        throw new Error(`${url} never answered`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

const expectExactly = (
  served: { keys: Record<string, unknown>[] },
  set: PublicJwk[],
) => {
  expect(Object.keys(served)).toEqual(["keys"]);
  expect(served.keys).toHaveLength(set.length);
  expect(served.keys.map((k) => k.kid)).toEqual(set.map((k) => k.kid));
  for (const [i, k] of set.entries()) {
    expect(served.keys[i].x === k.x && served.keys[i].y === k.y).toBe(true);
    expect("d" in served.keys[i]).toBe(false);
    expect(Object.keys(served.keys[i]).sort()).toEqual(
      ["alg", "crv", "kid", "kty", "use", "x", "y"].sort(),
    );
  }
};

describe.each(["platform", "marketplace"])(
  "the %s app, built and served",
  (app) => {
    let server: ChildProcess;
    let base = "";

    beforeAll(async () => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        MW_JWKS: JSON.stringify(VARIABLE),
        // The marketplace prerenders with a database client; these point at a
        // closed loopback port, so no build here ever reaches a real project.
        NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "placeholder-not-a-key",
      };
      delete env.MW_JWT_PRIVATE_KEY;
      delete env.SUPABASE_SERVICE_ROLE_KEY;
      const build = spawnSync("npm", ["run", "build", "-w", `@mango/${app}`], {
        cwd: REPO,
        env,
        encoding: "utf8",
        shell: process.platform === "win32",
      });
      if (build.status !== 0)
        throw new Error(
          `the ${app} build failed:\n${(build.stdout + build.stderr).slice(-3000)}`,
        );
      expect(build.stdout).toContain("jwks: wrote /.well-known/jwks/v2.json");

      const port = await freePort();
      base = `http://127.0.0.1:${port}`;
      server = spawn(
        process.execPath,
        [NEXT, "start", "--port", String(port), "--hostname", "127.0.0.1"],
        {
          cwd: join(REPO, "apps", app),
          env,
          stdio: "ignore",
        },
      );
      await waitFor(`${base}/.well-known/jwks/v2.json`, server);
    }, 600_000);

    afterAll(() => {
      server?.kill();
    });

    it.each([
      ["v2", [B]],
      ["v1", [A, B]],
    ] as const)(
      "/.well-known/jwks/%s.json: 200, no redirect, exactly its set",
      async (version, set) => {
        const r = await fetch(`${base}/.well-known/jwks/${version}.json`, {
          redirect: "manual",
        });
        expect(r.status).toBe(200);
        expect(r.redirected).toBe(false);
        expect(r.headers.get("location")).toBeNull();
        expect(r.headers.get("content-type")).toMatch(/application\/json/);
        expectExactly(await r.json(), [...set]);
      },
    );

    it("answers the same with no Accept header and with a browser's", async () => {
      for (const accept of [undefined, "text/html,application/xhtml+xml"]) {
        const r = await fetch(`${base}/.well-known/jwks/v2.json`, {
          redirect: "manual",
          headers: accept ? { accept } : {},
        });
        expect(r.status).toBe(200);
        expect(r.headers.get("location")).toBeNull();
      }
    });

    it("serves nothing else under the folder: another version is a 404, never a redirect", async () => {
      for (const path of [
        "/.well-known/jwks/v3.json",
        "/.well-known/jwks/v0.json",
      ]) {
        const r = await fetch(`${base}${path}`, { redirect: "manual" });
        expect(r.headers.get("location")).toBeNull();
        expect(r.status).toBe(404);
      }
    });
  },
);
