// Through PostgREST, on the stack's own database (the one PostgREST serves):
// no token is refused, as on Neon; an anon token, a member's token and a
// service_role token each read what they should; another shop's member sees
// nothing of the first shop.
//
// The two shops are made here as the database's owner with fresh ids, so the
// test can run again on the same stack; they are left behind (a local stack
// is throwaway; CI's starts empty).
import { beforeAll, describe, expect, it } from "vitest";
import {
  migrate,
  rest,
  stackUrl,
  token,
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
  // PostgREST reloads its schema cache asynchronously after the NOTIFY.
  for (let k = 0; k < 50; k++) {
    const r = await rest("/stations?select=name_en&limit=1", {
      jwt: token({ role: "anon" }),
    });
    if (r.status === 200) break;
    await new Promise((res) => setTimeout(res, 200));
  }
}, 120_000);

const both = `tenant_id=in.(${A.tenant},${B.tenant})`;
const products = (jwt: string, filter = both) =>
  rest(`/products?select=id,tenant_id&${filter}&order=id`, {
    jwt,
    profile: "platform",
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
