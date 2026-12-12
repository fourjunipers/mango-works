/**
 * The data path's one fetch (neon-move-plan.md, stage 5 build outline, row
 * 5.1). Every Neon-side client hands this to supabase-js as its fetch, and
 * creates the client with `db: { retry: false }` (./client.ts), so this is
 * the only place a call is ever sent twice.
 *
 * - **A token on every call.** It asks its token source for one each time
 *   and throws, sending nothing, when there is none: the Data API refuses a
 *   request with no token (401, spike point 5), and it is never run as
 *   Neon's `anonymous`.
 * - **supabase-js's headers are never kept.** supabase-js has already set
 *   its own `Authorization` and `apikey` (its placeholder key) before this
 *   runs; both are overwritten with the token on every call, never "set if
 *   absent".
 * - **Only the Data API's address.** Anything outside the base address
 *   (another origin, a sibling path such as Auth's, Storage's or Edge
 *   Functions') is refused before a token is asked for, so a client's
 *   `.auth`, `.storage` or `.functions` can send nothing through it.
 * - **The retry rule, by status and code, never by message** (§8b.6):
 *
 *     | Answer                   | Method                    | Sent again      |
 *     | ------------------------ | ------------------------- | --------------- |
 *     | 401 PGRST301 / PGRST303  | any (an RPC too)          | once, new token |
 *     | 401, any code or none    | HEAD                      | once, new token |
 *     | 401, any other code      | GET, a write, an RPC      | never           |
 *     | 400 with no code         | GET, HEAD (not an RPC)    | once, new token |
 *     | 400 with no code         | a write, or any RPC       | never           |
 *     | 400 with a code          | any                       | never           |
 *     | 500, 503, 520, others    | any                       | never           |
 *     | the fetch rejects        | any                       | never           |
 *
 *   An RPC is any path under `/rpc/`, whatever its method. The code is read
 *   from the JSON body's `code`; a HEAD answer has no body, so its code is
 *   read from what it carries: PostgREST's `Proxy-Status: PostgREST;
 *   error=<code>` header. **A HEAD 401 is sent once more whatever its code
 *   or headers** (Mark's decision D3, 12 Dec 2026, from the 5.0 trials: on
 *   Neon's Data API a HEAD error carries no readable code, no body and no
 *   Proxy-Status to rely on, so under the old rule every count with a
 *   refused token failed outright). A HEAD 400 without the header reads as
 *   having no code, which the 400 row allows for a read. A body that cannot be sent
 *   twice (a stream) is never sent again. A retry asks the source's
 *   `retryToken()`, which is never the kept anon token (the signer's
 *   freshAnonToken()).
 */

export type TokenSource = {
  /** The token for a first send. Throws, or returns nothing, when there is none. */
  token(): string | Promise<string>;
  /** A new token for the one retry: never the kept anon token. */
  retryToken(): string | Promise<string>;
};

/** 401 codes for a token the Data API refused before running anything. */
const RETRY_401 = new Set(["PGRST301", "PGRST303"]);
const READS = new Set(["GET", "HEAD"]);

type Base = { origin: string; path: string };

/** The base address, parsed once: origin and path, no trailing slash. */
export function parseDataApiUrl(baseUrl: string): Base {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("data path: the Data API's address is not an address");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("data path: the Data API's address is not http(s)");
  if (url.search || url.hash || url.username || url.password)
    throw new Error(
      "data path: the Data API's address has a query, fragment or user part",
    );
  return { origin: url.origin, path: url.pathname.replace(/\/+$/, "") };
}

/** The call's address, if it is the base or under it; otherwise throws. */
function within(input: unknown, base: Base): URL {
  if (typeof input !== "string" && !(input instanceof URL))
    throw new Error(
      "data path: send an address and options, not a Request object",
    );
  const text = String(input);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("data path: the call's address is not an address");
  }
  // The raw text too: URL folds "a/../b" before the path can be compared.
  if (/(^|\/)\.\.?(\/|$)/.test(text.split(/[?#]/)[0]))
    throw new Error("data path: the call's address climbs with . or ..");
  const inside =
    url.origin === base.origin &&
    (url.pathname === base.path || url.pathname.startsWith(`${base.path}/`));
  if (!inside)
    throw new Error(
      "data path: refused an address outside the Data API's (only the Data API is reached through this fetch)",
    );
  return url;
}

async function tokenFrom(get: () => string | Promise<string>): Promise<string> {
  const token = await get();
  if (typeof token !== "string" || token === "")
    throw new Error("data path: no token, so nothing is sent");
  return token;
}

/** A body that can be sent again unchanged (supabase-js sends a string). */
const resendable = (body: unknown) =>
  body === undefined || body === null || typeof body === "string";

/** The code in `Proxy-Status: PostgREST; error=PGRST301`, or null. */
function proxyStatusCode(res: Response): string | null {
  const value = res.headers.get("proxy-status");
  if (!value) return null;
  const m = /(?:^|;)[ \t]*error=("?)([A-Za-z0-9]+)\1[ \t]*(?:;|$)/.exec(value);
  return m ? m[2] : null;
}

/**
 * The answer's error code: the JSON body's `code` (read from a clone, so the
 * caller still gets the body), or, for HEAD, the Proxy-Status header; null
 * when it carries none.
 */
async function codeOf(res: Response, method: string): Promise<string | null> {
  if (method === "HEAD") return proxyStatusCode(res);
  let text: string;
  try {
    text = await res.clone().text();
  } catch {
    return null;
  }
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === "object" && body !== null && "code" in body) {
      const code = (body as { code: unknown }).code;
      return typeof code === "string" && code !== "" ? code : null;
    }
  } catch {
    // Not JSON: no code in the body.
  }
  return null;
}

async function shouldRetry(
  res: Response,
  method: string,
  rpc: boolean,
): Promise<boolean> {
  if (res.status === 401) {
    // D3: a HEAD 401 carries no code we can rely on: once more, always.
    if (method === "HEAD") return true;
    const code = await codeOf(res, method);
    return code !== null && RETRY_401.has(code);
  }
  if (res.status === 400) {
    if (!READS.has(method) || rpc) return false;
    return (await codeOf(res, method)) === null;
  }
  return false;
}

export function dataApiFetch({
  baseUrl,
  tokens,
  fetch: send = globalThis.fetch,
}: {
  /** The Data API's REST address, ending in /rest/v1 (MW_DATA_API_URL). */
  baseUrl: string;
  tokens: TokenSource;
  fetch?: typeof globalThis.fetch;
}): typeof globalThis.fetch {
  const base = parseDataApiUrl(baseUrl);

  const dataFetch = async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ): Promise<Response> => {
    const url = within(input, base);
    const method = (init.method ?? "GET").toUpperCase();
    const rpc = url.pathname.startsWith(`${base.path}/rpc/`);
    const withToken = (token: string): RequestInit => {
      const headers = new Headers(init.headers);
      headers.set("authorization", `Bearer ${token}`);
      headers.set("apikey", token);
      return { ...init, method, headers };
    };

    const first = await send(
      url.href,
      withToken(await tokenFrom(tokens.token)),
    );
    if (!resendable(init.body) || !(await shouldRetry(first, method, rpc)))
      return first;
    const token = await tokenFrom(tokens.retryToken);
    await first.body?.cancel().catch(() => {});
    return send(url.href, withToken(token));
  };
  return dataFetch as typeof globalThis.fetch;
}
