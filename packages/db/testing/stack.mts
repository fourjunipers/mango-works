// The database tests' stack switch (neon-move-plan.md §4, PR 2e). Test code
// only: no app imports this, and nothing here signs a token outside a test.
//
// MW_DB_STACK picks the stack the apps' database tests run on:
//   supabase (the default)  the local Supabase stack (`npx supabase start`)
//   new                     the new stack (packages/db/stack: Postgres and
//                           PostgREST, as Neon and its Data API run them)
//
// On the new stack there is no auth server. Every token a test sends is made
// by the signer (src/signer/core.ts) around the stack's own key A, from the
// key set stack/make-keys.mts makes at each start (git-ignored stack/.env;
// neon-move-plan.md §8b.9 row 4.1). A user is a row in a stand-in table whose
// triggers run the four feeder functions (test-setup/users-stand-in.sql), and
// a small proxy serves PostgREST under /rest/v1, where supabase-js and the
// apps' own factories look for it. The proxy also signs each request's token
// afresh (startRestProxy()), as stage 5's factories will.
import { execFileSync } from "node:child_process";
import { createPublicKey, randomUUID, verify } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import pg from "pg";
import { checkedSession } from "../src/auth/checked.ts";
import { createSigner, type Signer } from "../src/signer/core.ts";
import {
  parsePrivateKey,
  type PublicJwk,
  type SigningKey,
} from "../src/signer/keys.ts";
import { forgeToken } from "./forge.mts";

export type Stack = "supabase" | "new";

/** The stack the database tests run on. Anything but the two names is refused. */
export function dbStack(env: NodeJS.ProcessEnv = process.env): Stack {
  const value = env.MW_DB_STACK ?? "supabase";
  if (value !== "supabase" && value !== "new")
    throw new Error(`MW_DB_STACK must be "supabase" or "new", not "${value}"`);
  return value;
}

export const onNewStack = (env: NodeJS.ProcessEnv = process.env) =>
  dbStack(env) === "new";

/**
 * The 14 price-writing functions (neon-move-plan.md §8a point 7): on the new
 * stack only `platform_server` (and `service_role`) may call them, with the
 * staff member's id as the token's `sub`.
 */
export const PRICE_WRITERS = [
  "create_order",
  "hold_order",
  "reserve_order",
  "save_order",
  "add_to_order",
  "change_rental_dates",
  "cancel_rental",
  "return_rental",
  "extend_rental",
  "swap_rental_unit",
  "return_early",
  "edit_return_time",
  "change_late_charge",
  "swap_order_coupon",
] as const;
export type PriceWriter = (typeof PRICE_WRITERS)[number];

export const isPriceWriter = (name: string): name is PriceWriter =>
  (PRICE_WRITERS as readonly string[]).includes(name);

// ------------------------------------------------------------- addresses

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])$/;

/**
 * Refuses anything but a loopback address: the database tests create and
 * delete users and shops, so they never run against a hosted database.
 */
export function assertLocal(address: string | undefined, what: string): URL {
  let url: URL;
  try {
    url = new URL(address ?? "");
  } catch {
    throw new Error(
      `${what} is not set or not an address: DB tests only run against a local stack (127.0.0.1)`,
    );
  }
  if (!LOCAL.test(url.hostname))
    throw new Error(
      `${what} is ${url.hostname}: DB tests only run against a local stack (127.0.0.1)`,
    );
  return url;
}

/** The new stack's addresses, each checked to be local. */
export function newStack(env: NodeJS.ProcessEnv = process.env) {
  const dbUrl =
    env.MW_STACK_DB_URL ??
    "postgresql://postgres:postgres@127.0.0.1:55532/postgres";
  const restUrl = env.MW_STACK_REST_URL ?? "http://127.0.0.1:55533";
  const restAdminUrl = env.MW_STACK_REST_ADMIN_URL ?? "http://127.0.0.1:55535";
  const proxyPort = Number(env.MW_STACK_PROXY_PORT ?? "55534");
  assertLocal(dbUrl, "MW_STACK_DB_URL");
  assertLocal(restUrl, "MW_STACK_REST_URL");
  assertLocal(restAdminUrl, "MW_STACK_REST_ADMIN_URL");
  if (!Number.isInteger(proxyPort) || proxyPort <= 0)
    throw new Error(
      `MW_STACK_PROXY_PORT is not a port: ${env.MW_STACK_PROXY_PORT}`,
    );
  return {
    dbUrl,
    restUrl: restUrl.replace(/\/$/, ""),
    /** PostgREST's admin server (/ready, /schema_cache), loopback only. */
    restAdminUrl: restAdminUrl.replace(/\/$/, ""),
    /** Where the tests and the apps' factories find PostgREST: the proxy. */
    apiUrl: `http://127.0.0.1:${proxyPort}`,
    proxyPort,
    project: env.MW_STACK_PROJECT ?? "mw-stack",
  };
}

// ---------------------------------------------------------------- tokens

/** Where make-keys.mts writes the stack's key set: stack/.env by default. */
export const DEFAULT_KEYS_FILE = join(import.meta.dirname, "../stack/.env");

export type StackKeys = {
  /** Key A: the harness signs every token with it. */
  signing: SigningKey;
  /** Key A's private JWK as text: a site's signer reads it (dataPathEnv()). */
  signingText: string;
  /** Key B: the set's second key (the tests that both are accepted). */
  second: SigningKey;
  /** The public set PostgREST was given, and its exact text. */
  jwks: { keys: PublicJwk[] };
  jwksText: string;
};

const keysCache = new Map<string, StackKeys>();

/**
 * The stack's key set, from the file make-keys.mts wrote at its start
 * (MW_STACK_KEYS_FILE, or stack/.env). Refuses a missing or broken file
 * without repeating any of it.
 */
export function readStackKeys(env: NodeJS.ProcessEnv = process.env): StackKeys {
  const file = env.MW_STACK_KEYS_FILE ?? DEFAULT_KEYS_FILE;
  const cached = keysCache.get(file);
  if (cached) return cached;
  const fail = (why: string) =>
    new Error(
      `The new stack's key set ${why} (${file}): start the stack with npm run stack:up -w @mango/db, which makes it (stack/make-keys.mts)`,
    );
  if (!existsSync(file)) throw fail("is missing");
  const values: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)='(.*)'$/.exec(line);
    if (m) values[m[1]] = m[2];
  }
  const signing = parsePrivateKey(values.MW_STACK_JWT_PRIVATE_KEY ?? "");
  const second = parsePrivateKey(values.MW_STACK_JWT_PRIVATE_KEY_B ?? "");
  let jwks: { keys: PublicJwk[] } | null = null;
  try {
    jwks = JSON.parse(values.MW_STACK_JWKS ?? "");
  } catch {
    jwks = null;
  }
  if (!signing || !second || !jwks || !Array.isArray(jwks.keys))
    throw fail("does not parse");
  const keys: StackKeys = {
    signing,
    signingText: values.MW_STACK_JWT_PRIVATE_KEY,
    second,
    jwks,
    jwksText: values.MW_STACK_JWKS,
  };
  keysCache.set(file, keys);
  return keys;
}

const signers = new Map<string, Signer>();

/** The signer around the stack's key A (one per key file, so anon is kept). */
export function stackSigner(env: NodeJS.ProcessEnv = process.env): Signer {
  const file = env.MW_STACK_KEYS_FILE ?? DEFAULT_KEYS_FILE;
  let signer = signers.get(file);
  if (!signer) {
    signer = createSigner(readStackKeys(env).signing);
    signers.set(file, signer);
  }
  return signer;
}

/** A test user, as the signer takes one: the checked session of the helper. */
const userSession = (userId: string) =>
  checkedSession({ id: userId, email: null });

/**
 * What a test run on the new stack puts in the apps' environment: the API
 * address (the proxy) and anon and service_role tokens in place of the two
 * keys, so the apps' own factories (`@mango/db/admin`, `bookOnline()`) reach
 * the new stack unchanged. The tokens are the signer's (10 minutes and 60 s),
 * and outlive no request: the proxy signs each request's token afresh.
 */
export function newStackEnv(env: NodeJS.ProcessEnv = process.env) {
  const s = newStack(env);
  const signer = stackSigner(env);
  return {
    NEXT_PUBLIC_SUPABASE_URL: s.apiUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: signer.anonToken(),
    SUPABASE_SERVICE_ROLE_KEY: signer.serviceRoleToken(),
  };
}

/**
 * What a test puts in the environment to run the real factories' Neon side
 * against the new stack (neon-move-plan.md, stage 5 build outline, row 5.1):
 * the switch on, the Data API's address (the proxy's /rest/v1, which the
 * suites' global setup starts) and the site's signing key as the stack's
 * key A, so `@mango/db/signer` signs tokens the stack trusts. Test code only;
 * never a site's key.
 */
export function dataPathEnv(env: NodeJS.ProcessEnv = process.env) {
  return {
    NEXT_PUBLIC_MW_SIGN_IN: "better-auth",
    MW_DATA_API_URL: `${newStack(env).apiUrl}/rest/v1`,
    MW_JWT_PRIVATE_KEY: readStackKeys(env).signingText,
  };
}

/** A signed-in user's token on the new stack: the signer's user token. */
export function memberToken(
  userId: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  return stackSigner(env).userToken(userSession(userId));
}

/**
 * A `platform_server` token: what the platform's server signs for a staff
 * call to a price-writing function, after checking the session (60 s,
 * §8a point 7). `sub` may be left out for the refusal trials: the signer
 * never makes such a token, so that one comes from testing/forge.mts with
 * the stack's key (test code only).
 */
export function platformServerToken(
  userId: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (userId !== undefined)
    return stackSigner(env).platformServerToken(userSession(userId));
  const { signing } = readStackKeys(env);
  const iat = Math.floor(Date.now() / 1000);
  return forgeToken(
    { role: "platform_server", iat, exp: iat + 60 },
    { key: signing.privateKey, header: { alg: "ES256", kid: signing.kid } },
  );
}

/**
 * A token for the local PostgREST by role, made by the signer around the
 * stack's key A: the signer's four kinds only, with its lifetimes (the stack
 * tests' `token()`).
 */
export function roleToken(
  claims: { role: string; sub?: string },
  env: NodeJS.ProcessEnv = process.env,
): string {
  const { role, sub } = claims;
  if (role === "authenticated" && sub) return memberToken(sub, env);
  if (role === "platform_server") return platformServerToken(sub, env);
  if (role === "service_role" && !sub)
    return stackSigner(env).serviceRoleToken();
  if (role === "anon" && !sub) return stackSigner(env).anonToken();
  throw new Error(
    `no signer function makes a ${role} token${sub ? " with a sub" : ""}`,
  );
}

/**
 * The proxy's re-sign: a token the stack's key set verifies, of one of the
 * signer's four kinds, is signed afresh with the same role and sub, so a
 * client made at the start of a long file never sends a token that has run
 * out (stage 5's factories will sign each request). Anything it cannot
 * verify, or of another shape (a forgery, a refusal trial), goes up
 * unchanged, for PostgREST to judge.
 */
export function resignToken(
  token: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const parts = token.split(".");
  if (parts.length !== 3) return token;
  const [h, c, sig] = parts;
  let header: { alg?: unknown; kid?: unknown };
  let claims: { role?: unknown; sub?: unknown };
  try {
    header = JSON.parse(Buffer.from(h, "base64url").toString());
    claims = JSON.parse(Buffer.from(c, "base64url").toString());
  } catch {
    return token;
  }
  if (header.alg !== "ES256" || typeof header.kid !== "string") return token;
  const jwk = readStackKeys(env).jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) return token;
  const ok = verify(
    "SHA256",
    Buffer.from(`${h}.${c}`),
    {
      key: createPublicKey({ key: jwk, format: "jwk" }),
      dsaEncoding: "ieee-p1363",
    },
    Buffer.from(sig, "base64url"),
  );
  if (!ok) return token;
  const signer = stackSigner(env);
  const sub = typeof claims.sub === "string" ? claims.sub : undefined;
  try {
    if (claims.role === "authenticated" && sub)
      return signer.userToken(userSession(sub));
    if (claims.role === "platform_server" && sub)
      return signer.platformServerToken(userSession(sub));
    if (claims.role === "service_role" && !sub)
      return signer.serviceRoleToken();
    if (claims.role === "anon" && !sub) return signer.anonToken();
  } catch {
    return token;
  }
  return token;
}

/**
 * The per-stack helper for the 14 (§8a point 7): a fetch for a member's
 * client that sends a call to a price-writing function with a fresh
 * `platform_server` token carrying the member's id on the new stack, and
 * leaves every other request, and every request on Supabase, on the member's
 * own token.
 */
export function priceWriterFetch(
  userId: string,
  env: NodeJS.ProcessEnv = process.env,
): typeof fetch {
  if (!onNewStack(env)) return fetch;
  return (input, init) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    const fn = /\/rest\/v1\/rpc\/([a-z_]+)$/.exec(url.pathname)?.[1];
    if (!fn || !isPriceWriter(fn)) return fetch(input, init);
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    const content =
      (headers.get("content-profile") ?? headers.get("accept-profile")) ||
      "public";
    if (content !== "platform") return fetch(input, init);
    headers.set("authorization", `Bearer ${platformServerToken(userId, env)}`);
    return fetch(input, { ...init, headers });
  };
}

// ------------------------------------------------------------ the proxy

/**
 * Serves PostgREST under /rest/v1 on 127.0.0.1, as Supabase's gateway and
 * Neon's Data API do, so a supabase-js client and the apps' factories need
 * no change. Anything else (GoTrue's /auth/v1, Storage's /storage/v1)
 * answers 404 with a message, so a test that reaches for a Supabase service
 * on the new stack fails loudly. Run by the database suites' globalSetup.
 */
export function startRestProxy(
  env: NodeJS.ProcessEnv = process.env,
): Promise<http.Server> {
  const s = newStack(env);
  const target = new URL(s.restUrl);
  const server = http.createServer((req, res) => {
    const path = req.url ?? "/";
    if (!path.startsWith("/rest/v1/") && path !== "/rest/v1") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          code: "MW_NEW_STACK",
          message: `${req.method} ${path.split("?")[0]}: not on the new stack (only PostgREST, under /rest/v1)`,
        }),
      );
      return;
    }
    const headers: http.OutgoingHttpHeaders = {
      ...req.headers,
      host: target.host,
    };
    delete headers.apikey;
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    if (auth) headers.authorization = `Bearer ${resignToken(auth[1], env)}`;
    // Hop-by-hop: each side of the proxy keeps its own connection.
    delete headers.connection;
    delete headers["keep-alive"];
    const upstream = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        // A fresh connection per request: never one PostgREST has closed.
        agent: false,
        method: req.method,
        path: path.slice("/rest/v1".length) || "/",
        headers,
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", (error) => {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "MW_PROXY", message: String(error) }));
    });
    req.pipe(upstream);
  });
  // The client closes its idle connections, never the proxy: Node's own 5 s
  // would close one just as fetch reuses it (ECONNRESET in a long suite).
  server.keepAliveTimeout = 0;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(s.proxyPort, "127.0.0.1", () => resolve(server));
  });
}

// ------------------------------------------------------------ database

/**
 * The Compose project's database container, found by Compose's own labels.
 * Throws unless exactly one is running.
 */
export function composeDbContainer(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const { project } = newStack(env);
  const names = execFileSync(
    "docker",
    [
      "ps",
      "--filter",
      `label=com.docker.compose.project=${project}`,
      "--filter",
      "label=com.docker.compose.service=db",
      "--format",
      "{{.Names}}",
    ],
    { encoding: "utf8" },
  )
    .split("\n")
    .map((n) => n.trim())
    .filter(Boolean);
  if (names.length !== 1)
    throw new Error(
      `The new stack's database (Compose project ${project}, service db) isn't running (found ${names.length})`,
    );
  return names[0];
}

export async function withStackDb<T>(
  fn: (c: pg.Client) => Promise<T>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<T> {
  const c = new pg.Client({ connectionString: newStack(env).dbUrl });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export const TEST_SETUP_DIR = join(import.meta.dirname, "test-setup");

/**
 * The new stack's test setup, run before each database suite (each file can
 * run again): the stand-in for the sign-in server's users. The grants of
 * point 7 are no longer made here: since PR 2f they are the Neon-only step
 * (supabase/neon-only/20261220000100_platform_server_grants.sql), which the
 * runner applies with the rest. Then the demo seed, once, if
 * `seed` (the marketplace's tests read it). Last, it waits until PostgREST
 * has loaded its schema cache with the schema as it is (waitForRestReady(),
 * at most 60 s), so no test meets a 503 from a PostgREST still starting.
 *
 * It sends no NOTIFY of its own: nothing it changes is in PostgREST's schema
 * cache (the stand-in's schema is not exposed, triggers and EXECUTE grants
 * are not in the cache, the seed writes rows; checked 9 Dec 2026, the cache
 * byte for byte the same before and after). The reload that matters is the
 * runner's, after the last migration.
 */
export async function prepareNewStack(
  { seed }: { seed: boolean },
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const expected = await withStackDb(async (c) => {
    const baseline = await c.query(
      "select to_regclass('platform.users') is not null as loaded",
    );
    if (!baseline.rows[0].loaded)
      throw new Error(
        "The new stack has no schema: load it first (npm run migrate -- --target local)",
      );
    const step = await c.query(
      `select exists (select 1 from migration_history.applied
                       where version = '20261220000100' and folder = 'neon-only') as applied`,
    );
    if (!step.rows[0].applied)
      throw new Error(
        "The new stack lacks the Neon-only step 20261220000100 (point 7's grants): run npm run migrate -- --target local",
      );
    await c.query(
      readFileSync(join(TEST_SETUP_DIR, "users-stand-in.sql"), "utf8"),
    );
    if (seed) {
      const seeded = await c.query(
        "select exists (select 1 from platform.users where id = 'a0000000-0000-4000-8000-000000000001') as yes",
      );
      if (!seeded.rows[0].yes) await c.query(seedForNewStack());
    }
    const { rows } = await c.query<{ x: string }>(SCHEMA_FINGERPRINT_SQL);
    return rows.map((r) => r.x);
  }, env);
  await waitForRestReady({ adminUrl: newStack(env).restAdminUrl, expected });
}

/**
 * supabase/seed.sql with its two sign-in tables pointed at the stand-in
 * (`auth.users` and `auth.identities` become `test_auth.users` and
 * `test_auth.identities`, whose triggers run the same feeder functions).
 * Refuses a seed that reaches any other Supabase-only schema.
 */
export function seedForNewStack(): string {
  const text = readFileSync(
    join(import.meta.dirname, "../../../supabase/seed.sql"),
    "utf8",
  );
  const pointed = text
    .replaceAll("auth.users", "test_auth.users")
    .replaceAll("auth.identities", "test_auth.identities");
  const left = /\b(auth|storage|cron|vault)\.[a-z_]+/.exec(
    pointed.replace(/test_auth\.(users|identities)/g, ""),
  );
  if (left)
    throw new Error(
      `supabase/seed.sql names ${left[0]}: the new stack has no such schema`,
    );
  return pointed;
}

// ---------------------------------------------------- users on the new stack

/**
 * A confirmed user: a row in the stand-in users table, whose insert trigger
 * runs public.handle_new_user() (platform.users and the profile), as a
 * sign-up does on Supabase.
 */
export async function createStackUser(
  email: string,
  meta: Record<string, unknown> = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const id = randomUUID();
  await withStackDb(
    (c) =>
      c.query(
        `insert into test_auth.users (id, email, email_confirmed_at, raw_user_meta_data)
         values ($1, $2, now(), $3)`,
        [id, email, JSON.stringify(meta)],
      ),
    env,
  );
  return id;
}

/**
 * Deletes a user from the stand-in, which runs
 * platform_private.handle_auth_user_deleted(): removed, or wiped and
 * disabled, or refused, as a delete through Auth does. Answers the
 * database's error, or null.
 */
export async function deleteStackUser(
  id: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ message: string; code?: string } | null> {
  try {
    await withStackDb(
      (c) => c.query("delete from test_auth.users where id = $1", [id]),
      env,
    );
    return null;
  } catch (error) {
    const e = error as { message: string; code?: string };
    return { message: e.message, code: e.code };
  }
}

/** Changes a user's email in the stand-in, which runs handle_user_email_change(). */
export async function changeStackUserEmail(
  id: string,
  email: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ message: string; code?: string } | null> {
  try {
    await withStackDb(
      (c) =>
        c.query("update test_auth.users set email = $2 where id = $1", [
          id,
          email,
        ]),
      env,
    );
    return null;
  } catch (error) {
    const e = error as { message: string; code?: string };
    return { message: e.message, code: e.code };
  }
}

// ------------------------------------------------- waiting for PostgREST

// Waiting for PostgREST before the database tests start (PR 2e).
//
// In CI the stack starts on a fresh volume: PostgREST comes up before the
// baseline is loaded, its first schema-cache load fails (schema "platform"
// does not exist) and it goes into its reconnect back-off (1, 2, 4, 8 s ...).
// A reload message (NOTIFY pgrst) that arrives meanwhile is acted on only
// when the back-off ends, and until then every request is answered 503
// PGRST002 ("Could not query the database for the schema cache"). So the
// test setup waits, after everything it does, until PostgREST's admin server
// says it is ready AND its schema cache holds what the database holds now:
// a 200 from /ready alone could come from a cache loaded before the last
// change. The comparison is a fingerprint of names (each relation with its
// columns, each routine), read from the catalog on one side and from the
// admin /schema_cache on the other. Nothing is created to probe with.

export type Fetch = (
  url: string,
) => Promise<{ status: number; text(): Promise<string> }>;

/**
 * The database's side of the fingerprint: what PostgREST puts in its cache
 * for the exposed schemas (public, platform). Relations of the kinds it
 * reads, with their columns; functions and procedures by name, trigger
 * functions left out as PostgREST leaves them out. Code-unit (C) order.
 */
export const SCHEMA_FINGERPRINT_SQL = `
  select x from (
    select 'R ' || n.nspname || '.' || c.relname || ':' ||
           coalesce((select string_agg(a.attname, ',' order by a.attname collate "C")
                       from pg_catalog.pg_attribute a
                      where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped), '') as x
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'platform') and c.relkind in ('r', 'v', 'm', 'f', 'p')
    union
    select 'F ' || n.nspname || '.' || p.proname
      from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'platform') and p.prokind in ('f', 'p')
       and p.prorettype <> 'pg_catalog.trigger'::pg_catalog.regtype
  ) s
  order by x collate "C"`;

type QualifiedName = { qiSchema: string; qiName: string };
type SchemaCache = {
  dbTables: [QualifiedName, { tableColumns: Record<string, unknown> }][];
  dbRoutines: [QualifiedName, unknown][];
};

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** PostgREST's side of the fingerprint, from its admin /schema_cache. */
export function cacheFingerprint(cache: unknown): string[] {
  const c = cache as SchemaCache;
  const lines = new Set<string>();
  for (const [q, t] of c.dbTables)
    lines.add(
      `R ${q.qiSchema}.${q.qiName}:${Object.keys(t.tableColumns).sort(byCodeUnit).join(",")}`,
    );
  for (const [q] of c.dbRoutines) lines.add(`F ${q.qiSchema}.${q.qiName}`);
  return [...lines].sort(byCodeUnit);
}

const sample = (xs: string[]) =>
  xs.length
    ? ` (${xs.slice(0, 3).join("; ")}${xs.length > 3 ? "; ..." : ""})`
    : "";

/**
 * Waits until PostgREST's admin server answers /ready with 200 and its
 * schema cache equals `expected` (SCHEMA_FINGERPRINT_SQL's rows), asking
 * every `intervalMs`. After `limitMs` it throws, giving PostgREST's last
 * answer. Returns how long it waited.
 */
export async function waitForRestReady({
  adminUrl,
  expected,
  limitMs = 60_000,
  intervalMs = 250,
  fetchFn = fetch,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: {
  adminUrl: string;
  expected: string[];
  limitMs?: number;
  intervalMs?: number;
  fetchFn?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ waitedMs: number }> {
  const base = adminUrl.replace(/\/$/, "");
  const want = new Set(expected);
  const start = now();
  let last = "none yet";
  for (;;) {
    const url = `${base}/ready`;
    try {
      const ready = await fetchFn(url);
      const body = await ready.text();
      if (ready.status !== 200) {
        last = `/ready answered ${ready.status}${body ? `: ${body.slice(0, 300)}` : ""}`;
      } else {
        const res = await fetchFn(`${base}/schema_cache`);
        const text = await res.text();
        if (res.status !== 200) {
          last = `/ready answered 200, /schema_cache ${res.status}: ${text.slice(0, 300)}`;
        } else {
          const have = cacheFingerprint(JSON.parse(text));
          const missing = expected.filter((x) => !have.includes(x));
          const extra = have.filter((x) => !want.has(x));
          if (missing.length === 0 && extra.length === 0)
            return { waitedMs: now() - start };
          last = `/ready answered 200, but its schema cache differs from the database: ${missing.length} missing${sample(missing)}, ${extra.length} extra${sample(extra)}`;
        }
      }
    } catch (error) {
      const e = error as { cause?: { code?: string }; message?: string };
      last = `no answer from ${url} (${e.cause?.code ?? e.message})`;
    }
    if (now() - start >= limitMs)
      throw new Error(
        `PostgREST was not ready with the schema as it is after ${limitMs / 1000} s (${base}). Its last answer: ${last}`,
      );
    await sleep(intervalMs);
  }
}
