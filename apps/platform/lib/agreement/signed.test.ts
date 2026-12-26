/** Whether the one who signed by link has another name than the order's. */
import { describe, expect, it } from "vitest";
import { otherName, type SignedAgreement } from "./signed";

const by = (signed_by: string | null, more: Partial<SignedAgreement> = {}) =>
  ({ way: "link", erased: false, signed_by, ...more }) as SignedAgreement;

describe("the name that signed against the name on the order", () => {
  it.each([
    ["Müller", "Muller"], ["José Núñez", "jose nunez"], ["Zoe\u0308 Lind", "Zoë Lind"], ["Dvořák Jan", "Jan Dvorak"],
    ["Anna Example", "Example Anna"], ["Anna Maria Berg", "Berg Anna Maria"], ["Vincent van der Berg", "van der Berg Vincent"],
    [" anna  BERG", "Anna Berg"], ["สมชาย ใจดี", "ใจดี สมชาย"],
  ])("%s and %s: the same", (one, two) => {
    expect(otherName(by(one), two)).toBeNull();
    expect(otherName(by(two), one)).toBeNull();
  });
  it.each([
    ["Ben Example", "Anna Example"], ["Anna", "Anna Berg"], ["Anna Berg", "Anna Berg Lind"], ["Maria Anna Berg", "Anna Maria Berg"],
    ["Mueller", "Müller"], ["Anna-Maria Berg", "Anna Maria Berg"], ["Somchai Jaidee", "สมชาย ใจดี"],
    // Thai vowels and tones are letters of their own, not marks to forgive.
    ["ปา", "ป่า"], ["กน", "กิน"],
    // A Cyrillic А looks like a Latin A.
    ["Аnna Berg", "Anna Berg"],
  ])("%s and %s: another name", (one, two) => {
    expect(otherName(by(one), two)).toBe(two);
    expect(otherName(by(two), one)).toBe(one);
  });
  it("no name on the order is said too, as an empty one", () => {
    for (const none of [null, "", "  "]) expect(otherName(by("Ben Example"), none)).toBe("");
  });
  it("on the shop's device, erased, or withdrawn: nothing to compare", () => {
    for (const none of [by("Ben", { way: "device" }), by("Ben", { erased: true }), by(null)])
      for (const name of [null, "Anna"]) expect(otherName(none, name)).toBeNull();
  });
});
