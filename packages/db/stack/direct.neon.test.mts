// The direct entry on a real Neon project (neon-move-plan.md row 5.4, step
// 5.0 D1): BY HAND, never in CI, never against staging or live. Only a
// throwaway project Mark makes for it (Free, Singapore, Postgres 17), its app
// database made ICU en-US from template0 (never neondb), reached as its owner
// through the POOLED address. The address comes from an env file that is
// never committed:
//   MW_DIRECT_DATABASE_URL   the owner's pooled address of the app database
//   MW_DIRECT_NEON_THROWAWAY=yes
//   npm run test:neon:direct -w @mango/db   (with node --env-file=<that file>)
//
// What it shows:
//   1. the bootstrap's roles made by the owner, without the D1 grant: the
//      entry's switch to service_role is refused with 42501;
//   2. the bootstrap's D1 line, run twice (harmless), then: the callback runs
//      as service_role with the constant claims, and the next transaction on
//      the pool is the owner's again with no claims, after a commit and after
//      a rollback;
//   3. a callback whose DO block sets the role for the session
//      (`set_config('role', 'authenticated', false)`, service_role put back
//      locally) commits, and no transaction after it, on 20 pooled
//      connections at once, finds a backend left as authenticated or with
//      claims (step 5.0 (4): a session set reached 20 of 20 other pooled
//      clients; the entry sets the session back before the commit).
// It leaves the roles and the grant in place: the project is thrown away.
// Nothing it prints names the address or an error's text.
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { directAddress, type DirectConfig } from "../src/direct/address.ts";
import { directPool, runAs, type DirectPool } from "../src/direct/index.ts";
import { probe } from "../src/direct/pool.ts";
import { BOOTSTRAP } from "./helpers.mts";

const CLAIMS = '{"role":"service_role"}';

function throwawayConfig(): DirectConfig {
  if (process.env.MW_DIRECT_NEON_THROWAWAY !== "yes")
    throw new Error(
      "Set MW_DIRECT_NEON_THROWAWAY=yes: this runs only on a throwaway Neon project.",
    );
  const a = directAddress();
  if (!a.ok) throw new Error(a.message);
  const host = String(a.config.host);
  if (!host.endsWith(".neon.tech"))
    throw new Error("MW_DIRECT_DATABASE_URL is not a Neon address.");
  if (!host.split(".")[0].endsWith("-pooler"))
    throw new Error("MW_DIRECT_DATABASE_URL is not the pooled address.");
  if (a.config.database === "neondb")
    throw new Error(
      "MW_DIRECT_DATABASE_URL names neondb: use the app database.",
    );
  return a.config;
}

/** The bootstrap's first block: the roles a token may name, no grants. */
function bootstrapRoles(): string {
  const sql = readFileSync(BOOTSTRAP, "utf8");
  const start = sql.indexOf("do $$");
  const end = sql.indexOf("$$;", start) + 3;
  const block = sql.slice(start, end);
  expect(block).toMatch(/'service_role', true/);
  return block;
}

function bootstrapGrant(): string {
  const lines = readFileSync(BOOTSTRAP, "utf8")
    .split("\n")
    .filter((l) => /^grant service_role to current_user\b/.test(l));
  expect(lines).toEqual([
    "grant service_role to current_user with inherit false, set true;",
  ]);
  return lines[0];
}

let config: DirectConfig;
let owner: string;
const pools: DirectPool[] = [];

async function asOwner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ ...config, keepAlive: true });
  c.on("error", () => {});
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

function pool(max = 1) {
  const p = directPool(config, { max });
  pools.push(p);
  return p;
}

beforeAll(async () => {
  config = throwawayConfig();
  owner = await asOwner(async (c) => {
    const role = (await c.query("select current_user::text as r")).rows[0].r;
    await c.query(bootstrapRoles());
    // A grant from an earlier run is taken back, so step 1 starts clean.
    await c.query("revoke service_role from current_user");
    return role;
  });
});

afterAll(async () => {
  for (const p of pools) await p.end().catch(() => {});
});

describe("on Neon, as the owner, through the pooled address", () => {
  it("without the bootstrap's grant the switch is refused with 42501", async () => {
    let ran = false;
    await expect(
      runAs(pool(), "service_role", async () => {
        ran = true;
      }),
    ).rejects.toMatchObject({ code: "42501", message: "direct: 42501" });
    expect(ran).toBe(false);
  });

  it("with it (run twice), the callback runs as service_role and the pool is the owner's again after", async () => {
    const line = bootstrapGrant();
    await asOwner(async (c) => {
      await c.query(line);
      await c.query(line);
    });
    const p = pool();
    const inside = await runAs(p, "service_role", async (db) => {
      const { rows } = await db.query<{ who: string; claims: string }>(
        `select current_user::text as who,
                current_setting('request.jwt.claims', true) as claims`,
      );
      return rows[0];
    });
    expect(inside).toEqual({ who: "service_role", claims: CLAIMS });
    expect(await probe(p)).toMatchObject({ who: owner, claims: "" });

    await expect(
      runAs(p, "service_role", async (db) => {
        await db.query("select 1/0");
      }),
    ).rejects.toMatchObject({ code: "22012" });
    expect(await probe(p)).toMatchObject({ who: owner, claims: "" });
  });

  it("a DO block's session-level role is set back before the commit: no pooled backend after it is left dirty", async () => {
    const p = pool();
    await runAs(p, "service_role", (db) =>
      db.query(
        "do $$ begin perform set_config('role', 'authenticated', false); perform set_config('role', 'service_role', true); end $$",
      ),
    );
    // The next transactions of the owner role, on 20 pooled connections at
    // once, so the pooler hands out the backend that ran it among others.
    const wide = pool(20);
    const seen = await Promise.all(
      Array.from({ length: 20 }, () => probe(wide)),
    );
    for (const s of seen) expect(s).toMatchObject({ who: owner, claims: "" });
  });

  it("a session set and any other role are refused through the entry", async () => {
    const p = pool();
    await expect(
      runAs(p, "service_role", (db) => db.query("set role authenticated")),
    ).rejects.toMatchObject({ code: "statement_refused" });
    await expect(
      runAs(p, "authenticated" as "service_role", async () => {}),
    ).rejects.toMatchObject({ code: "role_refused" });
    expect(await probe(p)).toMatchObject({ who: owner, claims: "" });
  });
});
