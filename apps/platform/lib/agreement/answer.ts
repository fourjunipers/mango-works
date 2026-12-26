/**
 * What Sign's route answered (app/api/agreement/sign), as the customer's page
 * understands it. "Not signed" may be said only when it is certain: whatever
 * is not our route's own JSON (an error page, a sign-in page, a broken
 * connection, no answer in time) is "not known".
 */
import type { DetailField } from "./details";
import { offerOf, type Offer } from "./offer";

/** A place on the page that something is missing or wrong at. */
export type Place = "read" | DetailField | `tick${number}` | "cover" | "signature";
export type Need = { at: Place; why: string; letters?: string[] };

export type SignAnswer =
  | { kind: "signed"; id: string; toCheck: boolean }
  /** Whether it was signed is not known. */
  | { kind: "unknown" }
  /** This try signed nothing, but says nothing of a try before it. */
  | { kind: "signed_out" | "not_allowed" | "wrong_address" | "bad" | "try_again" }
  /** The database looked: this page has signed nothing. */
  | { kind: "order_changed" }
  /** Nor can it: the order's hold ran out while the customer read. */
  | { kind: "hold_expired" }
  | { kind: "terms_changed"; offer: Offer }
  | ({ kind: "invalid" } & Need)
  /** This page has signed already, with other words: look at the order. */
  | { kind: "key_used" }
  /** By link only: the link is good no more. Says nothing of a try before it. */
  | { kind: "over" };

const unknown = { kind: "unknown" } as const;

const before: Record<string, SignAnswer> = {
  "401 signed_out": { kind: "signed_out" },
  "403 not_allowed": { kind: "not_allowed" },
  "403 wrong_address": { kind: "wrong_address" },
  "400 bad_input": { kind: "bad" },
  "413 too_big": { kind: "bad" },
};

/** Another order than the one shown, or none that can be signed: the staff open it again. */
const orderChanged = ["order_changed", "order_canceled", "no_customer", "customer_deleted", "no_terms", "not_found"];

const places: Record<string, Place> = {
  name: "name",
  nationality: "nationality",
  phone: "phone",
  email: "email",
  address: "address",
  ticks: "tick0",
  cover: "cover",
  strokes: "signature",
};

type Body = {
  ok?: unknown;
  reason?: unknown;
  id?: unknown;
  differs?: unknown;
  offer?: unknown;
  field?: unknown;
  why?: unknown;
  letters?: unknown;
};

export async function understood(response: Response): Promise<SignAnswer> {
  let body: Body | null;
  try {
    body = (await response.json()) as Body | null;
  } catch {
    return unknown;
  }
  if (typeof body !== "object" || body === null) return unknown;
  if (response.status !== 200)
    return (body.ok === false && before[`${response.status} ${String(body.reason)}`]) || unknown;
  if (body.ok === true)
    return typeof body.id === "string" && Array.isArray(body.differs)
      ? { kind: "signed", id: body.id, toCheck: body.differs.length > 0 }
      : unknown;
  if (body.ok !== false || typeof body.reason !== "string") return unknown;
  if (orderChanged.includes(body.reason)) return { kind: "order_changed" };
  switch (body.reason) {
    case "hold_expired":
    case "key_used":
    case "try_again":
    case "over":
      return { kind: body.reason };
    case "terms_changed": {
      const offer = offerOf(body.offer);
      return offer ? { kind: "terms_changed", offer } : unknown;
    }
    case "invalid": {
      const at = places[String(body.field)];
      if (!at) return { kind: "bad" };
      return {
        kind: "invalid",
        at,
        why: typeof body.why === "string" ? body.why : "missing",
        ...(Array.isArray(body.letters) ? { letters: body.letters.map(String) } : {}),
      };
    }
    default:
      return unknown;
  }
}

/** Longer than the database's own limits, so an answer is rarely cut off. */
const WITHIN = 30_000;

/** `to`: another address than the shop's own device sends to (the customer's link has its own). */
export async function sendSign(
  body: string,
  send: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  to = "/api/agreement/sign",
): Promise<SignAnswer> {
  try {
    return await understood(
      await send(to, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(WITHIN),
      }),
    );
  } catch {
    return unknown;
  }
}
