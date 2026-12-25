/**
 * Words the help articles set in bold though no screen shows them: headings
 * inside a list, warnings, examples and column names of a file. By article
 * ("en/…" or "th/…"). help-check.test.ts reads it: anything else in bold has
 * to be a word of the app.
 */
export const NOT_ON_A_SCREEN: Record<string, readonly string[]> = {};
