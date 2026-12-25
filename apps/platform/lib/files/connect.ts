import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FilesConfig } from "./config";
import { seal, tokenBinding } from "./crypto";
import { authorizationUrl, exchangeCode, pkceChallenge, type Fetch } from "./google";
import { isOrderTryAgain } from "../try-again";

/**
 * Connecting a shop to its own Google Drive, the return from Google, and
 * disconnecting (the building plan, revision 2, section 4). The routes under
 * app/api/storage/google are thin: they read the request and call these.
 *
 * THE ONE-TIME STATE. The connect makes two random values. The state goes to
 * Google and comes back in the address; the binder stays in a cookie of the
 * browser that began (HttpOnly, 10 minutes). The database keeps only the
 * SHA-256 of each, with the shop and the person. The return is taken only
 * from the same browser (the binder), for the same state, by the same
 * person, once, within 10 minutes. The cookie also carries the state's hash
 * and the shop's id, so that a return that can't be ours is refused before
 * Google is asked anything.
 *
 * PKCE. The verifier is derived from the binder (HMAC), so it is nowhere but
 * in that cookie; Google gets its S256 challenge.
 *
 * The token Google gives is sealed for the shop at once (crypto.ts) and only
 * the sealed text leaves this module. Nothing Google or the database said
 * goes into an answer: every answer is one of our own words.
 */

/** A client on schema `platform` (a signed-in person) or `public` (our server). */
export type FilesDb = {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;
};

export const CONNECT_COOKIE = "mw_drive_connect";
/**
 * Which shop's Settings page the return shows its outcome on (part 3): the
 * shop's slug, nothing secret. The return believes it only for a shop the
 * signed-in person owns.
 */
export const CONNECT_SHOP_COOKIE = "mw_drive_shop";
/** Seconds: as long as the state lives in the database. */
export const CONNECT_MAX_AGE = 600;

const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const verifierOf = (binder: string) =>
  createHmac("sha256", Buffer.from(binder, "hex")).update("mango-works drive pkce v1").digest("base64url");

type Answer = Record<string, unknown>;
const answerOf = (data: unknown): Answer =>
  typeof data === "object" && data !== null ? (data as Answer) : {};

/** Our word for a call that failed: never the database's message. */
const failure = (error: { code?: string }) =>
  isOrderTryAgain(error) ? ("try_again" as const) : ("failed" as const);

export type Begun =
  | {
      ok: true;
      /** Google's sign-in, to send the owner to. */
      url: string;
      /** The value of the CONNECT_COOKIE cookie. Never shown, never logged. */
      cookie: string;
      maxAge: number;
    }
  | { ok: false; reason: "not_allowed" | "try_again" | "failed" };

/** The owner pressed Connect. `db`: the signed-in person, on schema platform. */
export async function beginConnection(config: FilesConfig, db: FilesDb, tenantId: string): Promise<Begun> {
  if (!UUID.test(tenantId)) return { ok: false, reason: "not_allowed" };
  const state = randomBytes(32).toString("hex");
  const binder = randomBytes(32).toString("hex");
  const stateHash = sha256(state);
  const { data, error } = await db.rpc("start_drive_connection", {
    p_secret: config.dbSecret,
    p_tenant_id: tenantId,
    p_state_hash: stateHash,
    p_binder_hash: sha256(binder),
  });
  if (error) return { ok: false, reason: failure(error) };
  const answer = answerOf(data);
  if (answer.ok !== true)
    return { ok: false, reason: answer.reason === "not_allowed" ? "not_allowed" : "failed" };
  const hint = typeof answer.account_email === "string" ? answer.account_email : undefined;
  return {
    ok: true,
    url: authorizationUrl(config, {
      state,
      challenge: pkceChallenge(verifierOf(binder)),
      ...(hint ? { loginHint: hint } : {}),
    }),
    cookie: `${binder}.${stateHash}.${tenantId}`,
    maxAge: CONNECT_MAX_AGE,
  };
}

export type Finished =
  | { ok: true; slug: string; tenantId: string }
  | { ok: false; reason: "other_account"; accountEmail: string }
  | {
      ok: false;
      reason:
        /** The owner said no on Google's screen. */
        | "cancelled"
        /** Not our return: no cookie, another browser, a used or changed state. */
        | "state_invalid"
        /** More than 10 minutes. */
        | "state_expired"
        | "not_allowed"
        /** Drive was unticked on Google's screen. */
        | "no_drive_access"
        /** Google refused the code, or gave no token for us. */
        | "google_refused"
        | "no_answer"
        | "try_again"
        | "failed";
    };

function readCookie(cookie: string | undefined) {
  const parts = (cookie ?? "").split(".");
  if (parts.length !== 3) return null;
  const [binder, stateHash, tenantId] = parts;
  if (!HEX64.test(binder) || !HEX64.test(stateHash) || !UUID.test(tenantId)) return null;
  return { binder, stateHash, tenantId };
}

/**
 * The browser came back from Google. `db`: the signed-in person, on schema
 * platform. The route deletes the cookie whatever this answers.
 */
export async function finishConnection(
  config: FilesConfig,
  fetcher: Fetch,
  db: FilesDb,
  back: { state?: string | null; code?: string | null; error?: string | null; cookie?: string | null },
): Promise<Finished> {
  const cookie = readCookie(back.cookie ?? undefined);
  const state = back.state ?? "";
  if (!cookie || !HEX64.test(state)) return { ok: false, reason: "state_invalid" };
  const same = timingSafeEqual(Buffer.from(sha256(state), "hex"), Buffer.from(cookie.stateHash, "hex"));
  if (!same) return { ok: false, reason: "state_invalid" };
  // Google's own word for "no" (or any other error): nothing to exchange.
  if (back.error) return { ok: false, reason: "cancelled" };
  const code = back.code ?? "";
  if (code === "" || code.length > 2048) return { ok: false, reason: "state_invalid" };

  const exchanged = await exchangeCode(config, fetcher, { code, verifier: verifierOf(cookie.binder) });
  if (!exchanged.ok) {
    if (exchanged.reason === "no_answer" || exchanged.reason === "no_drive_access")
      return { ok: false, reason: exchanged.reason };
    return { ok: false, reason: "google_refused" };
  }

  const { data, error } = await db.rpc("save_drive_connection", {
    p_secret: config.dbSecret,
    p_tenant_id: cookie.tenantId,
    p_state: state,
    p_binder: cookie.binder,
    p_account_id: exchanged.account.id,
    p_account_email: exchanged.account.email,
    p_token: seal(config.keys, exchanged.refreshToken, tokenBinding(cookie.tenantId)),
  });
  if (error) return { ok: false, reason: failure(error) };
  const answer = answerOf(data);
  if (answer.ok === true && typeof answer.slug === "string") return { ok: true, slug: answer.slug, tenantId: cookie.tenantId };
  if (answer.reason === "other_account" && typeof answer.account_email === "string")
    return { ok: false, reason: "other_account", accountEmail: answer.account_email };
  if (answer.reason === "state_invalid" || answer.reason === "state_expired" || answer.reason === "not_allowed")
    return { ok: false, reason: answer.reason };
  return { ok: false, reason: "failed" };
}

export type Disconnected =
  | { ok: true; changed: boolean }
  | { ok: false; reason: "not_allowed" | "try_again" | "failed" };

/**
 * The owner pressed Disconnect. The token is deleted in our database and
 * Google is not called: the files stay in the shop's Drive, and the same
 * account can be connected again. `db`: the signed-in person.
 */
export async function disconnectDrive(config: FilesConfig, db: FilesDb, tenantId: string): Promise<Disconnected> {
  if (!UUID.test(tenantId)) return { ok: false, reason: "not_allowed" };
  const { data, error } = await db.rpc("disconnect_drive", {
    p_secret: config.dbSecret,
    p_tenant_id: tenantId,
  });
  if (error) return { ok: false, reason: failure(error) };
  const answer = answerOf(data);
  if (answer.ok === true) return { ok: true, changed: answer.changed === true };
  return { ok: false, reason: answer.reason === "not_allowed" ? "not_allowed" : "failed" };
}
