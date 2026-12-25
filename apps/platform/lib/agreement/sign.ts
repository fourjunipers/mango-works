/**
 * Sign's request: is it our page's, and what the database's answer becomes
 * (app/api/agreement/sign/route.ts). Pure.
 *
 * What the answers promise (lib/agreement/answer.ts): anything but
 * `not_known` means that this request wrote nothing, or says what it wrote.
 */
import { isOrderTryAgain } from "../try-again";
import { cleanDetail, detailFields, detailProblem, type DetailField } from "./details";
import { languages, type Language } from "./form";
import { offerOf } from "./offer";
import type { Strokes } from "./strokes";

/** A signature is at most about 100 KB (strokes.test.ts); the rest is little. */
export const MOST_BYTES = 128 * 1024;

export type SignRequest = {
  order_id: string;
  key: string;
  version: number;
  language: Language;
  order_hash: string;
  cover: "yes" | "no" | null;
  ticks: boolean[];
  details: Record<DetailField, string | null>;
  strokes: Strokes;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const matches = (value: unknown, form: RegExp): value is string => typeof value === "string" && form.test(value);

function hasExactly<K extends string>(value: unknown, keys: readonly K[]): value is Record<K, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

const pageKeys = ["key", "version", "language", "order_hash", "cover", "ticks", "details", "strokes"] as const;
/** What the page itself sends, wherever it was opened. */
export type SignedPage = Omit<SignRequest, "order_id">;

/** The page's own part, and what `where` adds to it, exactly; null for anything else. */
export function readSigned<K extends string>(
  text: string,
  where: readonly K[],
): { where: Record<K, unknown>; page: SignedPage } | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!hasExactly(body, [...where, ...pageKeys])) return null;
  const page = readPage(body);
  return page && { where: body, page };
}

/** What our page sends, its details cleaned; null for anything else. */
export function readSignRequest(text: string): { shop: string; request: SignRequest } | null {
  const read = readSigned(text, ["shop", "order_id"]);
  if (!read) return null;
  const { shop, order_id } = read.where;
  if (!matches(shop, /^[a-z0-9-]{1,80}$/) || !matches(order_id, UUID)) return null;
  return { shop, request: { order_id, ...read.page } };
}

function readPage(body: Record<(typeof pageKeys)[number], unknown>): SignedPage | null {
  const { key, version, language, order_hash, cover, ticks, details, strokes } = body;
  if (
    !matches(key, UUID) ||
    !Number.isInteger(version) ||
    !languages.includes(language as Language) ||
    !matches(order_hash, /^[0-9a-f]{64}$/) ||
    !(cover === null || cover === "yes" || cover === "no") ||
    !Array.isArray(ticks) ||
    !ticks.every((tick) => typeof tick === "boolean") ||
    !Array.isArray(strokes) ||
    !strokes.every((stroke) => Array.isArray(stroke) && stroke.every((n) => Number.isInteger(n))) ||
    !hasExactly(details, detailFields)
  )
    return null;
  const clean = {} as SignRequest["details"];
  for (const field of detailFields) {
    const typed = details[field];
    if (typed !== null && typeof typed !== "string") return null;
    clean[field] = typed === null ? null : cleanDetail(field, typed);
  }
  return {
    key,
    version: version as number,
    language: language as Language,
    order_hash,
    cover,
    ticks,
    details: clean,
    strokes: strokes as Strokes,
  };
}

export type Answer = { status: number; body: Record<string, unknown> };
export const refusal = (status: number, reason: string, more: object = {}): Answer => ({
  status,
  body: { ok: false, reason, ...more },
});
export const notKnown = refusal(503, "not_known");

/**
 * The letters the papers' font can't print, which the database can't know.
 * Everything else about a detail is the database's to say.
 */
export function letterRefusal(details: SignRequest["details"]): Answer | null {
  for (const field of detailFields) {
    const problem = detailProblem(field, details[field] ?? "");
    if (problem?.why === "letters" || problem?.why === "marks")
      return refusal(200, "invalid", { field, ...problem });
  }
  return null;
}

export type DbAnswer = { data: unknown; error: { code?: string } | null };

/** The database's answer as the route sends it. */
export function answerOf({ data, error }: DbAnswer): Answer {
  if (error) {
    if (isOrderTryAgain(error)) return refusal(200, "try_again");
    if (error.code === "22023" || error.code === "22P05") return refusal(400, "bad_input");
    if (error.code === "42501") return refusal(401, "signed_out");
    return notKnown;
  }
  const said = data as {
    ok?: unknown;
    id?: unknown;
    differs?: unknown;
    reason?: unknown;
    offer?: unknown;
    field?: unknown;
    why?: unknown;
  } | null;
  if (said?.ok === true && typeof said.id === "string")
    return { status: 200, body: { ok: true, id: said.id, differs: Array.isArray(said.differs) ? said.differs : [] } };
  if (said?.ok !== false || typeof said.reason !== "string") return notKnown;
  switch (said.reason) {
    case "not_allowed":
      return refusal(403, "not_allowed");
    case "terms_changed":
      // Without the shop's record of the customer: the page keeps what was typed.
      return refusal(200, said.reason, { offer: offerOf(said.offer) });
    case "order_changed":
      // No offer: the order's hold ran out, and there is nothing to show.
      return refusal(200, said.offer == null ? "hold_expired" : said.reason);
    case "invalid":
      return refusal(200, said.reason, { field: said.field, ...(said.why === undefined ? {} : { why: said.why }) });
    default:
      return refusal(200, said.reason);
  }
}
