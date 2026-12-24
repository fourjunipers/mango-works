import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fontData, unprintable } from "./fonts";

const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

describe("the fonts", () => {
  // Another font file would change every paper already issued.
  it("are the two files taken from cadsondemak/Sarabun, unchanged", () => {
    expect(sha(fontData("regular"))).toBe(
      "c04a8e4add372ded2fedc9ba66c218a4084cd7d0d25776bc88b4650efe67467b",
    );
    expect(sha(fontData("bold"))).toBe(
      "4c1b05438068d2f39ef11b9aa0c385e05f78eb5278b2e742fb07f263f5200184",
    );
  });
  it("have their licence beside them", () => {
    expect(readFileSync("assets/fonts/sarabun/OFL.txt", "utf8")).toContain(
      "SIL OPEN FONT LICENSE",
    );
  });
  it("both hold every Thai letter and accented Latin ones, and say what they lack", () => {
    let thai = "";
    for (let c = 0x0e01; c <= 0x0e5b; c++)
      if (c < 0x0e3b || c > 0x0e3e) thai += String.fromCharCode(c);
    for (const weight of ["regular", "bold"] as const) {
      expect(unprintable(thai + "ÀÿŁőŞžơỹ€฿¥£–·−×", weight)).toEqual([]);
      expect(unprintable("Anna Ж Ж 山", weight)).toEqual(["Ж", "山"]);
    }
  });
  it("letters nobody sees are no reason to refuse a name", () => {
    expect(unprintable("Anna\u00A0Sample\u200B\u200D\uFEFF\r\nx")).toEqual([]);
  });
});
