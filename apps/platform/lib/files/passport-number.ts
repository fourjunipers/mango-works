import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { seal, sealedWithNewestKey, unseal, type FilesKey } from "./crypto";

/**
 * The passport number (the building plan, revision 2, section 5): locking
 * it, its fingerprint, and locking it again with a new key. A small library
 * with no database and no screen; the column, `save_customer()`, the merge,
 * the delete and `rekey_passport_numbers()` come with migration
 * 20270101003120.
 *
 * STORED, in one text of three parts joined by ":":
 *   <random id, 32 hex> : <the number, sealed (crypto.ts)> : <key id> . <fingerprint, 64 hex>
 *
 * - "Bound to the shop and a random id stored with it, never the customer."
 *   So a merge can move the text to the kept customer as it is, and a text
 *   copied to another shop, or put together from two values, does not open.
 * - The fingerprint says "the same number" without opening it: HMAC-SHA256
 *   with a key of its own, derived from the newest of FILES_KEYS, over the
 *   shop's id and the number with capitals, spaces and hyphens evened out.
 *   After a key change every fingerprint differs, so a form is compared by
 *   the number itself (sameAsStored), never by fingerprints.
 * - The fingerprint NAMES ITS KEY (the id of the key it was derived from,
 *   before a dot). Two fingerprints say "the same number" or "another
 *   number" only when they name the same key; while a key change runs, a
 *   merge of two customers reads two different names as "can't be compared"
 *   and never as "another number" (the review of 24 Dec 2026).
 * - A number is made of Latin letters, digits, spaces, hyphens and slashes,
 *   and nothing else. A passport's number is written in those in every
 *   country (the machine-readable line allows A to Z and 0 to 9 only); the
 *   space, the hyphen and the slash are for how some are printed. Letters of
 *   other scripts were allowed before the review and are not now: nothing
 *   needs them, and two that look alike (a Latin A, a Cyrillic A) would be
 *   two numbers with two fingerprints.
 * - The agreement keeps the first two parts, without the fingerprint.
 *
 * Nothing here throws on a bad value, and no number, key or stored text is
 * ever put into an error: the answers are our own words only.
 */
export const PASSPORT_NUMBER_MAX = 30;

/** The look of a stored value; the database can check it and never reads it. */
export const STORED_PASSPORT_NUMBER =
  /^[0-9a-f]{32}:v1[.][A-Za-z0-9_-]{1,32}[.][A-Za-z0-9_-]+:[A-Za-z0-9_-]{1,32}[.][0-9a-f]{64}$/;

/** What a number may be made of: a short list, not a list of what is forbidden. */
const ALLOWED = /^[A-Za-z0-9 \/-]+$/;
const AGREEMENT_PART = /^[0-9a-f]{32}:v1[.][A-Za-z0-9_-]{1,32}[.][A-Za-z0-9_-]+$/;

const binding = (tenantId: string, id: string) => `passport-number:${tenantId}:${id}`;

/** Capitals, spaces and hyphens evened out: for the fingerprint only, never for what is stored. */
const evened = (number: string) => number.toUpperCase().replace(/[ -]/g, "");

/** The fingerprint's own key: never the key that locks. */
const fingerprintKey = (keys: readonly FilesKey[]) =>
  createHmac("sha256", keys[0].key).update("mango-works passport fingerprint v1").digest();

/** The fingerprint alone, 64 hex, made with the newest key. In a stored text it stands behind that key's id. */
export function passportFingerprint(keys: readonly FilesKey[], tenantId: string, number: string): string {
  return createHmac("sha256", fingerprintKey(keys)).update(`${tenantId}\n${evened(number)}`, "utf8").digest("hex");
}

export type Locked = { ok: true; stored: string } | { ok: false; reason: "empty" | "too_long" | "bad_input" };

/** What was typed, locked with the newest key for this shop. */
export function lockPassportNumber(keys: readonly FilesKey[], tenantId: string, typed: string): Locked {
  const number = typed.trim();
  if (number === "") return { ok: false, reason: "empty" };
  if ([...number].length > PASSPORT_NUMBER_MAX) return { ok: false, reason: "too_long" };
  if (!ALLOWED.test(number)) return { ok: false, reason: "bad_input" };
  return { ok: true, stored: put(keys, tenantId, randomBytes(16).toString("hex"), number) };
}

const put = (keys: readonly FilesKey[], tenantId: string, id: string, number: string) =>
  [id, seal(keys, number, binding(tenantId, id)), namedFingerprint(keys, tenantId, number)].join(":");

/** The fingerprint as it is stored: the id of the key that made it, a dot, the fingerprint. */
const namedFingerprint = (keys: readonly FilesKey[], tenantId: string, number: string) =>
  `${keys[0].id}.${passportFingerprint(keys, tenantId, number)}`;

export type Read = { ok: true; number: string } | { ok: false; reason: "unreadable" };
const UNREADABLE: Read = { ok: false, reason: "unreadable" };

/** "Can't be read, type it again": never cleared by itself. */
export function readPassportNumber(keys: readonly FilesKey[], tenantId: string, stored: string): Read {
  if (!STORED_PASSPORT_NUMBER.test(stored)) return UNREADABLE;
  const [id, sealed] = stored.split(":");
  const number = unseal(keys, sealed, binding(tenantId, id));
  return number === null ? UNREADABLE : { ok: true, number };
}

/** The fingerprint of a stored value with its key's id before it, or null when it has not the look of one. */
export const fingerprintIn = (stored: string): string | null =>
  STORED_PASSPORT_NUMBER.test(stored) ? stored.split(":")[2] : null;

/**
 * Saving the form: is what was typed the number that is stored? "Only a
 * different one is passed on." Compared by the number itself, as typed
 * (another spelling is another number: it is what gets printed). A stored
 * text that can't be read is never "the same", so a number typed again
 * replaces it. Nothing stored and nothing typed is the same.
 */
export function sameAsStored(keys: readonly FilesKey[], tenantId: string, stored: string | null, typed: string): boolean {
  const number = typed.trim();
  if (stored === null) return number === "";
  const read = readPassportNumber(keys, tenantId, stored);
  if (!read.ok) return false;
  const [a, b] = [Buffer.from(read.number, "utf8"), Buffer.from(number, "utf8")];
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The key change: a value an older key locked, or whose fingerprint an older
 * key made, is locked again with the newest, under the same random id.
 * `changed: false`: nothing to do (a second run). `unreadable`: left as it
 * is, for the person to type again.
 */
export function lockPassportNumberAgain(
  keys: readonly FilesKey[],
  tenantId: string,
  stored: string,
): { ok: true; changed: true; stored: string } | { ok: true; changed: false } | { ok: false; reason: "unreadable" } {
  const read = readPassportNumber(keys, tenantId, stored);
  if (!read.ok) return { ok: false, reason: "unreadable" };
  const [id, sealed, print] = stored.split(":");
  const fresh = namedFingerprint(keys, tenantId, read.number);
  if (sealedWithNewestKey(keys, sealed)) {
    if (print === fresh) return { ok: true, changed: false };
    return { ok: true, changed: true, stored: [id, sealed, fresh].join(":") };
  }
  return { ok: true, changed: true, stored: put(keys, tenantId, id, read.number) };
}

/** For the agreement: the encrypted part, without the fingerprint; null for no stored value. */
export const agreementPart = (stored: string): string | null =>
  STORED_PASSPORT_NUMBER.test(stored) ? stored.split(":").slice(0, 2).join(":") : null;

/** The PDF route reads it while drawing. Unreadable: a line to fill in by hand. */
export function readAgreementPart(keys: readonly FilesKey[], tenantId: string, part: string): Read {
  if (!AGREEMENT_PART.test(part)) return UNREADABLE;
  const [id, sealed] = part.split(":");
  const number = unseal(keys, sealed, binding(tenantId, id));
  return number === null ? UNREADABLE : { ok: true, number };
}
