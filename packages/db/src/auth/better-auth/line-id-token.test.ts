/**
 * Our own check of LINE's ID token (neon-move-plan.md §8b.9 row 4.5; spike
 * point 15). LINE signs a web login's ID token with HS256, keyed by the
 * channel secret. Better Auth's LINE provider only decodes it (decodeJwt), so
 * the instance's LINE getUserInfo checks it here first: the signature, the
 * algorithm, the issuer, the audience (our channel), the expiry, a future
 * iat, LINE's sub, and the nonce when one was sent.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyLineIdToken } from "./line-id-token";

const CHANNEL_ID = "1234567890";
const SECRET = "line-channel-secret-for-tests";
const NOW = 1_800_000_000;

const b64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** A token as LINE makes one: HS256 over header.payload, keyed by the channel secret. */
function lineToken(
  claims: Record<string, unknown> = {},
  options: { secret?: string; header?: Record<string, unknown> } = {},
) {
  const header = b64url(JSON.stringify(options.header ?? { typ: "JWT", alg: "HS256" }));
  const payload = b64url(
    JSON.stringify({
      iss: "https://access.line.me",
      sub: "U4af4980629a1b2c3d4e5f6a7b8c9d0e1",
      aud: CHANNEL_ID,
      exp: NOW + 3600,
      iat: NOW,
      amr: ["linesso"],
      name: "Somchai",
      picture: "https://profile.line-scdn.net/x",
      ...claims,
    }),
  );
  const signature = createHmac("sha256", options.secret ?? SECRET)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${signature}`;
}

const check = (token: string, nonce?: string) =>
  verifyLineIdToken(token, {
    channelId: CHANNEL_ID,
    channelSecret: SECRET,
    nonce,
    now: () => NOW,
  });

describe("verifyLineIdToken", () => {
  it("accepts LINE's token and gives its claims", () => {
    expect(check(lineToken({ email: "somchai@example.test" }))).toMatchObject({
      sub: "U4af4980629a1b2c3d4e5f6a7b8c9d0e1",
      aud: CHANNEL_ID,
      name: "Somchai",
      email: "somchai@example.test",
    });
  });

  it("refuses a wrong signature (signed with another secret)", () => {
    expect(check(lineToken({}, { secret: "someone-else's-secret" }))).toBeNull();
  });

  it("refuses a signature that is changed by one character", () => {
    const token = lineToken();
    const last = token.at(-1) === "A" ? "B" : "A";
    expect(check(token.slice(0, -1) + last)).toBeNull();
  });

  it("refuses a payload changed after signing (another sub)", () => {
    const [h, , s] = lineToken().split(".");
    const forged = b64url(
      JSON.stringify({
        iss: "https://access.line.me",
        sub: "Uattacker",
        aud: CHANNEL_ID,
        exp: NOW + 3600,
        iat: NOW,
      }),
    );
    expect(check(`${h}.${forged}.${s}`)).toBeNull();
  });

  it.each([
    ["none", { typ: "JWT", alg: "none" }],
    ["RS256", { typ: "JWT", alg: "RS256" }],
    ["ES256", { typ: "JWT", alg: "ES256" }],
    ["HS512", { typ: "JWT", alg: "HS512" }],
    ["no alg", { typ: "JWT" }],
  ])("refuses the algorithm %s, even signed with the secret", (_, header) => {
    expect(check(lineToken({}, { header }))).toBeNull();
  });

  it("refuses an unsigned token (alg none, empty signature)", () => {
    const [h, p] = lineToken({}, { header: { alg: "none" } }).split(".");
    expect(check(`${h}.${p}.`)).toBeNull();
  });

  it("refuses another channel's token (aud)", () => {
    expect(check(lineToken({ aud: "999" }))).toBeNull();
    expect(check(lineToken({ aud: [CHANNEL_ID] }))).toBeNull();
  });

  it("refuses another issuer", () => {
    expect(check(lineToken({ iss: "https://evil.example" }))).toBeNull();
    expect(check(lineToken({ iss: undefined }))).toBeNull();
  });

  it("refuses an expired token, and one with no exp", () => {
    expect(check(lineToken({ exp: NOW }))).toBeNull();
    expect(check(lineToken({ exp: NOW - 1 }))).toBeNull();
    expect(check(lineToken({ exp: undefined }))).toBeNull();
    expect(check(lineToken({ exp: String(NOW + 3600) }))).toBeNull();
  });

  it("refuses an iat more than a minute ahead, and one missing", () => {
    expect(check(lineToken({ iat: NOW + 61 }))).toBeNull();
    expect(check(lineToken({ iat: undefined }))).toBeNull();
    expect(check(lineToken({ iat: NOW + 60 }))).not.toBeNull();
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["not text", 42],
    ["with an @", "U1@x"],
    ["with a dot", "U1.invalid"],
    ["too long", "U" + "a".repeat(64)],
  ])("refuses a sub that is %s", (_, sub) => {
    expect(check(lineToken({ sub }))).toBeNull();
  });

  it("checks the nonce when one was sent, and only then", () => {
    expect(check(lineToken({ nonce: "n-1" }), "n-1")).not.toBeNull();
    expect(check(lineToken({ nonce: "n-2" }), "n-1")).toBeNull();
    expect(check(lineToken(), "n-1")).toBeNull();
    expect(check(lineToken({ nonce: "n-2" }))).not.toBeNull();
  });

  it.each([
    ["empty", ""],
    ["two parts", "a.b"],
    ["four parts", "a.b.c.d"],
    ["not JSON", "eyJhbGciOi.bm90IGpzb24.c2ln"],
  ])("refuses a malformed token (%s) without throwing", (_, token) => {
    expect(check(token)).toBeNull();
  });

  it("refuses everything with an empty channel secret or channel id", () => {
    const token = lineToken();
    expect(
      verifyLineIdToken(token, { channelId: CHANNEL_ID, channelSecret: "", now: () => NOW }),
    ).toBeNull();
    expect(
      verifyLineIdToken(token, { channelId: "", channelSecret: SECRET, now: () => NOW }),
    ).toBeNull();
  });
});
