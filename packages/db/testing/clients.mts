/**
 * `@mango/db/testing/clients`: the clients the apps' database tests and e2e
 * helpers make, with a key or a locally signed token (neon-move-plan.md row
 * 5.5). No file outside packages/db imports @supabase/* (ESLint,
 * `mango-entries/supabase-only-in-db`), so the test helpers make their
 * clients here.
 *
 * Test code only: ESLint refuses every @mango/db/testing* entry outside
 * tests, e2e helpers and test configs (`mango-entries/testing-only`). It
 * reads no environment variable and no key: the caller passes the address
 * and the key or token, as before. Nothing here signs; the tokens come from
 * ./stack.mts. Kept apart from stack.mts so that Playwright's helpers load
 * no signer and no pg.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../src/database.types.ts";

/** A test client on the public schema. */
export type TestDb = SupabaseClient<Database>;
/** A test client on the platform schema. */
export type TestPlatformDb = SupabaseClient<Database, "platform">;

export type TestClientOptions = {
  /** Sent in place of the global fetch (a token signed afresh per call, say). */
  fetch?: typeof globalThis.fetch;
};

/** No session is kept or refreshed: a test's client lives for one test run. */
const auth = { persistSession: false, autoRefreshToken: false };

const global = (options: TestClientOptions) =>
  options.fetch ? { global: { fetch: options.fetch } } : {};

/** A client on the public schema, with `key` (a key or a token). */
export function testClient(
  url: string,
  key: string,
  options: TestClientOptions = {},
): TestDb {
  return createClient<Database>(url, key, { auth, ...global(options) });
}

/** A client on the platform schema, with `key` (a key or a token). */
export function testPlatformClient(
  url: string,
  key: string,
  options: TestClientOptions = {},
): TestPlatformDb {
  return createClient<Database, "platform">(url, key, {
    auth,
    db: { schema: "platform" },
    ...global(options),
  });
}

/**
 * A platform-schema client with no database types, as the platform's e2e
 * helpers have always made theirs (e2e/shop-settings.ts): their specs pass
 * rows the generated types don't describe. Step 5.5 changed only where the
 * client is made, not its typing.
 */
export function untypedPlatformClient(
  url: string,
  key: string,
  options: TestClientOptions = {},
) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped on purpose (above)
  return createClient<any, "platform">(url, key, {
    auth,
    db: { schema: "platform" },
    ...global(options),
  });
}
