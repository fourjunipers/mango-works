import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseKeys } from "./crypto";
import {
  PASSPORT_NUMBER_MAX,
  STORED_PASSPORT_NUMBER,
  agreementPart,
  fingerprintIn,
  lockPassportNumber,
  lockPassportNumberAgain,
  passportFingerprint,
  readAgreementPart,
  readPassportNumber,
  sameAsStored,
} from "./passport-number";

/** Made up for this run: no real key and no real passport. */
const key = (id: string) => `${id}:${randomBytes(32).toString("base64")}`;
const K1 = key("k1");
const K2 = key("k2");
const old = parseKeys(K1)!;
const both = parseKeys(`${K2},${K1}`)!;
const onlyNew = parseKeys(K2)!;
const shop = randomUUID();
const otherShop = randomUUID();
const NUMBER = "AB 123-456 c";

const locked = (number = NUMBER, keys = old, tenant = shop) => {
  const done = lockPassportNumber(keys, tenant, number);
  if (!done.ok) throw new Error(done.reason);
  return done.stored;
};

describe("locking and reading", () => {
  it("what was typed comes back, without the spaces around it", () => {
    const stored = locked(`  ${NUMBER} `);
    expect(stored).toMatch(STORED_PASSPORT_NUMBER);
    expect(readPassportNumber(old, shop, stored)).toEqual({ ok: true, number: NUMBER });
  });

  it("the stored text holds the number nowhere, in no spelling", () => {
    const stored = locked("X1234567");
    for (const look of ["X1234567", "x1234567", Buffer.from("X1234567").toString("base64"), Buffer.from("X1234567").toString("hex")])
      expect(stored).not.toContain(look);
  });

  it("the same number locked twice: two different texts, one fingerprint", () => {
    const [a, b] = [locked(), locked()];
    expect(a).not.toBe(b);
    expect(fingerprintIn(a)).toBe(fingerprintIn(b));
    expect(fingerprintIn(a)).toMatch(/^k1[.][0-9a-f]{64}$/);
  });

  it("nothing, only spaces, more than 30 characters, a line break or a control character: refused, and never repeated", () => {
    expect(lockPassportNumber(old, shop, "")).toEqual({ ok: false, reason: "empty" });
    expect(lockPassportNumber(old, shop, "   ")).toEqual({ ok: false, reason: "empty" });
    expect(lockPassportNumber(old, shop, "A".repeat(PASSPORT_NUMBER_MAX))).toMatchObject({ ok: true });
    expect(lockPassportNumber(old, shop, "A".repeat(PASSPORT_NUMBER_MAX + 1))).toEqual({ ok: false, reason: "too_long" });
    expect(lockPassportNumber(old, shop, "AB\n12")).toEqual({ ok: false, reason: "bad_input" });
    expect(lockPassportNumber(old, shop, "AB\u000012")).toEqual({ ok: false, reason: "bad_input" });
    expect(PASSPORT_NUMBER_MAX).toBe(30);
  });
});

describe("bound to the shop and a random id stored with it, never the customer", () => {
  it("another shop can't read it", () => {
    expect(readPassportNumber(old, otherShop, locked())).toEqual({ ok: false, reason: "unreadable" });
  });

  it("the random id of another value does not open it", () => {
    const [a, b] = [locked("ONE11111"), locked("TWO22222")];
    const [idA, sealedA] = a.split(":");
    const [idB] = b.split(":");
    expect(idA).not.toBe(idB);
    expect(readPassportNumber(old, shop, [idB, sealedA, fingerprintIn(a)].join(":"))).toEqual({ ok: false, reason: "unreadable" });
  });

  it("no customer is asked for: the same stored text reads on any customer of the shop (a merge can move it)", () => {
    expect(lockPassportNumber.length).toBe(3);
    expect(readPassportNumber.length).toBe(3);
  });

  it("a changed byte, a key we don't hold, half a text, nothing: unreadable, and nothing is thrown", () => {
    const stored = locked();
    // Not the locked text's last character: only two of its six bits count, so another one there can be the same bytes.
    const flipped = stored.replace(/.(?=.{9}:k1[.][0-9a-f]{64}$)/, (c) => (c === "A" ? "B" : "A"));
    expect(flipped).not.toBe(stored);
    for (const bad of [flipped, stored.slice(0, 40), "", "x", "::", stored.replace(".k1.", ".k9."), `${stored}:more`])
      expect(readPassportNumber(old, shop, bad)).toEqual({ ok: false, reason: "unreadable" });
    expect(readPassportNumber(onlyNew, shop, stored)).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("the fingerprint", () => {
  it("capitals, spaces and hyphens are evened out first", () => {
    const print = passportFingerprint(old, shop, "AB123456C");
    for (const spelled of ["ab123456c", "AB 123 456 C", "ab-123-456-c", " Ab 123-456 c  ", NUMBER])
      expect(passportFingerprint(old, shop, spelled)).toBe(print);
    expect(passportFingerprint(old, shop, "AB123456D")).not.toBe(print);
    expect(fingerprintIn(locked())).toBe(`k1.${print}`);
  });

  it("includes the shop: the same number in two shops has two fingerprints", () => {
    expect(passportFingerprint(old, otherShop, NUMBER)).not.toBe(passportFingerprint(old, shop, NUMBER));
  });

  it("is keyed, with a key of its own: another key gives another fingerprint, and it is not a plain checksum", () => {
    expect(passportFingerprint(onlyNew, shop, NUMBER)).not.toBe(passportFingerprint(old, shop, NUMBER));
    // The newest key decides.
    expect(passportFingerprint(both, shop, NUMBER)).toBe(passportFingerprint(onlyNew, shop, NUMBER));
  });
});

describe("saving the form: only a different number is passed on", () => {
  it("the same as stored, whatever key locked it: the same", () => {
    const stored = locked();
    expect(sameAsStored(old, shop, stored, NUMBER)).toBe(true);
    expect(sameAsStored(old, shop, stored, ` ${NUMBER} `)).toBe(true);
    // After a key change the fingerprints differ; the number is compared, not they.
    expect(sameAsStored(both, shop, stored, NUMBER)).toBe(true);
  });

  it("another number, another spelling, or a stored text that can't be read: not the same", () => {
    const stored = locked();
    expect(sameAsStored(old, shop, stored, "AB123456C")).toBe(false);
    expect(sameAsStored(old, shop, stored, "ZZ999")).toBe(false);
    expect(sameAsStored(old, shop, stored, "")).toBe(false);
    expect(sameAsStored(onlyNew, shop, stored, NUMBER)).toBe(false);
    expect(sameAsStored(old, shop, null, "")).toBe(true);
    expect(sameAsStored(old, shop, null, NUMBER)).toBe(false);
  });
});

describe("the key change: locking again with the new key", () => {
  it("a number locked with the old key is locked with the new one: still the number, the same random id, a new fingerprint", () => {
    const stored = locked();
    const again = lockPassportNumberAgain(both, shop, stored);
    if (!again.ok || !again.changed) throw new Error("not locked again");
    expect(again.stored).toMatch(STORED_PASSPORT_NUMBER);
    expect(again.stored).toContain(".k2.");
    expect(again.stored.split(":")[0]).toBe(stored.split(":")[0]);
    expect(readPassportNumber(both, shop, again.stored)).toEqual({ ok: true, number: NUMBER });
    // The old key can go: the new one alone reads it.
    expect(readPassportNumber(onlyNew, shop, again.stored)).toEqual({ ok: true, number: NUMBER });
    expect(fingerprintIn(again.stored)).toBe(`k2.${passportFingerprint(both, shop, NUMBER)}`);
    expect(fingerprintIn(again.stored)).not.toBe(fingerprintIn(stored));
  });

  it("a second run finds nothing to do", () => {
    const first = lockPassportNumberAgain(both, shop, locked());
    if (!first.ok || !first.changed) throw new Error("not locked again");
    expect(lockPassportNumberAgain(both, shop, first.stored)).toEqual({ ok: true, changed: false });
    expect(lockPassportNumberAgain(old, shop, locked())).toEqual({ ok: true, changed: false });
  });

  it("the newest key locked it but the fingerprint is an older key's: the fingerprint alone is made new", () => {
    const stored = locked(NUMBER, both);
    const stale = [...stored.split(":").slice(0, 2), `k1.${passportFingerprint(old, shop, NUMBER)}`].join(":");
    const again = lockPassportNumberAgain(both, shop, stale);
    if (!again.ok || !again.changed) throw new Error("not locked again");
    expect(fingerprintIn(again.stored)).toBe(`k2.${passportFingerprint(both, shop, NUMBER)}`);
  });

  it("one that can't be read is left as it is, and said: it is never cleared by itself", () => {
    expect(lockPassportNumberAgain(onlyNew, shop, locked())).toEqual({ ok: false, reason: "unreadable" });
    expect(lockPassportNumberAgain(both, otherShop, locked())).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("for the agreement: the encrypted part, without the fingerprint", () => {
  it("holds no fingerprint and still reads, in the same shop only", () => {
    const stored = locked();
    const part = agreementPart(stored)!;
    expect(part).not.toContain(fingerprintIn(stored)!);
    expect(part).not.toMatch(/[0-9a-f]{64}/);
    expect(readAgreementPart(old, shop, part)).toEqual({ ok: true, number: NUMBER });
    expect(readAgreementPart(old, otherShop, part)).toEqual({ ok: false, reason: "unreadable" });
    expect(agreementPart("nonsense")).toBeNull();
    expect(readAgreementPart(old, shop, stored)).toEqual({ ok: false, reason: "unreadable" });
  });
});

// The review of 24 Dec 2026, point 6.
describe("the fingerprint names its key", () => {
  it("the stored text's last part is the key's id, a dot, and the fingerprint", () => {
    const stored = locked();
    const print = stored.split(":")[2];
    expect(print).toBe(`k1.${passportFingerprint(old, shop, NUMBER)}`);
    expect(fingerprintIn(stored)).toBe(print);
    expect(STORED_PASSPORT_NUMBER.test(stored)).toBe(true);
    // A text with a fingerprint that names no key is not a stored value.
    const unnamed = `${stored.split(":").slice(0, 2).join(":")}:${print.slice("k1.".length)}`;
    expect(STORED_PASSPORT_NUMBER.test(unnamed)).toBe(false);
    expect(readPassportNumber(old, shop, unnamed)).toEqual({ ok: false, reason: "unreadable" });
    expect(fingerprintIn(unnamed)).toBeNull();
  });

  it("the same number under two keys: each fingerprint says which key made it, so 'another key' is never read as 'another number'", () => {
    const [a, b] = [fingerprintIn(locked(NUMBER, old))!, fingerprintIn(locked(NUMBER, both))!];
    expect(a.startsWith("k1.")).toBe(true);
    expect(b.startsWith("k2.")).toBe(true);
    expect(a.slice(3)).not.toBe(b.slice(3));
    // Under one key, the same number has one fingerprint, key and all.
    expect(fingerprintIn(locked(NUMBER, both))).toBe(b);
  });

  it("the key change gives the fingerprint the new key's name", () => {
    const again = lockPassportNumberAgain(both, shop, locked(NUMBER, old));
    if (!again.ok || !again.changed) throw new Error("not changed");
    expect(fingerprintIn(again.stored)).toBe(`k2.${passportFingerprint(both, shop, NUMBER)}`);
    expect(lockPassportNumberAgain(both, shop, again.stored)).toEqual({ ok: true, changed: false });
  });
});

describe("what a passport number is made of: Latin letters, digits, space, hyphen and slash", () => {
  it.each(["AB123456", "ab 123-456 c", "P/1234567", "A1", "X 12-34/56"])("%s is taken", (typed) => {
    const made = lockPassportNumber(old, shop, typed);
    expect(made.ok).toBe(true);
    if (made.ok) expect(readPassportNumber(old, shop, made.stored)).toEqual({ ok: true, number: typed });
  });

  it.each([
    ["full-width letters and digits", "\uff21\uff22\uff11\uff12\uff13"],
    ["Cyrillic letters that look Latin", "\u0410\u0412123456"],
    ["an accented letter", "\u00c9123456"],
    ["a Thai digit", "AB\u0e51\u0e52\u0e53"],
    ["an underscore", "AB_123"],
    ["a dot", "AB.123"],
    ["a hash", "AB#123"],
    ["a tab", "AB\t123"],
    ["a no-break space", "AB\u00a0123"],
    ["an en dash", "AB\u2013123"],
    ["a backslash", "AB\\123"],
    ["a less-than sign, as in the machine-readable line", "AB123<<<"],
  ])("%s is refused in our own word, and the answer repeats nothing of it", (_name, typed) => {
    const made = lockPassportNumber(old, shop, typed);
    expect(made).toEqual({ ok: false, reason: "bad_input" });
    expect(JSON.stringify(made)).not.toContain(typed);
  });
});
