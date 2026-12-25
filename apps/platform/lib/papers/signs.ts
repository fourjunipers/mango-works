/**
 * Letters our fonts have no shape for. A tax paper with one is refused
 * (draw.ts); a signed agreement can't be: what is signed can't be corrected.
 * So each such letter becomes one sign of ours, and the paper says what it
 * means. The typed details never have one (the database refuses them); the
 * names of shops, products and places may.
 */
import { limits } from "./content";
import { unprintable } from "./fonts";
import { clean } from "./thai";

/** In both weights of Sarabun, and in no language's writing. */
export const SIGN = "◊";

/** One picture, typed with several letters: a family, a flag of a skin colour. */
const PICTURE =
  /\p{Extended_Pictographic}[\uFE0E\uFE0F\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\uFE0E\uFE0F\p{Emoji_Modifier}]*)*/gu;

/** The text as it can be printed, and whether a sign stands in it. */
export function withSigns(text: string): { text: string; replaced: boolean } {
  const shown = clean(
    text
      .replace(PICTURE, (picture) =>
        String.fromCodePoint(picture.codePointAt(0)!),
      )
      .replace(/\u2011/g, "-"),
  ).replace(/[^\P{Cc}\n]|(?!\u200B)\p{Default_Ignorable_Code_Point}/gu, "");
  const missing = new Set(unprintable(shown));
  const overfull = new RegExp(`\\p{M}{${limits.marks + 1}}`, "u");
  if (missing.size === 0 && !overfull.test(shown))
    return { text: shown, replaced: false };
  // Letter by letter with its marks. A lost mark leaves its sign behind it.
  const printed = shown.replace(
    /(\P{M}|^)(\p{M}*)/gu,
    (_, letter: string, marks: string) => {
      if (missing.has(letter)) return SIGN;
      const kept = [...marks]
        .filter((mark) => !missing.has(mark))
        .slice(0, limits.marks);
      return (
        letter + kept.join("") + (kept.length < [...marks].length ? SIGN : "")
      );
    },
  );
  return { text: printed, replaced: true };
}
