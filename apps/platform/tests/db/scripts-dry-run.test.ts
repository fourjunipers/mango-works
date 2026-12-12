/**
 * The scripts on @mango/db/script (neon-move-plan.md row 5.4): each one's dry
 * run, on the stack this run has. The seed's reads the shops and the demo
 * users and writes nothing: on Supabase through its own keys, on the new
 * stack through its driver (tests/new-stack/seed.mts) with a proxy of its
 * own. The BSR pricing loader's target is staging alone, which no test
 * reaches: its dry run checks the target and keys and makes its client, and
 * sends nothing.
 *
 * DEMO_PASSWORD here is a test value: a dry run signs no one in.
 */
import { execFile } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { STAGING_REF } from "../../lib/seed-target";
import { serviceClient } from "./helpers";

const run = promisify(execFile);
const APP = join(import.meta.dirname, "../..");
const onNewStack = process.env.MW_DB_STACK === "new";
const TEST_PASSWORD = "dry-run-test-value";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

async function node(args: string[], env: NodeJS.ProcessEnv) {
  return run(
    process.execPath,
    [
      "--import",
      "./scripts/ts-resolve.mjs",
      "--env-file-if-exists=.env.local",
      ...args,
    ],
    { cwd: APP, env, timeout: 90_000 },
  );
}

/** What the seed would touch: platform rows that a run would add. */
async function counts() {
  const db = serviceClient();
  const out: Record<string, number> = {};
  for (const table of [
    "tenants",
    "memberships",
    "products",
    "orders",
  ] as const) {
    const { count, error } = await db
      .from(table)
      .select("*", { count: "exact", head: true });
    if (error) throw error;
    out[table] = count ?? 0;
  }
  return out;
}

describe("the seed's dry run", () => {
  it(`reads and writes nothing (${onNewStack ? "new stack, through its driver" : "Supabase, its own keys"})`, async () => {
    const before = await counts();
    const env = { ...process.env, DEMO_PASSWORD: TEST_PASSWORD };
    const { stdout } = onNewStack
      ? await node(["tests/new-stack/seed.mts", "--dry-run"], {
          ...env,
          // The suite's own proxy holds the usual port.
          MW_STACK_PROXY_PORT: String(await freePort()),
        })
      : await node(["scripts/seed.mts", "--dry-run"], env);
    expect(stdout).toMatch(/^Dry run, nothing written /m);
    expect(stdout).toMatch(
      /^ {2}shops there {2}\d+ of \d+; demo users there {2}\d+ of \d+$/m,
    );
    expect(stdout).toMatch(/^Dry run done: nothing written\.$/m);
    expect(await counts()).toEqual(before);
  }, 120_000);
});

describe("the BSR pricing loader's dry run", () => {
  const staging = {
    ...process.env,
    STAGING_SUPABASE_URL: `https://${STAGING_REF}.supabase.co`,
    STAGING_ANON_KEY: "dry-run-test-value",
    DEMO_PASSWORD: TEST_PASSWORD,
  };

  it("checks the target and keys, makes its client, sends nothing", async () => {
    const { stdout } = await node(
      ["scripts/load-bsr-pricing.mts", "--dry-run"],
      staging,
    );
    expect(stdout).toMatch(/\(dry run: nothing sent\)/);
    expect(stdout).toMatch(/Dry run done: nothing sent\.$/m);
  });

  it("is refused with --load", async () => {
    await expect(
      node(["scripts/load-bsr-pricing.mts", "--dry-run", "--load"], staging),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining("--load and --dry-run together"),
    });
  });

  it("still refuses any target but staging", async () => {
    await expect(
      node(["scripts/load-bsr-pricing.mts", "--dry-run"], {
        ...staging,
        STAGING_SUPABASE_URL: "http://127.0.0.1:54321",
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining("points at a local server"),
    });
  });
});
