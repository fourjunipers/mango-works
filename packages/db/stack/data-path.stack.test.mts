// The four server factories' Neon side against the local new stack
// (neon-move-plan.md, stage 5 build outline, row 5.1). The real factories,
// the real signer (`@mango/db/signer`, around the stack's key A, as a site's
// MW_JWT_PRIVATE_KEY) and the real fetch, with the switch on:
//
// - each runs as its role, with the right `sub`, read through
//   public.request_settings() (20261224000100): server and platform-server
//   as the checked session's user, or anon with no session; public as anon;
//   admin as service_role;
// - exactlyOne() and atMostOne() through each, on 0, 1 and several rows.
//
// The Data API's address is the harness's proxy (/rest/v1 in front of
// PostgREST). It re-signs a token the stack's key set verifies with the
// same role and sub (testing/stack.mts, resignToken()), so what is read back
// is the factory's role and sub; a token it cannot verify goes up unchanged
// and PostgREST refuses it.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  dataPathEnv,
  readStackKeys,
  SCHEMA_FINGERPRINT_SQL,
  startRestProxy,
  waitForRestReady,
} from "../testing/stack.mts";
import { migrate, restAdminUrl, stackUrl, withClient } from "./helpers.mts";
import { checkedSession } from "../src/auth/checked.ts";

const state = vi.hoisted(() => ({ session: null as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => {
    throw new Error("the Neon side reads no cookies of its own");
  },
}));
// The sign-in helper's answer: the checked session of the user (or none).
vi.mock("../src/auth/server.ts", () => ({
  getSessionUser: async () => state.session,
}));

const USER = "6a1d6f0e-5b7c-4d8e-9f00-5e1f1a2b3c4d";
const signedIn = () => {
  state.session = checkedSession({ id: USER, email: null });
};
const signedOut = () => {
  state.session = null;
};

let proxy: Server | undefined;

beforeAll(async () => {
  readStackKeys();
  // Every migration, 20261224000100's request_settings() included, and
  // PostgREST's schema cache holding it (as roles.stack.test.mts waits).
  await migrate(stackUrl());
  const expected = await withClient(stackUrl(), async (c) => {
    await c.query("notify pgrst, 'reload schema'");
    return (await c.query<{ x: string }>(SCHEMA_FINGERPRINT_SQL)).rows.map(
      (r) => r.x,
    );
  });
  await waitForRestReady({ adminUrl: restAdminUrl(), expected });
  // The proxy on a free port, never the fixed default (55534): that port is
  // inside Linux's range for outgoing connections, and an earlier file's
  // connection held it once in CI (EADDRINUSE). As testing/stack-keys.test.mts.
  // Set before dataPathEnv(), which reads it for MW_DATA_API_URL.
  const free = createServer();
  await new Promise<void>((r) => free.listen(0, "127.0.0.1", r));
  const port = (free.address() as AddressInfo).port;
  await new Promise<void>((r) => free.close(() => r()));
  vi.stubEnv("MW_STACK_PROXY_PORT", String(port));
  for (const [name, value] of Object.entries(dataPathEnv()))
    vi.stubEnv(name, value);
  // Nothing of today's Supabase side is needed.
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
  proxy = await startRestProxy();
}, 120_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  // A beforeAll that failed leaves no proxy: one error, not two.
  if (!proxy) return;
  const open = proxy;
  open.closeAllConnections();
  await new Promise<void>((resolve) => open.close(() => resolve()));
});

type Settings = {
  role: string | null;
  sub: string | null;
  statement_timeout: string;
  role_setting: string;
};

/** Any of the four clients, as these tests use them (each has `.schema("public")`). */
type Client = ReturnType<typeof import("../src/admin.ts").createAdminClient>;

const FACTORIES = [
  {
    name: "server, signed in",
    before: signedIn,
    make: async () => (await import("../src/server.ts")).createClient(),
    role: "authenticated",
    sub: USER,
  },
  {
    name: "server, signed out",
    before: signedOut,
    make: async () => (await import("../src/server.ts")).createClient(),
    role: "anon",
    sub: null,
  },
  {
    name: "platform-server, signed in",
    before: signedIn,
    make: async () =>
      (await import("../src/platform-server.ts")).createClient(),
    role: "authenticated",
    sub: USER,
  },
  {
    name: "platform-server, signed out",
    before: signedOut,
    make: async () =>
      (await import("../src/platform-server.ts")).createClient(),
    role: "anon",
    sub: null,
  },
  {
    name: "public",
    before: signedIn,
    make: async () => (await import("../src/public.ts")).createPublicClient(),
    role: "anon",
    sub: null,
  },
  {
    name: "admin",
    before: signedIn,
    make: async () => (await import("../src/admin.ts")).createAdminClient(),
    role: "service_role",
    sub: null,
  },
] as const;

describe.each(FACTORIES)("the Neon side: $name", (f) => {
  const client = async () => {
    f.before();
    return (await f.make()) as unknown as Client;
  };

  it(`runs as ${f.role}, with ${f.sub ? "the user's" : "no"} sub (request_settings())`, async () => {
    const { data, error } = await (
      await client()
    )
      .schema("public")
      .rpc("request_settings");
    expect(error).toBeNull();
    expect(data as Settings).toEqual({
      role: f.role,
      sub: f.sub,
      statement_timeout: "8s",
      role_setting: f.role,
    });
  });

  it("exactlyOne() and atMostOne() on 0, 1 and several rows", async () => {
    const { exactlyOne, atMostOne } = await import("../src/rows.ts");
    const c = await client();
    const rows = () => c.schema("public").from("vehicle_types").select("key");

    const none = await exactlyOne(rows().eq("key", "no-such-type"));
    expect(none.error?.code).toBe("PGRST116");
    expect(none.data).toBeNull();
    const one = await exactlyOne(rows().eq("key", "boat"));
    expect(one.error).toBeNull();
    expect(one.data).toEqual({ key: "boat" });
    const several = await exactlyOne(rows());
    expect(several.error?.code).toBe("PGRST116");

    const noneAtMost = await atMostOne(rows().eq("key", "no-such-type"));
    expect(noneAtMost.error).toBeNull();
    expect(noneAtMost.data).toBeNull();
    const oneAtMost = await atMostOne(rows().eq("key", "car"));
    expect(oneAtMost.data).toEqual({ key: "car" });
    const severalAtMost = await atMostOne(rows());
    expect(severalAtMost.error?.code).toBe("PGRST116");
    expect(severalAtMost.data).toBeNull();
  });
});

describe("the Neon side refuses what it cannot sign", () => {
  it("no key for the signer: nothing is sent, the call answers the signer's error", async () => {
    vi.stubEnv("MW_JWT_PRIVATE_KEY", undefined);
    vi.resetModules();
    try {
      const { createAdminClient } = await import("../src/admin.ts");
      const { data, error } = await createAdminClient()
        .schema("public")
        .rpc("request_settings");
      expect(data).toBeNull();
      expect(error?.message).toMatch(/MW_JWT_PRIVATE_KEY is not set/);
    } finally {
      vi.stubEnv("MW_JWT_PRIVATE_KEY", dataPathEnv().MW_JWT_PRIVATE_KEY);
      vi.resetModules();
    }
  });
});
