// Each kind of token the signer makes runs as its role through the local
// PostgREST, and the two with a user carry that user's `sub`
// (neon-move-plan.md §8b.9 row 4.1). Both keys of the stack's set are
// accepted (the rotation's overlap, T1 and T9).
//
// The check reads `current_user` and the request's `sub` inside the
// database, through a function made for this file only and dropped at its
// end (no migration: it exists only while this file runs; the stack's files
// run one at a time, so no other file sees it). Each role reaches a copy it
// may reach without any new schema grant: anon, authenticated and
// service_role the one in `public`; platform_server the one in `platform`,
// because it has no USAGE on `public` (Mark's option A, step 4.2's Neon-only
// step `20261221000200`). Each copy is granted only to the roles that call it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkedSession } from "../src/auth/checked.ts";
import { createSigner } from "../src/signer/core.ts";
import { forgeToken } from "../testing/forge.mts";
import {
  readStackKeys,
  SCHEMA_FINGERPRINT_SQL,
  waitForRestReady,
} from "../testing/stack.mts";
import {
  migrate,
  restAdminUrl,
  restUrl,
  stackUrl,
  withClient,
} from "./helpers.mts";

const keys = readStackKeys();
const USER = "11111111-2222-4333-8444-555555555555";
const FN = "mw_test_whoami";

async function reloaded() {
  const expected = await withClient(stackUrl(), async (c) => {
    await c.query("notify pgrst, 'reload schema'");
    return (await c.query<{ x: string }>(SCHEMA_FINGERPRINT_SQL)).rows.map(
      (r) => r.x,
    );
  });
  await waitForRestReady({ adminUrl: restAdminUrl(), expected });
}

beforeAll(async () => {
  await migrate(stackUrl());
  await withClient(stackUrl(), (c) =>
    c.query(`
      create or replace function public.${FN}() returns jsonb
      language sql stable as $$
        select jsonb_build_object(
          'role', current_user,
          'sub', current_setting('request.jwt.claims', true)::jsonb ->> 'sub')
      $$;
      revoke all on function public.${FN}() from public;
      grant execute on function public.${FN}()
        to anon, authenticated, service_role;
      create or replace function platform.${FN}() returns jsonb
      language sql stable as $$
        select jsonb_build_object(
          'role', current_user,
          'sub', current_setting('request.jwt.claims', true)::jsonb ->> 'sub')
      $$;
      revoke all on function platform.${FN}() from public;
      grant execute on function platform.${FN}() to platform_server;`),
  );
  await reloaded();
}, 120_000);

afterAll(async () => {
  await withClient(stackUrl(), (c) =>
    c.query(`
      drop function if exists public.${FN}();
      drop function if exists platform.${FN}();`),
  );
  await reloaded();
}, 120_000);

async function whoami(token: string | null, schema: "public" | "platform" = "public") {
  const r = await fetch(`${restUrl()}/rpc/${FN}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token && { authorization: `Bearer ${token}` }),
      "content-profile": schema,
      "accept-profile": schema,
    },
    body: "{}",
  });
  return {
    status: r.status,
    body: (await r.json()) as { role?: string; sub?: string | null },
  };
}

const session = () => checkedSession({ id: USER, email: null });

it("platform_server may use schema platform and not schema public (option A)", async () => {
  const rows = await withClient(
    stackUrl(),
    async (c) =>
      (
        await c.query<{ platform: boolean; public: boolean }>(`
        select
          has_schema_privilege('platform_server', 'platform', 'USAGE') as platform,
          has_schema_privilege('platform_server', 'public', 'USAGE') as public`)
      ).rows,
  );
  expect(rows).toEqual([{ platform: true, public: false }]);
});

describe.each([
  ["key A (the one the harness signs with)", keys.signing],
  ["key B (the set's second key)", keys.second],
])("%s", (_, key) => {
  const signer = createSigner(key);

  it("a user token runs as authenticated, with the user's sub", async () => {
    expect(await whoami(signer.userToken(session()))).toEqual({
      status: 200,
      body: { role: "authenticated", sub: USER },
    });
  });

  it("a platform_server token runs as platform_server, with the staff member's sub", async () => {
    expect(
      await whoami(signer.platformServerToken(session()), "platform"),
    ).toEqual({
      status: 200,
      body: { role: "platform_server", sub: USER },
    });
  });

  it("a service_role token runs as service_role, with no sub", async () => {
    expect(await whoami(signer.serviceRoleToken())).toEqual({
      status: 200,
      body: { role: "service_role", sub: null },
    });
  });

  it("an anon token runs as anon, with no sub", async () => {
    expect(await whoami(signer.anonToken())).toEqual({
      status: 200,
      body: { role: "anon", sub: null },
    });
  });
});

// The function above is granted to authenticated, so an answer would say so:
// a request is authenticated only by a token that says it.
describe("a request without claims never runs as authenticated", () => {
  it("no token, and a good signature over no role: refused, and the function never runs", async () => {
    const at = Math.floor(Date.now() / 1000);
    const noRole = forgeToken(
      { sub: USER, iat: at, exp: at + 60 },
      { header: { alg: "ES256", kid: keys.signing.kid }, key: keys.signing.privateKey },
    );
    for (const token of [null, noRole]) {
      const r = await whoami(token);
      expect([401, 403]).toContain(r.status);
      expect(r.body.role).toBeUndefined();
    }
  });

  it("the role itself, with no claims in the database, is nobody: no shop, no profile, no booking", async () => {
    const seen = await withClient(stackUrl(), async (c) => {
      await c.query("begin");
      try {
        await c.query("set local role authenticated");
        return (
          await c.query<{ n: string }>(`
            select (select count(*) from platform.tenants) + (select count(*) from platform.memberships)
              + (select count(*) from public.profiles) + (select count(*) from public.bookings) as n`)
        ).rows[0].n;
      } finally {
        await c.query("rollback");
      }
    });
    expect(Number(seen)).toBe(0);
  });
});
