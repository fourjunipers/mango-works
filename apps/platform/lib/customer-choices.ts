import { isCountry } from "./tenant-settings";

/**
 * The nationality and language lists of the customer form, named in the
 * viewer's language. Made on the server and passed down: a browser's own
 * names can differ from the server's.
 */
type Choice = { value: string; label: string };

/** Languages renters are met in, by their BCP 47 code. A stored one not listed is added. */
const languageCodes = [
  "ar", "bn", "cs", "da", "de", "el", "en", "es", "fa", "fi", "fil", "fr",
  "he", "hi", "hu", "id", "it", "ja", "kk", "km", "ko", "lo", "ms", "my",
  "nl", "no", "pl", "pt", "ro", "ru", "sv", "th", "tr", "uk", "vi", "zh",
];

const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

function named(
  codes: readonly string[],
  stored: string,
  type: "region" | "language",
  locale: string,
): Choice[] {
  const names = new Intl.DisplayNames([locale], { type });
  const label = (code: string) => {
    try {
      return names.of(code) ?? code;
    } catch {
      return code;
    }
  };
  const all = stored && !codes.includes(stored) ? [...codes, stored] : codes;
  return all
    .map((value) => ({ value, label: label(value) }))
    .sort((a, b) => a.label.localeCompare(b.label, locale));
}

export function countryChoices(locale: string, stored: string): Choice[] {
  const codes = letters
    .flatMap((a) => letters.map((b) => a + b))
    .filter(isCountry);
  return named(codes, stored, "region", locale);
}

export const languageChoices = (locale: string, stored: string): Choice[] =>
  named(languageCodes, stored, "language", locale);

/** One code's name in the viewer's language; the code if it has none. */
export function nameOf(
  code: string | null,
  type: "region" | "language",
  locale: string,
): string | null {
  return code ? named([code], "", type, locale)[0].label : null;
}
