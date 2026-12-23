import { createHash } from "node:crypto";
import type { FilesConfig } from "./config";

/**
 * Our server's calls to Google's sign-in for a shop's Drive (the building
 * plan, revision 2, section 4). Three permissions and nothing else: openid,
 * userinfo.email and drive.file, which lets the app see only the files it
 * made itself.
 *
 * "Google's answers never go into an error." Every function answers with one
 * of our own words; nothing Google sent (a message, a token, a code) is
 * thrown, logged or returned, apart from the tokens asked for.
 *
 * `fetch` is an argument: the app passes the real one, a test the pretend
 * Drive's (@mango/db/testing/pretend-drive). Every call is `no-store`.
 */
export const SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/drive.file",
] as const;

const DRIVE_FILE = SCOPES[2];
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const TIMEOUT_MS = 8_000;

export type Fetch = typeof fetch;

/** PKCE: the challenge of a verifier (S256). */
export const pkceChallenge = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

/**
 * Where the owner is sent. `prompt=consent` and `access_type=offline`, so
 * that Google gives a refresh token every time. `loginHint`: the account
 * that holds the shop's files, when files exist.
 */
export function authorizationUrl(
  config: FilesConfig,
  { state, challenge, loginHint }: { state: string; challenge: string; loginHint?: string },
): string {
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(loginHint ? { login_hint: loginHint } : {}),
  }).toString();
  return url.href;
}

type TokenAnswer = { status: number; body: Record<string, unknown> } | null;

/** A POST to the token endpoint. Null: no answer we can read. */
async function tokenCall(fetcher: Fetch, form: Record<string, string>): Promise<TokenAnswer> {
  try {
    const response = await fetcher(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null) return null;
    return { status: response.status, body: body as Record<string, unknown> };
  } catch {
    return null;
  }
}

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

/**
 * The claims of the ID token Google's token endpoint answered with. It came
 * straight from Google over TLS, so its signature is not checked (OpenID
 * Connect Core 3.1.3.7, point 6); its issuer, audience and expiry are.
 */
function identity(config: FilesConfig, idToken: string | null): GoogleAccount | null {
  const payload = idToken?.split(".")[1];
  if (!payload) return null;
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof claims !== "object" || claims === null) return null;
  const id = text(claims.sub);
  const email = text(claims.email);
  if (
    !ISSUERS.has(String(claims.iss)) ||
    claims.aud !== config.clientId ||
    typeof claims.exp !== "number" ||
    claims.exp * 1000 <= Date.now() ||
    !id ||
    !/^[A-Za-z0-9._@-]{1,255}$/.test(id) ||
    !email ||
    email.length > 320 ||
    !/^[^ ]+@[^ ]+$/.test(email)
  )
    return null;
  return { id, email };
}

/** Google's stable id of the account (the ID token's sub), and its email. */
export type GoogleAccount = { id: string; email: string };

export type Exchanged =
  | { ok: true; account: GoogleAccount; refreshToken: string; accessToken: string }
  | {
      ok: false;
      /**
       * no_answer: Google silent or unreadable. refused: Google refused the
       * code (used, run out, another verifier). no_drive_access: the owner
       * unticked Drive on Google's screen. no_refresh_token: Google gave
       * none. bad_identity: the ID token is not one for us.
       */
      reason: "no_answer" | "refused" | "no_drive_access" | "no_refresh_token" | "bad_identity";
    };

/** The return: the code for tokens and the account. */
export async function exchangeCode(
  config: FilesConfig,
  fetcher: Fetch,
  { code, verifier }: { code: string; verifier: string },
): Promise<Exchanged> {
  const answer = await tokenCall(fetcher, {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
  });
  if (!answer || answer.status >= 500 || answer.status === 429) return { ok: false, reason: "no_answer" };
  if (answer.status !== 200) return { ok: false, reason: "refused" };
  const { body } = answer;
  const account = identity(config, text(body.id_token));
  if (!account) return { ok: false, reason: "bad_identity" };
  // Granular consent: read what was granted, not what was asked for.
  if (!String(body.scope ?? "").split(" ").includes(DRIVE_FILE))
    return { ok: false, reason: "no_drive_access" };
  const refreshToken = text(body.refresh_token);
  const accessToken = text(body.access_token);
  if (!refreshToken || !accessToken) return { ok: false, reason: "no_refresh_token" };
  return { ok: true, account, refreshToken, accessToken };
}

export type Refreshed =
  | { ok: true; accessToken: string; newRefreshToken?: string }
  | {
      ok: false;
      /**
       * revoked: Google says the token is no good any more (access removed,
       * or unused for six months). blocked_by_admin: a Workspace admin
       * blocked the app. no_answer: anything else; the token is kept.
       */
      reason: "revoked" | "blocked_by_admin" | "no_answer";
    };

/**
 * An access token for an hour, from the shop's refresh token. A token is
 * given up only on Google's own word for it (`invalid_grant`): silence, a
 * server error or a refusal we don't know leaves everything as it is.
 */
export async function accessToken(
  config: FilesConfig,
  fetcher: Fetch,
  refreshToken: string,
): Promise<Refreshed> {
  const answer = await tokenCall(fetcher, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });
  if (!answer) return { ok: false, reason: "no_answer" };
  const { status, body } = answer;
  if (status === 200) {
    const token = text(body.access_token);
    if (!token) return { ok: false, reason: "no_answer" };
    const next = text(body.refresh_token);
    return { ok: true, accessToken: token, ...(next && next !== refreshToken ? { newRefreshToken: next } : {}) };
  }
  if (status === 400 || status === 401) {
    // Google's fields, by their value; never its message.
    if (body.error_subtype === "admin_policy_enforced" || body.error === "admin_policy_enforced")
      return { ok: false, reason: "blocked_by_admin" };
    if (body.error === "invalid_grant") return { ok: false, reason: "revoked" };
  }
  return { ok: false, reason: "no_answer" };
}
