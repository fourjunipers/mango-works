import { createClient } from "../client";
import { onBetterAuth, SIGN_IN_BASE_PATH } from "./switch";
import type { OAuthProvider, SignInResult } from "./types";

/**
 * Sign-in from the browser (Client Components): the login forms. The only
 * browser code that touches the sign-in provider; no server code or secret
 * is reachable from here (it uses the public address and anon key only).
 *
 * With the switch on (./switch.ts), each function posts to the app's own
 * Better Auth route (/auth/api, same origin, so the browser sends its Origin
 * and Better Auth checks it); no token is ever handed to the browser (K3).
 * Off, each is today's Supabase call, unchanged.
 */

async function postToBetterAuth(path: string, body: unknown) {
  return fetch(`${SIGN_IN_BASE_PATH}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
}

export type { OAuthProvider, SignInResult } from "./types";

/** Our provider names to Supabase's (LINE is a custom OIDC provider there). */
const supabaseProvider = {
  google: "google",
  line: "custom:line",
  apple: "apple",
} as const satisfies Record<OAuthProvider, string>;

const result = (ok: boolean, status: number | undefined): SignInResult =>
  ok ? { ok } : status === 429 ? { ok, reason: "too_many" } : { ok };

/** Email and password. Not ok for a wrong password or an unknown email. */
export async function signInWithPassword(input: {
  email: string;
  password: string;
}): Promise<SignInResult> {
  if (onBetterAuth()) {
    const response = await postToBetterAuth("/sign-in/email", {
      email: input.email,
      password: input.password,
    });
    return result(response.ok, response.status);
  }
  const { error } = await createClient().auth.signInWithPassword({
    email: input.email,
    password: input.password,
  });
  return result(!error, error?.status);
}

/**
 * Emails a sign-in link that comes back to `redirectTo` (the app's
 * /auth/confirm). Not ok when the link could not be sent (a rate limit, say).
 */
export async function sendSignInLink(input: {
  email: string;
  redirectTo: string;
}): Promise<SignInResult> {
  if (onBetterAuth()) {
    const response = await postToBetterAuth("/sign-in/magic-link", {
      email: input.email,
      callbackURL: input.redirectTo,
      // A new address lands on the same route (C4 item 4).
      newUserCallbackURL: input.redirectTo,
    });
    return result(response.ok, response.status);
  }
  const { error } = await createClient().auth.signInWithOtp({
    email: input.email,
    options: { emailRedirectTo: input.redirectTo },
  });
  return result(!error, error?.status);
}

/**
 * Sends the browser to a social provider, which comes back to `redirectTo`
 * (the app's /auth/callback). `queryParams` go to the provider as they are.
 */
export async function signInWithProvider(
  provider: OAuthProvider,
  options: { redirectTo: string; queryParams?: Record<string, string> },
): Promise<void> {
  if (onBetterAuth()) {
    // Better Auth answers with the provider's address, and the browser goes
    // there; the provider comes back to Better Auth's callback
    // (/auth/api/callback/<provider>), which sends the browser on.
    const response = await postToBetterAuth("/sign-in/social", {
      provider,
      callbackURL: options.redirectTo,
      // A new user lands on the same route (C4 item 4).
      newUserCallbackURL: options.redirectTo,
      // So does a refusal, with ?error= (step 4.5): completeProviderSignIn
      // reads it as a failed sign-in.
      errorCallbackURL: options.redirectTo,
      disableRedirect: true,
      ...(options.queryParams && { additionalParams: options.queryParams }),
    });
    const body = (await response.json().catch(() => null)) as {
      url?: string;
    } | null;
    if (response.ok && body?.url) window.location.assign(body.url);
    return;
  }
  await createClient().auth.signInWithOAuth({
    provider: supabaseProvider[provider],
    options: {
      redirectTo: options.redirectTo,
      ...(options.queryParams && { queryParams: options.queryParams }),
    },
  });
}
