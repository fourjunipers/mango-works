// Through PostgREST, on the stack's own database (the one PostgREST serves):
// no token is refused, as on Neon; an anon token, a member's token and a
// service_role token each read what they should; another shop's member sees
// nothing of the first shop.
//
// The two shops are made here as the database's owner with fresh ids, so the
// test can run again on the same stack, and removed at the end with their
// users: a user left in the stack's main database has no Better Auth user
// beside it, which the apps' users-table test then reports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cacheFingerprint,
  roleToken as token,
  SCHEMA_FINGERPRINT_SQL,
  waitForRestReady,
} from "../testing/stack.mts";
import {
  migrate,
  rest,
  restAdminUrl,
  stackUrl,
  uuid,
  withClient,
} from "./helpers.mts";

const A = { tenant: uuid(), user: uuid(), product: uuid() };
const B = { tenant: uuid(), user: uuid(), product: uuid() };

beforeAll(async () => {
  // Loads the baseline if this database has none yet; else applies nothing.
  // Either way it ends with NOTIFY pgrst, so PostgREST reads the schema.
  await migrate(stackUrl());
  await withClient(stackUrl(), async (c) => {
    await c.query("begin");
    for (const [k, s] of [
      ["a", A],
      ["b", B],
    ] as const) {
      await c.query("insert into platform.users (id, email) values ($1, $2)", [
        s.user,
        `stack-test-${k}-${s.user}@example.test`,
      ]);
      await c.query(
        `insert into platform.tenants (id, name, slug, country, currency, locale)
         values ($1, $2, $3, 'PT', 'EUR', 'pt-PT')`,
        [s.tenant, `Stack test ${k}`, `stack-test-${k}-${s.tenant}`],
      );
      await c.query(
        `insert into platform.locations (tenant_id, name, is_default, timezone)
         values ($1, 'Main', true, 'Europe/Lisbon')`,
        [s.tenant],
      );
      await c.query(
        "insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')",
        [s.tenant, s.user],
      );
      await c.query(
        "insert into platform.products (id, tenant_id, name, type, tracking, vehicle_type) values ($1, $2, $3, 'vehicle', 'unit', 'motorbike')",
        [s.product, s.tenant, `Product ${k}`],
      );
    }
    await c.query("commit");
  });
  // PostgREST reloads its schema cache asynchronously after the NOTIFY (and
  // on a fresh volume only when its reconnect back-off ends): wait until it
  // holds the schema as it is, as the apps' test setup does.
  await waitForRestReady({
    adminUrl: restAdminUrl(),
    expected: await fingerprint(),
  });
}, 120_000);

afterAll(async () => {
  const tenants = [A.tenant, B.tenant];
  const users = [A.user, B.user];
  await withClient(stackUrl(), async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    // Audit rows refuse a delete (append-only); a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    await c.query(
      "delete from platform.audit_events where tenant_id = any($1::uuid[])",
      [tenants],
    );
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = any($1::uuid[])", [
      tenants,
    ]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [
      users,
    ]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [
      users,
    ]);
    await c.query("commit");
    const left = await c.query<{ n: number }>(
      "select count(*)::int as n from platform.users where id = any($1::uuid[])",
      [users],
    );
    expect(left.rows[0].n).toBe(0);
  });
}, 60_000);

/** SCHEMA_FINGERPRINT_SQL's rows on the stack's database. */
const fingerprint = () =>
  withClient(stackUrl(), async (c) =>
    (await c.query<{ x: string }>(SCHEMA_FINGERPRINT_SQL)).rows.map((r) => r.x),
  );

const both = `tenant_id=in.(${A.tenant},${B.tenant})`;
const products = (jwt: string, filter = both) =>
  rest(`/products?select=id,tenant_id&${filter}&order=id`, {
    jwt,
    profile: "platform",
  });

describe("the test setup's readiness signal (PR 2e)", () => {
  it("the catalog's fingerprint equals PostgREST's own schema cache, line for line", async () => {
    const r = await fetch(`${restAdminUrl()}/schema_cache`);
    expect(r.status).toBe(200);
    const have = cacheFingerprint(await r.json());
    const want = await fingerprint();
    expect(have).toEqual(want);
    // Not trivially: every exposed relation and routine is in it.
    expect(want.filter((x) => x.startsWith("R ")).length).toBeGreaterThan(50);
    expect(want.filter((x) => x.startsWith("F ")).length).toBeGreaterThan(100);
  });

  it("PostgREST's admin server, like every port of the stack, is published on loopback only", () => {
    const compose = readFileSync(
      join(import.meta.dirname, "compose.yaml"),
      "utf8",
    );
    const ports = [...compose.matchAll(/^\s*-\s*"([^"]*:\d+)"\s*$/gm)].map(
      (m) => m[1],
    );
    expect(ports.some((p) => p.endsWith(":3001"))).toBe(true);
    for (const p of ports) expect(p, p).toMatch(/^127\.0\.0\.1:/);
  });
});

describe("no token", () => {
  it("is refused (401), as on Neon: PostgREST has no anon role", async () => {
    const r = await rest("/stations?select=name_en");
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ code: "PGRST302" });
  });

  it("is refused for the platform schema too", async () => {
    expect((await rest("/products", { profile: "platform" })).status).toBe(401);
  });
});

describe("an anon token", () => {
  const jwt = token({ role: "anon" });

  it("reads the public reference tables", async () => {
    const s = await rest("/stations?select=name_en", { jwt });
    expect(s.status).toBe(200);
    expect(s.body).toHaveLength(182);
    const v = await rest("/vehicle_types?select=key&order=key", { jwt });
    expect(v.body).toEqual([
      { key: "atv" },
      { key: "boat" },
      { key: "car" },
      { key: "motorbike" },
      { key: "other" },
    ]);
  });

  it("cannot read the platform schema (no USAGE)", async () => {
    const r = await products(jwt);
    expect([401, 403]).toContain(r.status);
    expect(r.body).toMatchObject({ code: "42501" });
  });
});

describe("a member's token", () => {
  it("reads its own shop's products and not another shop's", async () => {
    const r = await products(token({ role: "authenticated", sub: A.user }));
    expect(r.status).toBe(200);
    expect(r.body).toEqual([{ id: A.product, tenant_id: A.tenant }]);
  });

  it("another shop's member sees nothing of the first shop", async () => {
    const jwt = token({ role: "authenticated", sub: B.user });
    expect((await products(jwt, `tenant_id=eq.${A.tenant}`)).body).toEqual([]);
    expect(
      (
        await rest(`/tenants?select=id&id=eq.${A.tenant}`, {
          jwt,
          profile: "platform",
        })
      ).body,
    ).toEqual([]);
    expect((await products(jwt)).body).toEqual([
      { id: B.product, tenant_id: B.tenant },
    ]);
  });

  it("a signed-in user with no membership sees no shop's products", async () => {
    const r = await products(token({ role: "authenticated", sub: uuid() }));
    expect(r.body).toEqual([]);
  });
});

describe("a service_role token", () => {
  it("sees past RLS: both shops' products", async () => {
    const r = await products(token({ role: "service_role" }));
    expect(r.status).toBe(200);
    expect(r.body).toEqual(
      [
        { id: A.product, tenant_id: A.tenant },
        { id: B.product, tenant_id: B.tenant },
      ].sort((x, y) => (x.id < y.id ? -1 : 1)),
    );
  });
});

describe("the exposed schemas", () => {
  it("are public and platform: platform_private is not served", async () => {
    const r = await rest("/order_counters", {
      jwt: token({ role: "service_role" }),
      profile: "platform_private",
    });
    expect(r.status).toBe(406);
    expect(r.body).toMatchObject({ code: "PGRST106" });
  });
});
