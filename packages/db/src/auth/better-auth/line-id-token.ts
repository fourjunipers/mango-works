/**
 * Our own check of LINE's ID token (neon-move-plan.md §8b.9 row 4.5, spike
 * point 15). LINE signs a web login's ID token with HS256, keyed by the
 * channel secret (LINE Login v2.1). Better Auth's LINE provider only decodes
 * the token it gets from LINE's token endpoint (decodeJwt, no check), so the
 * instance's LINE getUserInfo (providers.ts) runs this first and refuses the
 * sign-in when it answers null.
 *
 * It checks, and answers null on any failure (never throws, never says why:
 * the caller logs nothing of the token):
 *   - three parts, a header whose alg is exactly HS256 (none, RS256, HS512 or
 *     a missing alg are refused, so a token can't choose its own check);
 *   - the signature: HMAC-SHA-256 over "header.payload" with the channel
 *     secret, compared in constant time;
 *   - iss is https://access.line.me, aud is our channel id (a string);
 *   - exp is a number after now; iat is a number no more than a minute
 *     ahead (clock skew);
 *   - sub is LINE's user id: 1 to 64 letters and digits (it becomes the
 *     placeholder's local part, placeholder.ts);
 *   - the nonce, when the sign-in sent one, is the one sent.
 *
 * HMAC is allowed outside the signer by mango/signer-only: no Data API
 * verifier takes an HMAC token.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const LINE_ISSUER = "https://access.line.me";

/** How far ahead of our clock an iat may be. */
const IAT_SKEW_SECONDS = 60;

export type LineIdTokenClaims = {
  iss: string;
  sub: string;
  aud: string;
  exp: number;
  iat: number;
  nonce?: string;
  name?: string;
  picture?: string;
  email?: string;
  [claim: string]: unknown;
};

export type LineIdTokenCheck = {
  channelId: string;
  channelSecret: string;
  /** The nonce this sign-in sent, if any. */
  nonce?: string;
  /** Seconds since the epoch (tests). */
  now?: () => number;
};

function decodePart(part: string): Record<string, unknown> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function verifyLineIdToken(
  token: string,
  check: LineIdTokenCheck,
): LineIdTokenClaims | null {
  if (!check.channelId || !check.channelSecret || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signaturePart] = parts;

  const header = decodePart(headerPart);
  if (!header || header.alg !== "HS256") return null;

  if (!/^[A-Za-z0-9_-]+$/.test(signaturePart)) return null;
  const given = Buffer.from(signaturePart, "base64url");
  const expected = createHmac("sha256", check.channelSecret)
    .update(`${headerPart}.${payloadPart}`)
    .digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  const claims = decodePart(payloadPart);
  if (!claims) return null;
  const now = (check.now ?? (() => Math.floor(Date.now() / 1000)))();
  if (claims.iss !== LINE_ISSUER) return null;
  if (typeof claims.aud !== "string" || claims.aud !== check.channelId) return null;
  if (typeof claims.exp !== "number" || !(claims.exp > now)) return null;
  if (typeof claims.iat !== "number" || claims.iat > now + IAT_SKEW_SECONDS) return null;
  if (typeof claims.sub !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(claims.sub)) return null;
  if (check.nonce !== undefined && claims.nonce !== check.nonce) return null;
  return claims as LineIdTokenClaims;
}
