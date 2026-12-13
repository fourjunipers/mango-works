/**
 * The proxy's session check with the switch on (proxy.ts loads this only
 * then). Neon step 5.8, Mark's option B (13 Dec 2026): Netlify runs each
 * app's proxy.ts as an Edge Function on Deno, where nobody has proved pg
 * works, so this reads cookies only: no pg, no Better Auth instance, no
 * database adapter (src/auth/proxy-imports.test.ts holds that).
 *
 *   - no session cookie: "signed-out";
 *   - the session cookie, its signature in the form better-call writes
 *     (the signature itself is checked on Node, not here), and a cookie
 *     cache of that same session, its signature verified with this app's
 *     secret, not run out: "signed-in";
 *   - anything else (no cache, run out, any check failing, anything this
 *     can't read): "refresh". Fail closed (PR 188's lesson): a cookie that
 *     doesn't verify, or that this can't read, is never "signed in". The
 *     proxy then sends a page navigation through /auth/refresh, a route
 *     handler on Node, where Better Auth reads the session from the
 *     database and sets a new cache.
 *
 * The cache is verified by Better Auth's own helper (getCookieCache from
 * better-auth/cookies, strategy "compact": an HMAC-SHA256 over the payload
 * with the app's secret, Web Crypto only). That helper's base64 decoder
 * stops at the first "=" (@better-auth/utils 0.5.1), so "sig=" and
 * "sig=junk" would verify there, and it accepts a non-canonical last
 * character. So before it, every value is checked strictly here: the
 * cache's value and its signature are canonical unpadded base64url, the
 * session cookie's signature canonical padded base64 of 32 bytes (as
 * better-call writes it), each cookie present once; the helper is then
 * handed exactly the value checked.
 *
 * The same rules as Better Auth's getSession on Node: the session cookie's
 * token (better-call's signed cookie; its signature's form is checked here,
 * the signature itself on Node, see sessionToken) must be the cache's
 * session token; the cache's version "1" (ours sets none); the cache
 * and the session inside it both still running. The cookie names follow the
 * instance's: the brand's prefix, with __Secure- on an https site
 * (MW_SITE_URL), as Better Auth names them from its baseURL.
 */
import { getCookieCache, getSessionCookie } from "better-auth/cookies";
import type { NextRequest } from "next/server";
import { siteAddress } from "./brand";
import { registeredBrand } from "./brand-registry";

export type ProxyVerdict = "signed-in" | "signed-out" | "refresh";

/** Unpadded base64url (the cache's value). */
const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** 32 bytes, unpadded base64url, canonical last character (the cache's signature). */
const CACHE_SIGNATURE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
/** 32 bytes, padded base64, canonical last character (better-call's signature). */
const SESSION_SIGNATURE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
/** A session token as Better Auth makes them (letters and digits). */
const TOKEN = /^[A-Za-z0-9]{1,128}$/;
const SESSION_TOKEN = "session_token";
const SESSION_DATA = "session_data";

export async function proxyVerdict(
  request: NextRequest,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProxyVerdict> {
  const prefix = registeredBrand()?.cookiePrefix;
  if (!prefix) return "signed-out";
  // Any session cookie at all (Better Auth's own reader: either name, with
  // or without __Secure-). None: signed out.
  if (!getSessionCookie(request.headers, { cookiePrefix: prefix }))
    return "signed-out";
  try {
    return (await freshCache(request.headers.get("cookie") ?? "", prefix, env))
      ? "signed-in"
      : "refresh";
  } catch {
    return "refresh";
  }
}

async function freshCache(
  header: string,
  prefix: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const secret = env.MW_BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) return false;
  const secure = new URL(siteAddress(env)).protocol === "https:";
  const name = (cookie: string) => `${secure ? "__Secure-" : ""}${prefix}.${cookie}`;
  const jar = rawCookies(header);

  const token = sessionToken(one(jar, name(SESSION_TOKEN)));
  if (!token) return false;
  const cache = cacheValue(jar, name(SESSION_DATA));
  if (!cache || !strictCache(cache)) return false;

  const payload = await getCookieCache(
    new Headers({ cookie: `${name(SESSION_DATA)}=${cache}` }),
    { cookiePrefix: prefix, isSecure: secure, secret, strategy: "compact", version: "1" },
  );
  return (
    payload?.session?.token === token &&
    typeof payload.user?.id === "string" &&
    payload.user.id.length > 0
  );
}

/** Every cookie of the header, by name, each value as sent (not decoded). */
function rawCookies(header: string): Map<string, string[]> {
  const jar = new Map<string, string[]>();
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const values = jar.get(key) ?? [];
    values.push(part.slice(eq + 1).trim());
    jar.set(key, values);
  }
  return jar;
}

/** The one value of a cookie; null if absent or sent more than once. */
function one(jar: Map<string, string[]>, name: string): string | null {
  const values = jar.get(name);
  return values?.length === 1 ? values[0] : null;
}

/**
 * The cache's value: the cookie itself, or its chunks name.0 … name.n-1 in
 * order (Better Auth splits a large cache). Not both, no gap, each once.
 */
function cacheValue(jar: Map<string, string[]>, name: string): string | null {
  const chunks = [...jar.keys()].filter((key) => key.startsWith(`${name}.`));
  if (!chunks.length) return one(jar, name);
  if (jar.has(name)) return null;
  const parts: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const part = one(jar, `${name}.${i}`);
    if (part === null) return null;
    parts.push(part);
  }
  return parts.join("");
}

/**
 * The token of better-call's signed cookie ("token.signature", URL-encoded),
 * its signature in the form better-call writes it (padded base64 of 32
 * bytes, canonical); or null. The signature itself is checked on Node, by
 * Better Auth's getSession (the page's getSessionUser, the refresh route):
 * Web Crypto's subtle is the signer's alone (ESLint, mango/signer-only).
 * "Signed in" here rests on the cache, whose HMAC is checked and which must
 * name this same token.
 */
function sessionToken(raw: string | null): string | null {
  if (!raw) return null;
  let value: string;
  try {
    value = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const dot = value.lastIndexOf(".");
  if (dot < 1) return null;
  const token = value.slice(0, dot);
  const signature = value.slice(dot + 1);
  return TOKEN.test(token) && SESSION_SIGNATURE.test(signature) ? token : null;
}

/**
 * The cache's value is canonical unpadded base64url of a JSON object whose
 * signature is canonical unpadded base64url of 32 bytes.
 */
function strictCache(value: string): boolean {
  if (!BASE64URL.test(value) || value.length % 4 === 1) return false;
  const bytes = bytesOf(value);
  if (base64url(bytes) !== value) return false;
  const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const signature = (parsed as { signature?: unknown } | null)?.signature;
  return typeof signature === "string" && CACHE_SIGNATURE.test(signature);
}

/** Bytes of base64 or base64url (already checked by a strict pattern). */
function bytesOf(text: string): Uint8Array<ArrayBuffer> {
  const standard = text.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  const binary = atob(standard + "=".repeat((4 - (standard.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
