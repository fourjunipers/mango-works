/**
 * What the booking page sends, read twice by the same rules: on the phone
 * before it is sent, and on the server, which trusts none of it. The
 * database checks it once more (booking_page_order(), 20270101003900).
 */

/** The four boxes as typed. */
export type Typed = { name: string; phone: string; email: string; hotel: string };
export type Details = { name: string; phone: string; email: string; hotel: string | null };
/** A box that is wrong, by the word of Book.errors that says why. */
export type DetailErrors = Partial<Record<keyof Typed, keyof Typed>>;

/** As the database makes it: "+49 (0)171 12" → "+4917112", "0049…" → "+49…". */
const plainPhone = (text: string) =>
  text
    .trim()
    .replace(/^((?:\+|00)\s*[1-9]\d{0,2})\s*\(0\)/, "$1")
    .replace(/[\s().-]/g, "")
    .replace(/^00(?=[1-9])/, "+");

export function readDetails(typed: Typed): { ok: true; details: Details } | { ok: false; errors: DetailErrors } {
  const details = {
    name: typed.name.trim(),
    phone: typed.phone.trim(),
    email: typed.email.trim(),
    hotel: typed.hotel.trim() || null,
  };
  const errors: DetailErrors = {};
  if (details.name === "" || details.name.length > 200) errors.name = "name";
  if (!/^\+[1-9]\d{6,14}$/.test(plainPhone(details.phone))) errors.phone = "phone";
  if (details.email.length > 320 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(details.email)) errors.email = "email";
  if (details.hotel && details.hotel.length > 500) errors.hotel = "hotel";
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, details };
}

export type BookRequest = {
  shop: string;
  key: string;
  times: { from: string; to: string };
  bike: string;
  bikes: number;
  extras: string[];
  /** The total the customer saw, in minor units. Compared, never used. */
  seen: string;
  /** What the customer saw as paid now, the same way. Left out: nothing. */
  seenNow?: string;
  details: Typed;
  /** The key of this browser's last try that wasn't paid, when there is one. */
  before?: string | null;
};

export const isShop = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9-]{1,80}$/.test(value);
export const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const isWall = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value);

/** The request in the page's own shape and nothing more, or null. */
export function readRequest(sent: unknown): BookRequest | null {
  if (typeof sent !== "object" || sent === null) return null;
  const { shop, key, times, bike, bikes, extras, seen, seenNow, details, before } = sent as Partial<BookRequest>;
  if (!isShop(shop) || !isId(key) || !isId(bike)) return null;
  if (!times || !isWall(times.from) || !isWall(times.to)) return null;
  if (typeof bikes !== "number" || !Array.isArray(extras) || extras.length > 5 || !extras.every(isId)) return null;
  if (before !== undefined && before !== null && !isId(before)) return null;
  if (typeof seen !== "string" || !/^\d{1,15}$/.test(seen)) return null;
  if (seenNow !== undefined && (typeof seenNow !== "string" || !/^\d{1,15}$/.test(seenNow))) return null;
  if (!details || !(["name", "phone", "email", "hotel"] as const).every((box) => typeof details[box] === "string"))
    return null;
  const { name, phone, email, hotel } = details;
  return { shop, key, times: { from: times.from, to: times.to }, bike, bikes, extras, seen, details: { name, phone, email, hotel }, ...(seenNow ? { seenNow } : {}), ...(before ? { before } : {}) };
}
