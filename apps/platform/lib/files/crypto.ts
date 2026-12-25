import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * The encryption helper of file storage (the building plan, revision 2,
 * section 4). AES-256-GCM with a fresh nonce for every value. What a value
 * belongs to (its "binding": the kind of value and the shop) is bound in as
 * authenticated data, so a text copied to another shop's row, or read as
 * another kind of value, does not open.
 *
 * A sealed value is one text of three parts: "v1", the key's id, and the
 * nonce, the ciphertext and the tag in base64url. The database checks that
 * look and never reads it.
 *
 * FILES_KEYS holds the keys, newest first, each with an id: `k2:<base64 of
 * 32 bytes>,k1:<…>`. New values are always sealed with the newest; an older
 * key opens what it sealed until nothing uses it any more. If FILES_KEYS is
 * lost, every shop must reconnect and every passport number is gone for good.
 *
 * Nothing here throws on a bad value, and nothing here puts a key, a value
 * or a sealed text into an error.
 */
export type FilesKey = { id: string; key: Buffer };

const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;
const NONCE = 12;
const TAG = 16;

/** The keys of FILES_KEYS, newest first, or null when it is no key set. */
export function parseKeys(value: string | undefined): FilesKey[] | null {
  const text = value?.trim();
  if (!text) return null;
  const keys: FilesKey[] = [];
  for (const entry of text.split(",")) {
    const at = entry.indexOf(":");
    if (at === -1) return null;
    const id = entry.slice(0, at).trim();
    const encoded = entry.slice(at + 1).trim();
    if (!KEY_ID.test(id) || keys.some((k) => k.id === id)) return null;
    const key = Buffer.from(encoded, "base64");
    // Node's decoder is lenient: the bytes must encode to the same text again.
    if (key.length !== 32 || key.toString("base64") !== encoded) return null;
    keys.push({ id, key });
  }
  return keys.length > 0 ? keys : null;
}

/** `plain` sealed with the newest key, bound to `binding`. */
export function seal(keys: readonly FilesKey[], plain: string, binding: string): string {
  const { id, key } = keys[0];
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(binding, "utf8"));
  const body = Buffer.concat([
    nonce,
    cipher.update(plain, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `v1.${id}.${body.toString("base64url")}`;
}

/** The id of the key a sealed text names, or null when it is no sealed text. */
function parts(sealed: string): { id: string; body: Buffer } | null {
  const [version, id, encoded, ...rest] = sealed.split(".");
  if (version !== "v1" || !id || !encoded || rest.length > 0) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  const body = Buffer.from(encoded, "base64url");
  if (body.length < NONCE + TAG) return null;
  return { id, body };
}

/**
 * The value, or null: no sealed text, a key we don't hold, a changed byte,
 * or another binding than it was sealed for.
 */
export function unseal(keys: readonly FilesKey[], sealed: string, binding: string): string | null {
  const read = parts(sealed);
  if (!read) return null;
  const key = keys.find((k) => k.id === read.id)?.key;
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, read.body.subarray(0, NONCE));
    decipher.setAAD(Buffer.from(binding, "utf8"));
    decipher.setAuthTag(read.body.subarray(read.body.length - TAG));
    return Buffer.concat([
      decipher.update(read.body.subarray(NONCE, read.body.length - TAG)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}

/** False for a text an older key sealed: it is due to be locked again. */
export function sealedWithNewestKey(keys: readonly FilesKey[], sealed: string): boolean {
  return parts(sealed)?.id === keys[0].id;
}

/** What a shop's Drive token is bound to. */
export const tokenBinding = (tenantId: string) => `drive-token:${tenantId}`;
