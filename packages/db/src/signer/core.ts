/**
 * The signer (neon-move-plan.md §8b.1, §8b.3 (b2), §8b.4 (d)): every token
 * the Data API sees is made here, and nothing else can make one.
 *
 * Four functions, one per kind of token, each with its role a constant:
 *
 *   userToken(session)            authenticated    sub = session.id   60 s
 *   platformServerToken(session)  platform_server  sub = session.id   60 s
 *   serviceRoleToken()            service_role     no sub             60 s
 *   anonToken()                   anon             no sub            600 s, kept
 *                                                  and signed again 60 s before
 *                                                  it runs out
 *   freshAnonToken()              anon             no sub            600 s, a new
 *                                                  one, kept in place of the old
 *
 * freshAnonToken() is the data path's retry (neon-move-plan.md, stage 5
 * build outline, row 5.1): a call the Data API refused for its token is sent
 * again with a new token, never the kept one. It takes no argument, so it
 * can only make another anon token with anon's life.
 *
 * Header: `alg: ES256` and our `kid`, nothing else. Claims: `role`, `iat`,
 * `exp`, and `sub` for the two with a user; never `nbf`; nothing else. No
 * function takes claims. The two user functions take the sign-in helper's
 * checked session (src/auth/checked.ts), never an id.
 *
 * Neither stack's checks are relied on (§8b.1): Neon accepts a token with no
 * `exp` and a future `iat` or `nbf`, so the signer sets `kid`, `iat` and
 * `exp` itself and refuses to hand out a token whose `exp` is further ahead
 * than its life.
 *
 * Not server-only itself, so the tests and testing/stack.mts can build a
 * signer around a key they hold; apps reach it only through
 * `@mango/db/signer` (./index.ts), which is server-only and reads the site's
 * key. Not in package.json's exports.
 */
import { createSign, type KeyObject } from "node:crypto";
import { isCheckedSession, type CheckedSession } from "../auth/checked.ts";

/** Each role's life in seconds (§8b.1, K4, K5). */
export const LIFETIME = Object.freeze({
  authenticated: 60,
  platform_server: 60,
  service_role: 60,
  anon: 600,
} as const);

/** The kept anon token is signed again this many seconds before it runs out. */
export const RESIGN_BEFORE = 60;

type Role = keyof typeof LIFETIME;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const b64url = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

export type Signer = {
  /** The kid every token from this signer carries (public). */
  readonly kid: string;
  userToken(session: CheckedSession): string;
  platformServerToken(session: CheckedSession): string;
  serviceRoleToken(): string;
  anonToken(): string;
  /** A new anon token (600 s), which replaces the kept one. No argument. */
  freshAnonToken(): string;
};

/**
 * A signer around one key. `now` is the clock in milliseconds (Date.now);
 * the tests fix it.
 */
export function createSigner(
  key: { kid: string; privateKey: KeyObject },
  { now = Date.now }: { now?: () => number } = {},
): Signer {
  const { kid, privateKey } = key;
  const header = b64url({ alg: "ES256", kid });
  const seconds = () => Math.floor(now() / 1000);

  function sign(
    role: Role,
    sub: string | undefined,
  ): { token: string; exp: number } {
    const life = LIFETIME[role];
    const iat = seconds();
    const exp = iat + life;
    const claims =
      sub === undefined ? { role, iat, exp } : { role, sub, iat, exp };
    const body = b64url(claims);
    const signature = createSign("SHA256")
      .update(`${header}.${body}`)
      .sign({ key: privateKey, dsaEncoding: "ieee-p1363" })
      .toString("base64url");
    // The last check before anything leaves: exp is never further ahead
    // than the token's life, by the clock as it reads now.
    if (exp - seconds() > life)
      throw new Error(
        `signer: the ${role} token's exp is further ahead than its lifetime`,
      );
    return { token: `${header}.${body}.${signature}`, exp };
  }

  function userId(session: CheckedSession): string {
    if (!isCheckedSession(session))
      throw new Error(
        "signer: a user token needs the sign-in helper's checked session",
      );
    if (!UUID.test(session.id))
      throw new Error("signer: the checked session's user id is not a uuid");
    return session.id;
  }

  let kept: { token: string; exp: number } | null = null;

  return Object.freeze({
    kid,
    userToken: (session: CheckedSession) =>
      sign("authenticated", userId(session)).token,
    platformServerToken: (session: CheckedSession) =>
      sign("platform_server", userId(session)).token,
    serviceRoleToken: () => sign("service_role", undefined).token,
    anonToken: () => {
      // Handed out again only before its re-sign time, and only while its
      // exp is no further ahead than its life (a clock set back says no).
      if (kept) {
        const at = seconds();
        if (at < kept.exp - RESIGN_BEFORE && kept.exp - at <= LIFETIME.anon)
          return kept.token;
      }
      kept = sign("anon", undefined);
      return kept.token;
    },
    freshAnonToken: () => {
      kept = sign("anon", undefined);
      return kept.token;
    },
  });
}
