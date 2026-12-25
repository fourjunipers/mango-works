import Stripe from "stripe";
import type { FactsAnswer } from "../provider";
import type { Refusal, RefusalCode } from "../types";

/**
 * Stripe's version, pinned here only. The library's types are this
 * version's, so another one doesn't compile.
 * https://docs.stripe.com/api/versioning (read 25 December 2026)
 */
export const API_VERSION =
  "2026-12-16.endive" satisfies Stripe.LatestApiVersion;

/** Shorter than the client's own patience, so that a lost line is closed. */
const GIVE_UP_AFTER_MS = 7500;

export function connect(key: string, fetch?: typeof globalThis.fetch) {
  return new Stripe(key, {
    apiVersion: API_VERSION,
    // Whoever called sends again, with the same key; nothing does it unseen.
    maxNetworkRetries: 0,
    timeout: GIVE_UP_AFTER_MS,
    telemetry: false,
    ...(fetch && { httpClient: Stripe.createFetchHttpClient(fetch) }),
  });
}

export const refused = (code: RefusalCode): Refusal => ({ ok: false, code });

/**
 * What an error of Stripe's means for the call that got it. Only where
 * Stripe says that nothing happened is it more than `no_answer`.
 * https://docs.stripe.com/api/errors, /error-low-level, /rate-limits
 * (read 25 December 2026)
 */
export function refusalOf(error: unknown): RefusalCode {
  // Every trouble on the line is an error of the library's. Another one is
  // ours, from reading an answer that came.
  if (!(error instanceof Stripe.errors.StripeError)) return "not_understood";
  switch (error.statusCode) {
    case 400:
      return error.rawType === "idempotency_error"
        ? "key_reused"
        : "invalid_request";
    case 401:
    case 403:
      return "not_allowed";
    case 404:
      return "not_found";
    case 429:
      return "busy";
    default:
      // 409: the first call with this key is on its way. 500: undecided.
      return "no_answer";
  }
}

/** A read that failed changed nothing. */
export async function orRefusal<T>(
  ask: () => Promise<T>,
): Promise<T | Refusal> {
  try {
    return await ask();
  } catch (error) {
    return refused(refusalOf(error));
  }
}

/**
 * How it stands after we changed something. The change is made, so whatever
 * goes wrong with this read never says "nothing happened".
 */
export async function afterwards(
  read: () => Promise<FactsAnswer>,
): Promise<FactsAnswer> {
  const answer = await read();
  if (answer.ok || answer.code === "not_understood") return answer;
  return refused("no_answer");
}

/**
 * Sends what moves money, with its key. A second press while the first is on
 * its way hears "this key is in use"; it waits a little and then gets the
 * first one's answer. Nothing else is sent twice here.
 * https://docs.stripe.com/error-codes (`idempotency_key_in_use`)
 */
export async function sendOnce<T>(send: () => Promise<T>): Promise<T> {
  for (let wait = 50; ; wait *= 2) {
    try {
      return await send();
    } catch (error) {
      const inUse =
        error instanceof Stripe.errors.StripeError &&
        error.code === "idempotency_key_in_use";
      if (!inUse || wait > 1600) throw error;
    }
    await new Promise((done) => setTimeout(done, wait));
  }
}

/** Every page of a list. One that never ends isn't understood. */
export async function whole<T extends { id: string }>(
  list: Stripe.ApiListPromise<T>,
): Promise<T[]> {
  const most = 10_000;
  const all = await list.autoPagingToArray({ limit: most });
  if (all.length === most) throw new TypeError("A list without an end");
  return all;
}
