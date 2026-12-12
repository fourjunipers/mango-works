/**
 * A supabase-js client on the Neon Data API (neon-move-plan.md, stage 5
 * build outline, row 5.1): the Neon side of every server factory. Only
 * `.from()`, `.rpc()` and `.schema()` reach anything: its fetch
 * (./fetch.ts) refuses every address outside MW_DATA_API_URL, so `.auth`,
 * `.storage` and `.functions` send nothing.
 *
 * **supabase-js's own retry is off** (`db: { retry: false }`, Fable's
 * design read F1): @supabase/postgrest-js 2.118.0 sends GET, HEAD and
 * OPTIONS again by itself, up to 3 times, on a 503, a 520 or a rejected
 * fetch, by method alone (an RPC sent by GET, and this fetch's own "no
 * token" throw, included). The data path's fetch is the only place a call
 * is sent twice, by its own rule. client.test.ts counts what reaches the
 * fetch, so a later version that retries by another road fails it.
 *
 * supabase-js wants a key; it gets a placeholder, which it puts in
 * `apikey` and `Authorization`, and the fetch overwrites both with the
 * signer's token on every call.
 */
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../database.types";
import { dataApiUrl } from "../env";
import { dataApiFetch, type TokenSource } from "./fetch";

/** Not a key: supabase-js refuses an empty one, and the fetch overwrites it. */
const NO_KEY = "mango-data-api-no-key";
const REST = "/rest/v1";

type Options = {
  /** Default: MW_DATA_API_URL (read only now, with the switch on). */
  url?: string;
  /** Default: the global fetch. Tests hand in a fake. */
  fetch?: typeof globalThis.fetch;
  /**
   * Put in front of the data path's fetch, so it runs first: it may refuse
   * a call before a token is asked for (the price writer's, row 5.3).
   */
  guard?: (dataFetch: typeof globalThis.fetch) => typeof globalThis.fetch;
};

function settings(
  tokens: TokenSource,
  { url = dataApiUrl(), fetch, guard }: Options,
) {
  if (!url.endsWith(REST))
    throw new Error("data path: the Data API's address must end in /rest/v1");
  const base = url.slice(0, -REST.length);
  const guarded = guard ?? ((f: typeof globalThis.fetch) => f);
  return [
    base,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: { fetch: guarded(dataApiFetch({ baseUrl: url, tokens, fetch })) },
    },
  ] as const;
}

/** A Neon-side client on the `public` schema. */
export function dataApiClient(tokens: TokenSource, options: Options = {}) {
  const [base, rest] = settings(tokens, options);
  return createClient<Database>(base, NO_KEY, {
    ...rest,
    db: { retry: false },
  });
}

/** A Neon-side client on the `platform` schema. */
export function dataApiPlatformClient(
  tokens: TokenSource,
  options: Options = {},
) {
  const [base, rest] = settings(tokens, options);
  return createClient<Database, "platform">(base, NO_KEY, {
    ...rest,
    db: { schema: "platform", retry: false },
  });
}
