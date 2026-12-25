/** Letters the font hasn't: one sign of ours each, and nothing else moves. */
import { describe, expect, it } from "vitest";
import { unprintable } from "./fonts";
import { SIGN, withSigns } from "./signs";

describe("letters without a shape in our fonts", () => {
  it.each([
    ["Honda ホ 125", `Honda ${SIGN} 125`],
    ["Жук", SIGN.repeat(3)],
    ["Beach ☎ 12", `Beach ${SIGN} 12`],
    // One picture is one sign, however many letters it is typed with.
    ["Scooter 🛵", `Scooter ${SIGN}`],
    ["👨‍👩‍👧 family", `${SIGN} family`],
    ["👍🏽!", `${SIGN}!`],
    ["❤️ Click", `${SIGN} Click`],
    // More marks than a letter carries.
    ["a" + "\u0301".repeat(9) + "b", "á" + "\u0301".repeat(4) + SIGN + "b"],
  ])("%s", (typed, shown) => {
    const got = withSigns(typed);
    expect(got).toEqual({ text: shown, replaced: true });
    expect(unprintable(got.text)).toEqual([]);
  });
  it.each([
    "Anna Berg",
    "ผู้เช่า ๑๒ น้ำ",
    "฿1,500 · é ü ß",
    "two\nlines",
    "a\u200Bb",
  ])("%j stays as it is", (text) =>
    expect(withSigns(text)).toEqual({ text, replaced: false }),
  );
  it("invisible signs go without a sign of ours, and U+2011 is a hyphen", () => {
    expect(withSigns("a\u202Eb\uFE0Fc\u0007d 12\u20113")).toEqual({
      text: "abcd 12-3",
      replaced: false,
    });
  });
});
