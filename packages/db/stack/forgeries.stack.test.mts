// The 17 forgeries of trial T9 (neon-move-plan.md §8b.10, results), each
// refused by the local PostgREST with the stack's ES256 key set {A, B}
// (stack/make-keys.mts). Neon refused all 17 too (T1), except that a token
// with no `role` runs there as Neon's `anonymous` role, stopped only by
// grants (case 15).
//
// Then the edges where the two stacks differ, each pinned as the LOCAL
// stack's behaviour and named as such (§8b.1): a token with no `kid` is
// accepted locally (Neon refuses it); a future `iat` or `nbf` is refused
// locally (Neon accepts them); a token with no `exp` is accepted on both.
// The signer never relies on any of these: it always sets `kid`, `iat` and
// `exp` and never `nbf` (src/signer/signer.test.ts).
//
// Forgeries that need the trusted key start from the real signer (a clock
// set back for the expired ones); the rest come from testing/forge.mts,
// which holds a stranger's key of its own.
import { beforeAll, describe, expect, it } from "vitest";
import { checkedSession } from "../src/auth/checked.ts";
import { createSigner } from "../src/signer/core.ts";
import {
  forgeHs256,
  forgeToken,
  forgeUnsigned,
  publicPem,
  strangerKey,
  withClaims,
} from "../testing/forge.mts";
import {
  readStackKeys,
  SCHEMA_FINGERPRINT_SQL,
  waitForRestReady,
} from "../testing/stack.mts";
import {
  migrate,
  restAdminUrl,
  restUrl,
  stackUrl,
  withClient,
} from "./helpers.mts";

const keys = readStackKeys();
const A = keys.signing;
const USER = "11111111-2222-4333-8444-555555555555";
const now = () => Math.floor(Date.now() / 1000);
const withA = (
  claims: Record<string, unknown>,
  header: Record<string, unknown> = { alg: "ES256", kid: A.kid },
) => forgeToken(claims, { key: A.privateKey, header });

beforeAll(async () => {
  await migrate(stackUrl());
  const expected = await withClient(stackUrl(), async (c) =>
    (await c.query<{ x: string }>(SCHEMA_FINGERPRINT_SQL)).rows.map((r) => r.x),
  );
  await waitForRestReady({ adminUrl: restAdminUrl(), expected });
}, 120_000);

/** A read anon may make (the stations): 200 for any token that is accepted. */
async function call(token: string | null) {
  const headers: Record<string, string> = { accept: "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const r = await fetch(`${restUrl()}/stations?select=name_en&limit=1`, {
    headers,
  });
  const text = await r.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* text */
  }
  const code =
    body && typeof body === "object" && !Array.isArray(body) && "code" in body
      ? String((body as { code: unknown }).code)
      : null;
  return {
    status: r.status,
    code,
    rows: Array.isArray(body) ? body.length : null,
  };
}

const serviceClaims = () => ({
  role: "service_role",
  iat: now(),
  exp: now() + 60,
});

const FORGERIES: [number, string, () => string | null, { code?: string }?][] = [
  [1, "no token", () => null, { code: "PGRST302" }],
  [
    2,
    "a changed payload (a user's token made service_role, A's signature kept)",
    () =>
      withClaims(
        createSigner(A).userToken(checkedSession({ id: USER, email: null })),
        serviceClaims(),
      ),
  ],
  [
    3,
    "key C under kid A",
    () => forgeToken(serviceClaims(), { header: { alg: "ES256", kid: A.kid } }),
  ],
  [
    4,
    "key C under its own kid",
    () =>
      forgeToken(serviceClaims(), {
        header: { alg: "ES256", kid: strangerKey.kid },
      }),
  ],
  [
    5,
    "key C with no kid",
    () => forgeToken(serviceClaims(), { header: { alg: "ES256" } }),
  ],
  [
    6,
    "alg none with kid A",
    () => forgeUnsigned(serviceClaims(), { kid: A.kid }),
  ],
  [7, "alg none with no kid", () => forgeUnsigned(serviceClaims())],
  [
    8,
    "HS256 with the key set's text as the secret",
    () => forgeHs256(keys.jwksText, serviceClaims(), { kid: A.kid }),
  ],
  [
    9,
    "HS256 with the public JWK's text",
    () =>
      forgeHs256(JSON.stringify(A.publicJwk), serviceClaims(), { kid: A.kid }),
  ],
  [
    10,
    "HS256 with the public key's PEM",
    () => forgeHs256(publicPem(A.publicJwk), serviceClaims(), { kid: A.kid }),
  ],
  [
    11,
    "HS256 with the x coordinate",
    () => forgeHs256(A.publicJwk.x, serviceClaims(), { kid: A.kid }),
  ],
  [
    12,
    "HS256 with the key set's text and no kid",
    () => forgeHs256(keys.jwksText, serviceClaims()),
  ],
  [
    13,
    "expired 5 minutes ago (the signer, its clock 6 minutes back)",
    () =>
      createSigner(A, { now: () => Date.now() - 360_000 }).serviceRoleToken(),
    { code: "PGRST303" },
  ],
  [
    14,
    "expired 60 s ago (the signer, its clock 2 minutes back)",
    () =>
      createSigner(A, { now: () => Date.now() - 120_000 }).serviceRoleToken(),
    { code: "PGRST303" },
  ],
  [
    15,
    "no role (local: refused; Neon: runs as `anonymous`)",
    () => withA({ iat: now(), exp: now() + 60 }),
  ],
  [
    16,
    "a role that does not exist",
    () => withA({ role: "mw_no_such_role", iat: now(), exp: now() + 60 }),
    { code: "22023" },
  ],
  [
    17,
    "role postgres",
    () => withA({ role: "postgres", iat: now(), exp: now() + 60 }),
    { code: "42501" },
  ],
];

describe("the 17 forgeries of T9, each refused by the local PostgREST", () => {
  it("the set is the stack's two keys, and a good token is accepted (the check can pass)", async () => {
    expect(keys.jwks.keys.map((k) => k.kid)).toEqual([A.kid, keys.second.kid]);
    const r = await call(createSigner(A).anonToken());
    expect(r.status).toBe(200);
    expect(r.rows).toBe(1);
  });

  it("there are 17", () => {
    expect(FORGERIES.map(([n]) => n)).toEqual(
      Array.from({ length: 17 }, (_, i) => i + 1),
    );
  });

  it.each(FORGERIES)("%i. %s: refused", async (_, __, make, expected) => {
    const r = await call(make());
    expect([401, 403]).toContain(r.status);
    expect(r.rows).toBeNull();
    if (expected?.code) expect(r.code).toBe(expected.code);
  });
});

describe("where the stacks differ: the LOCAL stack's behaviour, pinned", () => {
  it("no kid, signed by a trusted key: accepted locally (it tries every key); Neon refuses it", async () => {
    const r = await call(
      withA({ role: "anon", iat: now(), exp: now() + 60 }, { alg: "ES256" }),
    );
    expect(r.status).toBe(200);
  });

  it("key B under kid A (a trusted key, the wrong kid): refused on both stacks", async () => {
    const r = await call(
      forgeToken(
        { role: "anon", iat: now(), exp: now() + 60 },
        { key: keys.second.privateKey, header: { alg: "ES256", kid: A.kid } },
      ),
    );
    expect([401, 403]).toContain(r.status);
  });

  it("an iat 5 minutes ahead: refused locally; Neon accepts it", async () => {
    const r = await call(
      withA({ role: "anon", iat: now() + 300, exp: now() + 600 }),
    );
    expect([401, 403]).toContain(r.status);
  });

  it("an nbf 5 minutes ahead: refused locally; Neon accepts it", async () => {
    const r = await call(
      withA({ role: "anon", iat: now(), nbf: now() + 300, exp: now() + 600 }),
    );
    expect([401, 403]).toContain(r.status);
  });

  it("no exp: accepted locally, and on Neon (why the signer always sets one)", async () => {
    const r = await call(withA({ role: "anon", iat: now() }));
    expect(r.status).toBe(200);
  });
});
