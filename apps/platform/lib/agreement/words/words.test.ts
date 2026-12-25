/**
 * What stands on a signed agreement in our words never changes afterwards:
 * the PDF's own files of drawing 2 (the page's are held in v2.test.ts), held letter for letter. Red because of something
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
import { pdfWords } from "./pdf-v2";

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
      "./pdf-v2.ts",
      "415b8b6c4d40aabca028aa3ad3128b4bad485059501a7ee955c63511e37f8c86",
    ],
    [
      "./countries-v2.ts",
      "f196c8945509252abf755a3775dce0488c59b4313a38d5a765add688217a2517",
    ],
  ])("%s is what it was", (file, was) => expect(hash(file)).toBe(was));

  const said = Object.values(pdfWords).flatMap((w) =>
    Object.values(w).map((v) =>
      typeof v === "string" ? v : (v as (x: never) => string)("1" as never),
    ),
  );
  it("every word has a shape in both weights, the sign of our own too", () => {
    const all = [...said, SIGN, ...Object.values(countries).flat()].join("");
    expect(unprintable(all)).toEqual([]);
  });
  it("Thai says everything English says, and in Thai", () => {
    expect(Object.keys(pdfWords.th).sort()).toEqual(
      Object.keys(pdfWords.en).sort(),
    );
    for (const [key, text] of Object.entries(pdfWords.th))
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
