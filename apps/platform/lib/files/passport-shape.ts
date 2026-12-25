/**
 * What a passport number may be made of, for the form in the browser and for
 * our server (passport-number.ts says why). No secrets and no crypto here.
 */
export const PASSPORT_NUMBER_MAX = 30;
/** A short list, not a list of what is forbidden. */
export const PASSPORT_NUMBER_LETTERS = /^[A-Za-z0-9 \/-]+$/;

/** Capitals, spaces and hyphens evened out: to compare, never what is stored. */
export const evenedNumber = (number: string) => number.toUpperCase().replace(/[ -]/g, "");
