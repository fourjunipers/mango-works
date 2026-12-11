// The any-claims test helper (neon-move-plan.md §8b.9 row 4.1): signs
// whatever header and claims a test gives it, for the forgeries a database
// must refuse (the 17 of T9). Test code only:
//
// - it holds a key of its own (the stranger, "key C" in T9), made when this
//   module loads and never trusted by any stack, and never reads the site's
//   key variables (ESLint `mango/signer-only`);
// - no app, no other package and not the signer may import it (the same
//   rule); it is not in package.json's exports.
//
// A forgery that needs the trusted key (a changed payload, a token that has
// run out) starts from a token the real signer made: testing/stack.mts
// builds a signer around the stack's key with a clock of the test's choice.
import {
  createHmac,
  createPrivateKey,
  createPublicKey,
  createSign,
  generateKeyPairSync,
  type JsonWebKey,
  type KeyObject,
} from "node:crypto";

const b64 = (value: unknown) =>
  Buffer.from(
    typeof value === "string" ? value : JSON.stringify(value),
  ).toString("base64url");

export type Header = Record<string, unknown>;
export type AnyClaims = Record<string, unknown>;

/** The stranger's key: a P-256 key no stack trusts. */
export const strangerKey: { kid: string; privateKey: KeyObject } = {
  kid: "forge-stranger",
  privateKey: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
};

/** ES256 over any header and claims. `header` replaces the default {alg, kid}. */
export function forgeToken(
  claims: AnyClaims,
  {
    key = strangerKey.privateKey,
    header = { alg: "ES256", kid: strangerKey.kid },
  }: { key?: KeyObject | JsonWebKey; header?: Header } = {},
): string {
  const k =
    "asymmetricKeyType" in key
      ? (key as KeyObject)
      : createPrivateKey({ key: key as JsonWebKey, format: "jwk" });
  const signed = `${b64(header)}.${b64(claims)}`;
  const signature = createSign("SHA256")
    .update(signed)
    .sign({ key: k, dsaEncoding: "ieee-p1363" })
    .toString("base64url");
  return `${signed}.${signature}`;
}

/** HS256 with any secret (the "public key as an HMAC secret" forgeries). */
export function forgeHs256(
  secret: string | Buffer,
  claims: AnyClaims,
  header: Header = {},
): string {
  const signed = `${b64({ alg: "HS256", typ: "JWT", ...header })}.${b64(claims)}`;
  return `${signed}.${createHmac("sha256", secret).update(signed).digest("base64url")}`;
}

/** `alg: none`, with an empty signature. */
export function forgeUnsigned(claims: AnyClaims, header: Header = {}): string {
  return `${b64({ alg: "none", typ: "JWT", ...header })}.${b64(claims)}.`;
}

/** A signed token with its claims replaced and its signature kept. */
export function withClaims(token: string, claims: AnyClaims): string {
  const [h, , s] = token.split(".");
  return `${h}.${b64(claims)}.${s}`;
}

/** The PEM text of a public JWK (one more secret an HMAC forgery might try). */
export function publicPem(jwk: JsonWebKey): string {
  return createPublicKey({ key: jwk, format: "jwk" })
    .export({ format: "pem", type: "spki" })
    .toString();
}
