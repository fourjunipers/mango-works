/**
 * Our own words on the signed page, drawing version 2. They are part of what
 * a customer signed, so v2.ts is NEVER EDITED once a shop uses it: other
 * words are a new drawing version with a file of its own.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { languages } from "../form";
import { unprintable } from "../letters";
import { fill, words } from "./v2";

describe("the words of drawing version 2", () => {
  it("are unchanged", () => {
    const text = readFileSync(new URL("./v2.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    expect(createHash("sha256").update(text, "utf8").digest("hex")).toBe("8cc587425c381566d67254ab220e20e80cbd8268c877d2f1a43ad24dcfb7a3d7");
  });
  it("the same in both languages, none empty, all printable, the same places to fill", () => {
    const places = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
    expect(Object.keys(words)).toEqual([...languages]);
    expect(Object.keys(words.th)).toEqual(Object.keys(words.en));
    for (const key of Object.keys(words.en) as (keyof typeof words.en)[]) {
      for (const language of languages) {
        expect(words[language][key].trim(), key).not.toBe("");
        expect(unprintable(words[language][key]), key).toEqual([]);
      }
      expect(places(words.th[key]), key).toEqual(places(words.en[key]));
    }
  });
  it("fills a place, with whatever stands in it", () => {
    expect(fill(words.en.coverVehicles, { count: 2 })).toBe(
      "Your answer counts for all 2 vehicles on this booking. Want it for one only? Ask the staff before you sign.",
    );
    expect(fill("{count} × {name}", { count: 1, name: "$& {count}" })).toBe("1 × $& {count}");
  });
});
