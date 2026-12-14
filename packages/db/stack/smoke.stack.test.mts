// The smoke checks against the local new stack (neon-move-plan.md, stage 5
// build outline, row 5.6): the real factories, the real signer around the
// stack's key A, the real fetch, the switch on, as data-path.stack.test.mts
// sets them up. Each check passes as it should, and fails on the answers it
// must fail on. The Neon-branch list runs here too, through the direct
// entry on the stack's own database (the runner runs it against Neon).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  dataPathEnv,
  readStackKeys,
  roleToken,
  SCHEMA_FINGERPRINT_SQL,
  startRestProxy,
  waitForRestReady,
} from "../testing/stack.mts";
import { migrate, restAdminUrl, stackUrl, withClient } from "./helpers.mts";
import { checkedSession } from "../src/auth/checked.ts";
import {
  directAddress,
  directPool,
  type DirectPool,
} from "../src/direct/index.ts";

const state = vi.hoisted(() => ({ session: null as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => {
    throw new Error("the Neon side reads no cookies of its own");
  },
}));
vi.mock("../src/auth/server.ts", () => ({
  getSessionUser: async () => state.session,
}));

const ADMIN = randomUUID();
const NIL = "00000000-0000-0000-0000-000000000000";

let proxy: Server | undefined;
let pool: DirectPool | undefined;

beforeAll(async () => {
  readStackKeys();
  await migrate(stackUrl());
  const expected = await withClient(stackUrl(), async (c) => {
    await c.query("notify pgrst, 'reload schema'");
    return (await c.query<{ x: string }>(SCHEMA_FINGERPRINT_SQL)).rows.map(
      (r) => r.x,
    );
  });
  await waitForRestReady({ adminUrl: restAdminUrl(), expected });
  const free = createServer();
  await new Promise<void>((r) => free.listen(0, "127.0.0.1", r));
  const port = (free.address() as AddressInfo).port;
  await new Promise<void>((r) => free.close(() => r()));
  vi.stubEnv("MW_STACK_PROXY_PORT", String(port));
  for (const [name, value] of Object.entries(dataPathEnv()))
    vi.stubEnv(name, value);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
  proxy = await startRestProxy();
  const a = directAddress({ MW_DIRECT_DATABASE_URL: stackUrl() });
  if (!a.ok) throw new Error("the stack's address is not a direct address");
  pool = directPool(a.config, { max: 4 });
}, 120_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await pool?.end();
  if (!proxy) return;
  const open = proxy;
  open.closeAllConnections();
  await new Promise<void>((resolve) => open.close(() => resolve()));
});

const live = () => import("../src/smoke/live.ts");
const judge = () => import("../src/smoke/judge.ts");
const restBase = () => dataPathEnv().MW_DATA_API_URL;

describe("the live-safe checks", () => {
  it("all pass for a signed-in admin, each with its detail", async () => {
    state.session = checkedSession({ id: ADMIN, email: null });
    const answer = await (await live()).runLiveChecks();
    expect(answer).toEqual({
      ran: true,
      results: [
        { id: "no_token", pass: true, detail: "HTTP 401" },
        { id: "anon_read", pass: true, detail: "1 row" },
        {
          id: "timeout_anon",
          pass: true,
          detail: "ran as anon, statement_timeout 8s",
        },
        {
          id: "timeout_authenticated",
          pass: true,
          detail: "ran as authenticated, statement_timeout 8s",
        },
        {
          id: "timeout_service_role",
          pass: true,
          detail: "ran as service_role, statement_timeout 8s",
        },
        { id: "price_writer_refused", pass: true, detail: "refused 42501" },
      ],
    });
  });

  it("signed out, the authenticated reading fails: it ran as anon", async () => {
    state.session = null;
    const answer = await (await live()).runLiveChecks();
    if (!answer.ran) throw new Error("did not run");
    expect(
      answer.results.find((r) => r.id === "timeout_authenticated"),
    ).toEqual({
      id: "timeout_authenticated",
      pass: false,
      detail: "ran as anon, statement_timeout 8s",
    });
  });

  it("with the switch off, nothing runs", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "supabase");
    try {
      expect(await (await live()).runLiveChecks()).toEqual({ ran: false });
    } finally {
      vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    }
  });

  it("(a) fails on the same read sent with a token: 200", async () => {
    const res = await fetch(`${restBase()}/vehicle_types?select=key&limit=1`, {
      headers: { authorization: `Bearer ${roleToken({ role: "anon" })}` },
    });
    await res.body?.cancel();
    expect((await judge()).judgeNoToken(res.status)).toEqual({
      pass: false,
      detail: "HTTP 200",
    });
  });

  it("(b) fails on a public table whose rows anon may not see", async () => {
    const { createPublicClient } = await import("../src/public.ts");
    const a = await createPublicClient()
      .from("shop_invites")
      .select("id")
      .limit(1);
    expect((await judge()).judgeAnonRead(a)).toEqual({
      pass: false,
      detail: "0 rows",
    });
  });

  it("(c) fails when the reading ran as another role", async () => {
    const { createPublicClient } = await import("../src/public.ts");
    const a = await createPublicClient()
      .schema("public")
      .rpc("request_settings");
    expect((await judge()).judgeTimeout("service_role", a)).toEqual({
      pass: false,
      detail: "ran as anon, statement_timeout 8s",
    });
  });

  it("(d) fails when the call is let in: service_role answers not_found, platform_server not_allowed", async () => {
    const { judgeRefused } = await judge();
    const args = {
      p_tenant_id: NIL,
      p_order_id: NIL,
      p_rental_id: NIL,
      p_request: { priced_as: "booked" },
    };
    const { createAdminClient } = await import("../src/admin.ts");
    expect(
      judgeRefused(
        await createAdminClient().schema("platform").rpc("cancel_rental", args),
      ),
    ).toEqual({ pass: false, detail: "answered ok: false, not_found" });

    const { dataApiPlatformClient } = await import("../src/data-api/client.ts");
    const platformServer = dataApiPlatformClient({
      token: async () => roleToken({ role: "platform_server", sub: ADMIN }),
      retryToken: async () =>
        roleToken({ role: "platform_server", sub: ADMIN }),
    });
    expect(
      judgeRefused(await platformServer.rpc("cancel_rental", args)),
    ).toEqual({ pass: false, detail: "answered ok: false, not_allowed" });
  });
});

describe("the Neon-branch checks (here on the stack's own database)", () => {
  // The runner makes this gate with checkBranchTarget() from its env file
  // and the same run's live-safe answer (smoke/target.mts); the stack is no
  // Neon branch, so the test gives it. It can only reach the local stack:
  // stackUrl() refuses any address but loopback (helpers.mts, step 5.7).
  const GATE = { ok: true, scope: "branch" } as const;

  it("refuses to run, and touches nothing, without the branch gate", async () => {
    const { runBranchChecks, smokeShop } =
      await import("../src/smoke/branch-only.ts");
    const untouched = new Proxy({} as DirectPool, {
      get: () => {
        throw new Error("the pool was used");
      },
    });
    const refusal = { ok: false, reason: "an address names staging" } as const;
    await expect(runBranchChecks(untouched, refusal)).rejects.toThrow(
      "refused: an address names staging",
    );
    await expect(smokeShop(untouched, refusal)).rejects.toThrow(
      "refused: an address names staging",
    );
    await expect(
      runBranchChecks(untouched, { ok: true } as never),
    ).rejects.toThrow("refused: not the branch gate");
  });

  it("all pass; the held lock answers 55P03 between 6 and 8 s", async () => {
    const { runBranchChecks } = await import("../src/smoke/branch-only.ts");
    const results = await runBranchChecks(pool!, GATE);
    expect(results.map(({ id, pass }) => ({ id, pass }))).toEqual([
      { id: "exactly_one_none", pass: true },
      { id: "exactly_one_several", pass: true },
      { id: "at_most_one_none", pass: true },
      { id: "at_most_one_several", pass: true },
      { id: "held_lock", pass: true },
    ]);
    expect(results[4].detail).toMatch(/^55P03 after [67]\.\d s$/);
  });

  it("a second run makes no second shop", async () => {
    const count = () =>
      withClient(
        stackUrl(),
        async (c) =>
          (
            await c.query<{ n: string }>(
              `select (select count(*) from platform.tenants where slug = 'smoke-held-lock')
              || '/' || (select count(*) from platform.products p join platform.tenants t on t.id = p.tenant_id where t.slug = 'smoke-held-lock')
              || '/' || (select count(*) from platform.units u join platform.tenants t on t.id = u.tenant_id where t.slug = 'smoke-held-lock') as n`,
            )
          ).rows[0].n,
      );
    const { smokeShop } = await import("../src/smoke/branch-only.ts");
    await smokeShop(pool!, GATE);
    expect(await count()).toBe("1/1/1");
  });

  it("fails as it should: one row is not refused, and an unheld call answers at once", async () => {
    const { judgeRows, judgeHeldLock } = await judge();
    const { exactlyOne } = await import("../src/rows.ts");
    const { createPublicClient } = await import("../src/public.ts");
    expect(
      judgeRows(
        "refused",
        await exactlyOne(
          createPublicClient()
            .from("vehicle_types")
            .select("key")
            .eq("key", "car"),
        ),
      ),
    ).toEqual({ pass: false, detail: "answered a row" });

    const { smokeShop } = await import("../src/smoke/branch-only.ts");
    const shop = await smokeShop(pool!, GATE);
    const { createAdminClient } = await import("../src/admin.ts");
    const started = performance.now();
    const { error } = await createAdminClient()
      .schema("platform")
      .rpc("move_unit", {
        p_tenant_id: shop.tenantId,
        p_unit_id: shop.unitId,
        p_product_id: shop.productId,
        p_location_id: shop.locationId,
      });
    const verdict = judgeHeldLock({
      code: error ? (error.code ?? "") : null,
      ms: performance.now() - started,
    });
    expect(verdict.pass).toBe(false);
    expect(verdict.detail).toMatch(/^no error after \d\.\d s$/);
  });
});
