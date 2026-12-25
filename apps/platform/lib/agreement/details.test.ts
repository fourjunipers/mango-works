/**
 * The typed details: lengths and forms from the database's own numbers, and
 * the cleaning our server does before it calls sign_agreement().
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanDetail, detailFields, detailLimits, detailProblem } from "./details";

const sql = readFileSync(
  new URL("../../../../supabase/migrations/20270101003700_platform_signed_agreements.sql", import.meta.url),
  "utf8",
);
const char = (...codes: number[]) => String.fromCodePoint(...codes);

describe("the same numbers as the database", () => {
  it("the longest of each field", () => {
    const lengths = /when 'name' then (\d+) when 'nationality' then (\d+) when 'phone' then (\d+)\s+when 'email' then (\d+) else (\d+) end/.exec(sql)!;
    expect(detailFields.map((field) => detailLimits[field])).toEqual(lengths.slice(1).map(Number));
  });
  it("the longest passes, one letter more doesn't, spaces around it don't count", () => {
    const long = { name: "a".repeat(200), phone: "1".repeat(40), email: `${"a".repeat(308)}@example.com`, address: "a".repeat(500) };
    for (const field of ["name", "phone", "email", "address"] as const) {
      expect([...long[field]].length).toBe(detailLimits[field]);
      expect(detailProblem(field, ` ${long[field]} `), field).toBeNull();
      expect(detailProblem(field, field === "email" ? `a${long[field]}` : `${long[field]}1`), field).toEqual({ why: "too_long" });
    }
  });
  it("an international number is measured as it is stored", () => {
    expect(detailProblem("phone", `+66 ${"(81) ".repeat(1)}${"-".repeat(40)}2345678`)).toBeNull();
  });
});

describe("what is missing or has the wrong form", () => {
  it("name, nationality and phone are needed; email and address are not", () => {
    expect(detailFields.map((field) => detailProblem(field, " ")?.why ?? null)).toEqual(["missing", "missing", "missing", null, null]);
  });
  it("an email and a country", () => {
    expect(detailProblem("email", "anna")).toEqual({ why: "form" });
    expect(detailProblem("email", "anna@example.test")).toBeNull();
    expect(detailProblem("nationality", "SWE")).toEqual({ why: "form" });
    expect(detailProblem("nationality", "SE")).toBeNull();
  });
});

describe("cleaning", () => {
  it("every sign the database refuses is gone, NUL too", () => {
    // c_unseen of agreement_details(), and NUL, which Postgres can't take at all.
    const ranges = [
      [0, 8], [0xb, 0xc], [0xe, 0x1f], [0x7f, 0x9f], [0xad], [0x34f], [0x61c], [0x115f, 0x1160], [0x17b4, 0x17b5],
      [0x180b, 0x180f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0x3164], [0xfe00, 0xfe0f], [0xfeff],
      [0xffa0], [0xfff0, 0xfff8], [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a], [0xe0000, 0xe0fff],
    ];
    const unseen = new RegExp(`[${ranges.map(([from, to = from]) => `\\u{${from!.toString(16)}}-\\u{${to!.toString(16)}}`).join("")}]`, "u");
    for (const [from, to = from] of ranges)
      for (let code = from!; code <= to!; code++)
        for (const field of ["name", "address"] as const)
          expect(cleanDetail(field, `Anna${char(code)}Berg`), code.toString(16)).not.toMatch(unseen);
    expect(cleanDetail("name", `Anna${char(0)}`)).toBe("Anna");
    expect(cleanDetail("name", `${char(0x202e)}Anna${char(0x202c)}`)).toBe("Anna");
  });
  it("a tab or a line break is a space; an address keeps its lines", () => {
    expect(cleanDetail("name", "Anna\tMaria\r\nBerg")).toBe("Anna Maria Berg");
    expect(cleanDetail("address", "Beach Hotel\r\nRoom 12")).toBe("Beach Hotel\nRoom 12");
  });
  it("the hyphen that never breaks is an ordinary one, in every field", () => {
    for (const field of detailFields) expect(cleanDetail(field, `12${char(0x2011)}3`)).toBe("12-3");
  });
  it("leaves what the shop's record has as it is: two spaces stay two", () => {
    expect(cleanDetail("name", "Anna  Berg")).toBe("Anna  Berg");
  });
  it("cleaning again changes nothing", () => {
    const once = cleanDetail("address", ` a\t${char(0x200b)}b\r\n\u0E19\u0E49\u0E33 e${char(0x301)} `);
    expect(cleanDetail("address", once)).toBe(once);
  });
});

describe("letters", () => {
  it("names the letters that can't be printed, each once", () => {
    expect(detailProblem("name", "Жанна Ж本")).toEqual({ why: "letters", letters: ["Ж", "а", "н", "本"] });
    expect(detailProblem("address", "Hotel 😀\nRoom")).toEqual({ why: "letters", letters: ["😀"] });
    expect(detailProblem("name", "สมชาย น้ำใจ, Åsa Øst")).toBeNull();
  });
  it("more than four marks on one letter", () => {
    expect(detailProblem("name", `x${char(0x323).repeat(5)}`)?.why).toMatch(/marks|letters/);
    expect(detailProblem("name", `ก${"่".repeat(5)}`)).toEqual({ why: "marks" });
  });
});
