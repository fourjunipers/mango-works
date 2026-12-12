/**
 * The Neon side of @mango/db/price-writer (neon-move-plan.md, stage 5
 * build outline, row 5.3; §8a point 7). Loaded by ../price-writer.ts only
 * with the switch on.
 *
 * - **The checked session, or nothing.** getSessionUser() is read once;
 *   with no session it throws: no token is signed and nothing is sent. It
 *   never falls back to the anon token (Fable's design read, 12 Dec 2026).
 * - **platform_server on every call.** A new token (sub = the staff
 *   member, 60 s) for each call and for its one retry
 *   (./tokens.ts, platformServerTokens()), on the `platform` schema.
 * - **Its fetch lets one thing through:** `POST <MW_DATA_API_URL>/rpc/<one
 *   of the 14>` on the `platform` schema, with no query and no fragment
 *   (priceWriterGuard()). The client's types are erased at run time, so
 *   this is the check that holds; it runs in front of the data path's
 *   fetch, before a token is asked for. Behind it, 5.1's fetch applies the
 *   retry rule (an RPC's 400 or 500 is never sent again).
 */
import { getSessionUser } from "../auth/server";
import { dataApiUrl } from "../env";
import { isPriceWriter } from "../price-writers";
import { dataApiPlatformClient } from "./client";
import { parseDataApiUrl } from "./fetch";
import { platformServerTokens } from "./tokens";

const NAME = /^[a-z_]+$/;

function refuse(why: string): never {
  throw new Error(`price writer: ${why}; nothing is sent`);
}

/**
 * In front of the data path's fetch: refuses everything but `POST
 * /rpc/<one of the 14>` on the platform schema under the base address.
 */
export function priceWriterGuard(baseUrl: string) {
  const base = parseDataApiUrl(baseUrl);
  return (inner: typeof globalThis.fetch): typeof globalThis.fetch =>
    (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (typeof input !== "string" && !(input instanceof URL))
        refuse("send an address and options, not a Request object");
      const text = String(input);
      // The raw text: URL drops an empty "?" and folds "a/../b".
      if (/[?#]/.test(text)) refuse("a query or fragment");
      let url: URL;
      try {
        url = new URL(text);
      } catch {
        refuse("the call's address is not an address");
      }
      const prefix = `${base.path}/rpc/`;
      const name = url.pathname.startsWith(prefix)
        ? url.pathname.slice(prefix.length)
        : null;
      if (
        url.origin !== base.origin ||
        name === null ||
        !NAME.test(name) ||
        !isPriceWriter(name) ||
        text !== `${base.origin}${prefix}${name}`
      )
        refuse("only the 14 price-writing functions are called through it");
      if ((init.method ?? "GET").toUpperCase() !== "POST")
        refuse("only POST");
      if (new Headers(init.headers).get("content-profile") !== "platform")
        refuse("only the platform schema");
      return inner(url.href, init);
    }) as typeof globalThis.fetch;
}

/** The platform-schema client for the checked session's staff member. */
export async function sessionPriceWriter(
  options: { url?: string; fetch?: typeof globalThis.fetch } = {},
) {
  const session = await getSessionUser();
  if (!session)
    throw Object.assign(
      new Error("price writer: no session, so no token and nothing is sent"),
      { code: "no_session" },
    );
  const url = options.url ?? dataApiUrl();
  return dataApiPlatformClient(platformServerTokens(session), {
    url,
    fetch: options.fetch,
    guard: priceWriterGuard(url),
  });
}
