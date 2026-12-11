/**
 * A supabase-js client on the Neon Data API (neon-move-plan.md, stage 5
 * build outline, row 5.1): the Neon side of every server factory. Only
 * `.from()`, `.rpc()` and `.schema()` reach anything: its fetch
 * (./fetch.ts) refuses every address outside MW_DATA_API_URL, so `.auth`,
 * `.storage` and `.functions` send nothing.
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
};

function settings(tokens: TokenSource, { url = dataApiUrl(), fetch }: Options) {
  if (!url.endsWith(REST))
    throw new Error("data path: the Data API's address must end in /rest/v1");
  return {
    base: url.slice(0, -REST.length),
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: { fetch: dataApiFetch({ baseUrl: url, tokens, fetch }) },
  };
}

/** A Neon-side client on the `public` schema. */
export function dataApiClient(tokens: TokenSource, options: Options = {}) {
  const { base, auth, global } = settings(tokens, options);
  return createClient<Database>(base, NO_KEY, { auth, global });
}

/** A Neon-side client on the `platform` schema. */
export function dataApiPlatformClient(
  tokens: TokenSource,
  options: Options = {},
) {
  const { base, auth, global } = settings(tokens, options);
  return createClient<Database, "platform">(base, NO_KEY, {
    db: { schema: "platform" },
    auth,
    global,
  });
}
