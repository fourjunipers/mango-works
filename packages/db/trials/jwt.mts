// Step 4.0's trials (neon-move-plan.md §8b.10): ES256 signing with node:crypto,
// as PR 2f's proof does, plus the forgeries step 4.1 will test. Trial code:
// kept at the tag neon-4-0-trials, never merged.
import {
  createHmac,
  createPrivateKey,
  createPublicKey,
  createSign,
  generateKeyPairSync,
  type JsonWebKey,
} from "node:crypto";

export const b64 = (o: unknown) =>
  Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString(
    "base64url",
  );

export type KeyPair = { kid: string; privateJwk: JsonWebKey; publicJwk: JsonWebKey };

/** A new P-256 pair; the public half as a JWKS entry (no private part). */
export function newKeyPair(kid: string): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const privateJwk = privateKey.export({ format: "jwk" });
  const pub = publicKey.export({ format: "jwk" });
  return {
    kid,
    privateJwk,
    publicJwk: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y, kid, alg: "ES256", use: "sig" },
  };
}

/** The public half of a private JWK (for a key read from an env file). */
export function publicOf(privateJwk: JsonWebKey, kid: string): JsonWebKey {
  const pub = createPublicKey({ key: privateJwk, format: "jwk" }).export({
    format: "jwk",
  });
  return { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y, kid, alg: "ES256", use: "sig" };
}

export const jwks = (...keys: JsonWebKey[]) => ({ keys });

export const now = () => Math.floor(Date.now() / 1000);

/** An ES256 token. `header` overrides the header (a missing kid, another kid). */
export function sign(
  privateJwk: JsonWebKey,
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
): string {
  const key = createPrivateKey({ key: privateJwk, format: "jwk" });
  const head = b64({ alg: "ES256", typ: "JWT", ...header });
  const body = b64(claims);
  const sig = createSign("SHA256")
    .update(`${head}.${body}`)
    .sign({ key, dsaEncoding: "ieee-p1363" })
    .toString("base64url");
  return `${head}.${body}.${sig}`;
}

/** The token kinds of §8b.1 (role constant, iat, exp, sub only with a user). */
export function claims(
  role: string | null,
  lifeSeconds: number,
  sub?: string,
  at = now(),
): Record<string, unknown> {
  return {
    ...(role === null ? {} : { role }),
    ...(sub ? { sub } : {}),
    iat: at,
    exp: at + lifeSeconds,
  };
}

/** HS256 with a given secret (the "public key as HMAC secret" forgery). */
export function signHs256(
  secret: string | Buffer,
  header: Record<string, unknown>,
  body: Record<string, unknown>,
): string {
  const head = b64({ alg: "HS256", typ: "JWT", ...header });
  const payload = b64(body);
  const sig = createHmac("sha256", secret)
    .update(`${head}.${payload}`)
    .digest("base64url");
  return `${head}.${payload}.${sig}`;
}

/** alg: none, empty signature. */
export function unsigned(header: Record<string, unknown>, body: Record<string, unknown>): string {
  return `${b64({ alg: "none", typ: "JWT", ...header })}.${b64(body)}.`;
}

/** Replace the payload of a signed token, keeping its signature. */
export function withPayload(token: string, body: Record<string, unknown>): string {
  const [h, , s] = token.split(".");
  return `${h}.${b64(body)}.${s}`;
}

/** PEM of a public JWK (another way the HMAC-confusion secret could be read). */
export function publicPem(publicJwk: JsonWebKey): string {
  return createPublicKey({ key: publicJwk, format: "jwk" })
    .export({ format: "pem", type: "spki" })
    .toString();
}

/**
 * Parse a private JWK from an env value without ever printing it: a parse
 * error's text could echo the secret, so only yes or no comes out.
 */
export function readPrivateJwk(value: string | undefined): JsonWebKey | null {
  try {
    if (!value) return null;
    const jwk = JSON.parse(value) as JsonWebKey;
    createPrivateKey({ key: jwk, format: "jwk" });
    return jwk;
  } catch {
    return null;
  }
}
