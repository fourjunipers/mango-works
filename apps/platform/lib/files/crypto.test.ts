/**
 * The encryption helper of file storage (lib/files/crypto.ts; the building
 * plan, revision 2, section 4, FILES_KEYS): AES-256-GCM, a fresh nonce for
 * every value, the key's id beside it, and what the value belongs to bound
 * in, so that "a token copied to another shop's row doesn't decrypt".
 */
import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseKeys, seal, sealedWithNewestKey, tokenBinding, unseal } from "./crypto";

const key = () => randomBytes(32).toString("base64");
const one = parseKeys(`k1:${key()}`)!;
const shopA = randomUUID();
const shopB = randomUUID();
const token = `1//${randomBytes(40).toString("base64url")}`;

describe("FILES_KEYS", () => {
  it("one key, or several with the newest first, each with an id", () => {
    const keys = parseKeys(`k2:${key()},k1:${key()}`);
    expect(keys?.map((k) => k.id)).toEqual(["k2", "k1"]);
    expect(keys?.every((k) => k.key.length === 32)).toBe(true);
    expect(parseKeys(` k1:${key()} `)?.length).toBe(1);
  });

  it.each([
    ["nothing", ""],
    ["no id", key()],
    ["a short key", `k1:${randomBytes(16).toString("base64")}`],
    ["a long key", `k1:${randomBytes(33).toString("base64")}`],
    ["not base64", "k1:!!!!"],
    ["an id twice", `k1:${key()},k1:${key()}`],
    ["an id with a dot", `k.1:${key()}`],
    ["an empty entry", `k1:${key()},`],
  ])("%s is no key set", (_what, value) => expect(parseKeys(value)).toBeNull());

  it("undefined is no key set", () => expect(parseKeys(undefined)).toBeNull());
});

describe("sealing a value", () => {
  it("comes back with the same binding, and looks as the database expects", () => {
    const sealed = seal(one, token, tokenBinding(shopA));
    expect(sealed).toMatch(/^v1\.k1\.[A-Za-z0-9_-]{40,2000}$/);
    expect(sealed.length).toBeGreaterThanOrEqual(46);
    expect(sealed).not.toContain(token);
    expect(unseal(one, sealed, tokenBinding(shopA))).toBe(token);
  });

  it("the same value sealed twice gives two different texts (a fresh nonce)", () => {
    expect(seal(one, token, tokenBinding(shopA))).not.toBe(seal(one, token, tokenBinding(shopA)));
  });

  it("a token copied to another shop's row doesn't decrypt", () => {
    const sealed = seal(one, token, tokenBinding(shopA));
    expect(unseal(one, sealed, tokenBinding(shopB))).toBeNull();
    // Nor as anything else of the same shop.
    expect(unseal(one, sealed, `passport-number:${shopA}`)).toBeNull();
  });

  it("a changed byte, a cut text, another key or an unknown key id: null, never an error", () => {
    const sealed = seal(one, token, tokenBinding(shopA));
    const [v, id, body] = sealed.split(".");
    const bytes = Buffer.from(body, "base64url");
    bytes[bytes.length - 20] ^= 1;
    const tries = [
      `${v}.${id}.${bytes.toString("base64url")}`,
      `${v}.${id}.${body.slice(0, 20)}`,
      `${v}.k9.${body}`,
      `v2.${id}.${body}`,
      `${v}.${id}`,
      "",
      "not sealed at all",
    ];
    for (const text of tries) expect(unseal(one, text, tokenBinding(shopA))).toBeNull();
    expect(unseal(parseKeys(`k1:${key()}`)!, sealed, tokenBinding(shopA))).toBeNull();
  });

  it("after a key change: the old value still opens, new values use the new key, and the old one is seen as due", () => {
    const old = seal(one, token, tokenBinding(shopA));
    const both = parseKeys(`k2:${key()},k1:${one[0].key.toString("base64")}`)!;
    expect(unseal(both, old, tokenBinding(shopA))).toBe(token);
    expect(sealedWithNewestKey(both, old)).toBe(false);
    const fresh = seal(both, token, tokenBinding(shopA));
    expect(fresh.startsWith("v1.k2.")).toBe(true);
    expect(sealedWithNewestKey(both, fresh)).toBe(true);
    // Once the old key is gone, the old text can't be read any more.
    expect(unseal(parseKeys(`k2:${both[0].key.toString("base64")}`)!, old, tokenBinding(shopA))).toBeNull();
  });
});
