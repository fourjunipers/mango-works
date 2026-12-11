/**
 * The key's two variables, read here and nowhere else (neon-move-plan.md
 * §8b.7; ESLint's `mango/signer-only` refuses a read anywhere outside
 * packages/db/src/signer):
 *
 *   MW_JWT_PRIVATE_KEY  the site's private key: one line of JSON, a P-256
 *                       private JWK with its `kid` inside
 *                       ({"kty":"EC","crv":"P-256","x":…,"y":…,"d":…,"kid":…}).
 *   MW_JWKS             the public key set the site serves: one line of JSON,
 *                       {"version":V,"keys":[JWK,…]} or, while a rotation
 *                       moves the set to a new address,
 *                       {"version":V,"keys":[…],"previous":{"version":W,"keys":[…]}}.
 *                       Each version is served at /.well-known/jwks/<version>.json.
 *
 * Nothing here ever puts a variable's text, or any part of a private key,
 * into an error or a log line: every parse runs inside try, and a refusal
 * names only the variable and the place (`keys[1]`), never a value.
 *
 * No server-only marker and no relative import: the build step
 * (packages/db/jwks/write-cli.mts) runs this file in plain Node.
 */
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto";

/** A kid names the environment and the month (`live-2026-12`); safe in a header. */
export const KID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** A version is a file name: lower-case letters, digits and dashes. */
export const VERSION_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A public key as it is served: these members, in this order, nothing else. */
export type PublicJwk = {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
  kid: string;
  alg: "ES256";
  use: "sig";
};

export type SigningKey = {
  kid: string;
  privateKey: KeyObject;
  publicJwk: PublicJwk;
};

export type KeySet = { version: string; keys: PublicJwk[] };
export type KeySetVariable = KeySet & { previous?: KeySet };

type Env = Record<string, string | undefined>;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A base64url coordinate of exactly 32 bytes, written canonically. */
function isCoordinate(v: unknown): v is string {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(v)) return false;
  return Buffer.from(v, "base64url").toString("base64url") === v;
}

function publicOf(key: KeyObject, kid: string): PublicJwk {
  const pub = key.type === "public" ? key : createPublicKey(key);
  const p = pub.export({ format: "jwk" });
  return {
    kty: "EC",
    crv: "P-256",
    x: p.x!,
    y: p.y!,
    kid,
    alg: "ES256",
    use: "sig",
  };
}

/** Same kid and the same key material. */
export function sameKey(a: PublicJwk, b: PublicJwk): boolean {
  return a.kid === b.kid && a.x === b.x && a.y === b.y;
}

// ---------------------------------------------------------- the private key

/** The private key from its JSON text, or null. Never throws, never echoes. */
export function parsePrivateKey(text: string): SigningKey | null {
  try {
    const jwk: unknown = JSON.parse(text);
    if (!isObject(jwk)) return null;
    if (jwk.kty !== "EC" || jwk.crv !== "P-256") return null;
    if (
      typeof jwk.d !== "string" ||
      !isCoordinate(jwk.x) ||
      !isCoordinate(jwk.y)
    )
      return null;
    if (typeof jwk.kid !== "string" || !KID_PATTERN.test(jwk.kid)) return null;
    const privateKey = createPrivateKey({
      key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d },
      format: "jwk",
    });
    const publicJwk = publicOf(privateKey, jwk.kid);
    // The x and y written beside d must be d's own public half.
    if (publicJwk.x !== jwk.x || publicJwk.y !== jwk.y) return null;
    return { kid: jwk.kid, privateKey, publicJwk };
  } catch {
    return null;
  }
}

export type PrivateKeyState =
  { state: "absent" } | { state: "invalid" } | { state: "ok"; key: SigningKey };

/** MW_JWT_PRIVATE_KEY: absent (not set), invalid (set, does not parse) or the key. */
export function readSigningKey(env: Env = process.env): PrivateKeyState {
  const text = env.MW_JWT_PRIVATE_KEY;
  if (text === undefined) return { state: "absent" };
  const key = parsePrivateKey(text);
  return key ? { state: "ok", key } : { state: "invalid" };
}

// -------------------------------------------------------------- the key set

const KEY_MEMBERS = new Set(["kty", "crv", "x", "y", "kid", "alg", "use"]);

/** One public JWK, or the reason it is refused (no value in the reason). */
function parsePublicJwk(v: unknown, at: string): PublicJwk | string {
  if (!isObject(v)) return `${at} is not an object`;
  if ("d" in v) return `${at} has a private part (d)`;
  for (const m of Object.keys(v))
    if (!KEY_MEMBERS.has(m))
      return `${at} has a member a served key may not have`;
  if (v.kty !== "EC") return `${at} is not an EC key`;
  if (v.crv !== "P-256") return `${at} is not on P-256`;
  if (v.alg !== undefined && v.alg !== "ES256")
    return `${at} has an alg other than ES256`;
  if (v.use !== undefined && v.use !== "sig")
    return `${at} has a use other than sig`;
  if (typeof v.kid !== "string" || !KID_PATTERN.test(v.kid))
    return `${at} has no kid, or a kid that is not ${KID_PATTERN}`;
  if (!isCoordinate(v.x) || !isCoordinate(v.y))
    return `${at} has an x or y that is not 32 bytes of base64url`;
  try {
    const key = createPublicKey({
      key: { kty: "EC", crv: "P-256", x: v.x, y: v.y },
      format: "jwk",
    });
    const back = publicOf(key, v.kid);
    if (back.x !== v.x || back.y !== v.y)
      return `${at} is not a point on P-256`;
    return back;
  } catch {
    return `${at} is not a point on P-256`;
  }
}

function parseSet(v: unknown, at: string, extra: string[]): KeySet | string {
  if (!isObject(v)) return `${at} is not an object`;
  const allowed = new Set(["version", "keys", ...extra]);
  for (const m of Object.keys(v))
    if (!allowed.has(m))
      return `${at} has a member other than ${[...allowed].join(", ")}`;
  if (typeof v.version !== "string" || !VERSION_PATTERN.test(v.version))
    return `${at}.version is missing or not ${VERSION_PATTERN}`;
  if (!Array.isArray(v.keys)) return `${at}.keys is missing or not a list`;
  if (v.keys.length === 0) return `${at}.keys is empty`;
  const keys: PublicJwk[] = [];
  for (const [i, raw] of v.keys.entries()) {
    const key = parsePublicJwk(raw, `${at}.keys[${i}]`);
    if (typeof key === "string") return key;
    if (keys.some((k) => k.kid === key.kid))
      return `${at}.keys[${i}] repeats a kid`;
    keys.push(key);
  }
  return { version: v.version, keys };
}

export type KeySetResult =
  { ok: true; value: KeySetVariable } | { ok: false; reason: string };

/** MW_JWKS's text as a key set, strictly, or the reason it is refused. */
export function parseKeySet(text: string): KeySetResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: "MW_JWKS is not JSON" };
  }
  const current = parseSet(json, "MW_JWKS", ["previous"]);
  if (typeof current === "string") return { ok: false, reason: current };
  const raw = (json as Record<string, unknown>).previous;
  if (raw === undefined) return { ok: true, value: current };
  const previous = parseSet(raw, "MW_JWKS.previous", []);
  if (typeof previous === "string") return { ok: false, reason: previous };
  if (previous.version === current.version)
    return {
      ok: false,
      reason: "MW_JWKS.previous has the current version's name",
    };
  for (const p of previous.keys) {
    const c = current.keys.find((k) => k.kid === p.kid);
    if (c && !sameKey(c, p))
      return {
        ok: false,
        reason:
          "MW_JWKS and MW_JWKS.previous hold one kid with two different keys",
      };
  }
  return { ok: true, value: { ...current, previous } };
}

export type KeySetState =
  | { state: "absent" }
  | { state: "invalid"; reason: string }
  | { state: "ok"; value: KeySetVariable };

/** MW_JWKS: absent (not set at all), invalid (set, does not parse) or the set. */
export function readKeySet(env: Env = process.env): KeySetState {
  const text = env.MW_JWKS;
  if (text === undefined) return { state: "absent" };
  const r = parseKeySet(text);
  return r.ok
    ? { state: "ok", value: r.value }
    : { state: "invalid", reason: r.reason };
}

/** A served file's text: {"keys":[…]} with exactly the set's keys. */
export function jwksFileText(set: KeySet): string {
  return `${JSON.stringify({ keys: set.keys })}\n`;
}

// ------------------------------------------------------------- a new pair

/**
 * A new P-256 pair under `kid`: the private JWK's text (for
 * MW_JWT_PRIVATE_KEY) and the public JWK (for MW_JWKS). For
 * jwks/new-key-pair.mts, which prints them and writes nothing.
 */
export function newKeyPair(kid: string): {
  privateText: string;
  publicJwk: PublicJwk;
} {
  if (!KID_PATTERN.test(kid))
    throw new Error(`the kid must match ${KID_PATTERN}`);
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" });
  return {
    privateText: JSON.stringify({
      kty: "EC",
      crv: "P-256",
      x: jwk.x,
      y: jwk.y,
      d: jwk.d,
      kid,
    }),
    publicJwk: publicOf(privateKey, kid),
  };
}
