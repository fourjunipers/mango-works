/**
 * What stands on a signed agreement in our words never changes afterwards:
 * the files of drawing 2, held letter for letter. Red because of something
 * meant? Once a real agreement was signed, write drawing 3. Before that,
 * put the new hash here and say so in the pull request.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { unprintable } from "@/lib/papers/fonts";
import { SIGN } from "@/lib/papers/signs";
import { countries } from "./countries-v2";
import { words } from "./v2";

const hash = (file: string) =>
  createHash("sha256")
    .update(
      readFileSync(
        fileURLToPath(new URL(file, import.meta.url)),
        "utf8",
      ).replaceAll("\r\n", "\n"),
    )
    .digest("hex");

describe("drawing 2's own words", () => {
  it.each([
    [
      "./v2.ts",
      "3e5d89d61c79f829185d82227b9233ed6fa4b80e24ed1b4e8e6e2a27399a466e",
    ],
    [
      "./countries-v2.ts",
      "f196c8945509252abf755a3775dce0488c59b4313a38d5a765add688217a2517",
    ],
  ])("%s is what it was", (file, was) => expect(hash(file)).toBe(was));

  const said = Object.values(words).flatMap((w) =>
    Object.values(w).map((v) =>
      typeof v === "string" ? v : (v as (x: never) => string)("1" as never),
    ),
  );
  it("every word has a shape in both weights, the sign of our own too", () => {
    const all = [...said, SIGN, ...Object.values(countries).flat()].join("");
    expect(unprintable(all)).toEqual([]);
  });
  it("Thai says everything English says, and in Thai", () => {
    expect(Object.keys(words.th).sort()).toEqual(Object.keys(words.en).sort());
    for (const [key, text] of Object.entries(words.th))
      expect(
        typeof text === "string"
          ? text
          : (text as (x: never) => string)("1" as never),
        key,
      ).toMatch(/[ก-๙]|VAT/);
  });
  it("countries only: no union, no made-up code", () => {
    for (const code of ["EU", "EZ", "UN", "QO", "XA", "XB", "ZZ"])
      expect(countries).not.toHaveProperty(code);
    expect(countries.TH).toEqual(["Thailand", "ไทย"]);
  });
});
