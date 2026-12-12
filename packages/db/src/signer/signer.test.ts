/**
 * The signer (neon-move-plan.md §8b.1, §8b.9 row 4.1): four functions, a
 * constant role in each, the lifetimes of §8b.1, and nothing that signs
 * arbitrary claims. Every token: header `alg: ES256` and our `kid`; claims
 * `role`, `iat`, `exp`, and `sub` for the two with a user; never `nbf`.
 *
 * Where the stacks differ (§8b.1, T1, T9): Neon refuses a token with no `kid`
 * and the local PostgREST accepts one (it tries every key in the set); Neon
 * accepts a future `iat` or `nbf` and the local PostgREST refuses them; Neon
 * accepts a token with no `exp`. These tests pin the signer itself, never a
 * database's check: whatever either stack lets through, the signer sets
 * `kid`, `iat` and `exp` and never `nbf`.
 */
import {
  createPublicKey,
  generateKeyPairSync,
  verify,
  type KeyObject,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkedSession } from "../auth/checked";
import { createSigner, LIFETIME, RESIGN_BEFORE } from "./core";

const USER_ID = "7579f090-d377-45d0-9ccf-a5a30d15980b";
const KID = "local-2026-12-test";

function testKey(kid = KID): { kid: string; privateKey: KeyObject } {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { kid, privateKey };
}

/** A clock fixed half a second past a whole second (so flooring shows). */
const T0 = 1_765_400_000_500;
const fixed =
  (ms = T0) =>
  () =>
    ms;

type Decoded = {
  header: Record<string, unknown>;
  claims: Record<string, unknown>;
  signed: string;
  signature: Buffer;
};

function decode(token: string): Decoded {
  const [h, c, s] = token.split(".");
  return {
    header: JSON.parse(Buffer.from(h, "base64url").toString()),
    claims: JSON.parse(Buffer.from(c, "base64url").toString()),
    signed: `${h}.${c}`,
    signature: Buffer.from(s, "base64url"),
  };
}

const session = () => checkedSession({ id: USER_ID, email: "a@b.test" });

/** One row per signing function: how to call it, its role, life and sub. */
const KINDS = [
  {
    name: "userToken",
    role: "authenticated",
    life: 60,
    sub: true,
    call: (s: ReturnType<typeof createSigner>) => s.userToken(session()),
  },
  {
    name: "platformServerToken",
    role: "platform_server",
    life: 60,
    sub: true,
    call: (s: ReturnType<typeof createSigner>) =>
      s.platformServerToken(session()),
  },
  {
    name: "serviceRoleToken",
    role: "service_role",
    life: 60,
    sub: false,
    call: (s: ReturnType<typeof createSigner>) => s.serviceRoleToken(),
  },
  {
    name: "anonToken",
    role: "anon",
    life: 600,
    sub: false,
    call: (s: ReturnType<typeof createSigner>) => s.anonToken(),
  },
] as const;

describe("the lifetimes of §8b.1", () => {
  it("user, platform_server and service_role 60 s, anon 600 s, re-signed 60 s early", () => {
    expect(LIFETIME).toEqual({
      authenticated: 60,
      platform_server: 60,
      service_role: 60,
      anon: 600,
    });
    expect(RESIGN_BEFORE).toBe(60);
  });
});

describe("what a signer offers", () => {
  it("the four functions, the fresh anon token and its kid, nothing that takes claims", () => {
    const signer = createSigner(testKey(), { now: fixed() });
    expect(Object.keys(signer).sort()).toEqual(
      [
        "anonToken",
        "freshAnonToken",
        "kid",
        "platformServerToken",
        "serviceRoleToken",
        "userToken",
      ].sort(),
    );
    expect(signer.kid).toBe(KID);
  });
});

describe.each(KINDS)("$name", (kind) => {
  const key = testKey();
  const signer = () => createSigner(key, { now: fixed() });
  const token = () => decode(kind.call(signer()));

  it("is signed ES256 by our key (a valid signature over header.claims)", () => {
    const { signed, signature } = token();
    const ok = verify(
      "SHA256",
      Buffer.from(signed),
      { key: createPublicKey(key.privateKey), dsaEncoding: "ieee-p1363" },
      signature,
    );
    expect(ok).toBe(true);
  });

  it("header: alg ES256 and our kid, nothing else", () => {
    expect(token().header).toEqual({ alg: "ES256", kid: KID });
  });

  it("always sets kid (Neon refuses a token without one; the local stack accepts it)", () => {
    expect(typeof token().header.kid).toBe("string");
    expect(token().header.kid).toBe(KID);
  });

  it("always sets iat (Neon would accept a token without one)", () => {
    expect(token().claims).toHaveProperty("iat");
  });

  it("always sets exp (Neon accepts a token without one, and it would never run out)", () => {
    expect(token().claims).toHaveProperty("exp");
  });

  it("never sets nbf (the local stack refuses a future nbf; Neon accepts it)", () => {
    expect(token().claims).not.toHaveProperty("nbf");
  });

  it(`role is the constant ${kind.role}`, () => {
    expect(token().claims.role).toBe(kind.role);
  });

  it(
    kind.sub ? "sub is the checked session's user id" : "carries no sub",
    () => {
      if (kind.sub) expect(token().claims.sub).toBe(USER_ID);
      else expect(token().claims).not.toHaveProperty("sub");
    },
  );

  it("claims: role, iat, exp (and sub with a user), nothing else", () => {
    const expected = kind.sub
      ? ["exp", "iat", "role", "sub"]
      : ["exp", "iat", "role"];
    expect(Object.keys(token().claims).sort()).toEqual(expected);
  });

  it("exp and iat are whole seconds", () => {
    const { iat, exp } = token().claims;
    expect(Number.isInteger(iat)).toBe(true);
    expect(Number.isInteger(exp)).toBe(true);
  });

  it("iat is now (the fixed clock, in whole seconds)", () => {
    expect(token().claims.iat).toBe(Math.floor(T0 / 1000));
  });

  it(`exp − iat is exactly ${kind.life}`, () => {
    const { iat, exp } = token().claims as { iat: number; exp: number };
    expect(exp - iat).toBe(kind.life);
  });

  it("refuses to return a token whose exp is further ahead than its lifetime", () => {
    // The clock steps back 10 s between signing and the last check (a clock
    // set back under a running server): exp is then 10 s further ahead than
    // the token's life, and nothing is handed out.
    let calls = 0;
    const stepping = () => (calls++ === 0 ? T0 : T0 - 10_000);
    const s = createSigner(key, { now: stepping });
    expect(() => kind.call(s)).toThrow(/further ahead than its lifetime/);
  });
});

describe("the user functions take the helper's checked session, never an id", () => {
  const signer = () => createSigner(testKey(), { now: fixed() });

  it.each(["userToken", "platformServerToken"] as const)(
    "%s refuses a plain object with the same fields",
    (fn) => {
      const forged = { id: USER_ID, email: "a@b.test" };
      // @ts-expect-error: a plain object is not a checked session.
      expect(() => signer()[fn](forged)).toThrow(/checked session/);
    },
  );

  it.each(["userToken", "platformServerToken"] as const)(
    "%s refuses a copy of a checked session",
    (fn) => {
      // A spread keeps the type's brand, so only the runtime mark (a
      // WeakSet of the helper's own objects) can refuse it, and does.
      const copy = { ...session() };
      expect(() => signer()[fn](copy)).toThrow(/checked session/);
    },
  );

  it.each(["userToken", "platformServerToken"] as const)(
    "%s refuses a string",
    (fn) => {
      // @ts-expect-error: an id typed in is not a session.
      expect(() => signer()[fn](USER_ID)).toThrow(/checked session/);
    },
  );

  it("a checked session cannot be changed after the check", () => {
    const s = session();
    expect(() => {
      (s as { id: string }).id = "00000000-0000-4000-8000-000000000000";
    }).toThrow();
    expect(s.id).toBe(USER_ID);
  });

  it("refuses a checked session whose id is not a uuid", () => {
    const odd = checkedSession({ id: "u1", email: null });
    expect(() => signer().userToken(odd)).toThrow(/uuid/);
    expect(() => signer().platformServerToken(odd)).toThrow(/uuid/);
  });
});

describe("the kept anon token", () => {
  const key = testKey();

  it("is kept and handed out again before its re-sign time", () => {
    let now = T0;
    const s = createSigner(key, { now: () => now });
    const first = s.anonToken();
    const { exp } = decode(first).claims as { exp: number };
    now = (exp - RESIGN_BEFORE - 1) * 1000 + 999; // the last ms before
    expect(s.anonToken()).toBe(first);
  });

  it("is never handed out at or after its re-sign time (a minute before it runs out)", () => {
    let now = T0;
    const s = createSigner(key, { now: () => now });
    const first = s.anonToken();
    const { exp } = decode(first).claims as { exp: number };
    now = (exp - RESIGN_BEFORE) * 1000; // exactly the re-sign time
    const second = s.anonToken();
    expect(second).not.toBe(first);
    const c = decode(second).claims as { iat: number; exp: number };
    expect(c.iat).toBe(exp - RESIGN_BEFORE);
    expect(c.exp - c.iat).toBe(600);
  });

  it("is never handed out once it has run out", () => {
    let now = T0;
    const s = createSigner(key, { now: () => now });
    const first = s.anonToken();
    const { exp } = decode(first).claims as { exp: number };
    now = (exp + 5) * 1000;
    expect(s.anonToken()).not.toBe(first);
  });

  it("is not handed out if the clock went back so far that its exp is beyond 600 s", () => {
    let now = T0;
    const s = createSigner(key, { now: () => now });
    const first = s.anonToken();
    now = T0 - 30_000;
    const second = s.anonToken();
    expect(second).not.toBe(first);
    const c = decode(second).claims as { iat: number; exp: number };
    expect(c.iat).toBe(Math.floor((T0 - 30_000) / 1000));
  });

  it("each signer keeps its own (a new key never hands out the old key's token)", () => {
    const a = createSigner(key, { now: fixed() });
    const b = createSigner(testKey("other-kid"), { now: fixed() });
    expect(decode(a.anonToken()).header.kid).toBe(KID);
    expect(decode(b.anonToken()).header.kid).toBe("other-kid");
  });
});

describe("freshAnonToken(): the data path's retry drops the kept anon token (5.1)", () => {
  const key = testKey();

  it("takes no argument: role and life stay the signer's constants", () => {
    const s = createSigner(key, { now: fixed() });
    expect(s.freshAnonToken.length).toBe(0);
    // @ts-expect-error: it takes nothing, so no role, life or claims can be given.
    s.freshAnonToken({ role: "service_role" });
    // @ts-expect-error: not a life either.
    s.freshAnonToken(3600);
  });

  it("makes a new anon token with a 10-minute life, even before the kept one's re-sign time", () => {
    let now = T0;
    const s = createSigner(key, { now: () => now });
    const kept = s.anonToken();
    now = T0 + 1_000;
    const fresh = s.freshAnonToken();
    expect(fresh).not.toBe(kept);
    const { header, claims } = decode(fresh);
    expect(header).toEqual({ alg: "ES256", kid: KID });
    expect(Object.keys(claims).sort()).toEqual(["exp", "iat", "role"]);
    expect(claims.role).toBe("anon");
    expect((claims.exp as number) - (claims.iat as number)).toBe(600);
    expect(claims.iat).toBe(Math.floor((T0 + 1_000) / 1000));
  });

  it("whatever it is given at run time (typing is erased), it is still anon for 600 s", () => {
    const s = createSigner(key, { now: fixed() });
    const call = s.freshAnonToken as unknown as (...a: unknown[]) => string;
    const { claims } = decode(
      call({ role: "service_role", sub: USER_ID }, 99_999),
    );
    expect(claims.role).toBe("anon");
    expect(claims.sub).toBeUndefined();
    expect((claims.exp as number) - (claims.iat as number)).toBe(600);
  });

  it("the old kept token is dropped: anonToken() hands out the fresh one from then on", () => {
    let now = T0;
    const s = createSigner(key, { now: () => now });
    const kept = s.anonToken();
    now = T0 + 2_000;
    const fresh = s.freshAnonToken();
    now = T0 + 3_000;
    expect(s.anonToken()).toBe(fresh);
    expect(s.anonToken()).not.toBe(kept);
  });
});
