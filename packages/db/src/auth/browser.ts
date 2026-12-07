import { createClient } from "../client";
import type { OAuthProvider, SignInResult } from "./types";

/**
 * Sign-in from the browser (Client Components): the login forms. The only
 * browser code that touches the sign-in provider; no server code or secret
 * is reachable from here (it uses the public address and anon key only).
 */

export type { OAuthProvider, SignInResult } from "./types";

/** Our provider names to Supabase's (LINE is a custom OIDC provider there). */
const supabaseProvider = {
  google: "google",
  line: "custom:line",
  apple: "apple",
} as const satisfies Record<OAuthProvider, string>;

/** Email and password. Not ok for a wrong password or an unknown email. */
export async function signInWithPassword(input: {
  email: string;
  password: string;
}): Promise<SignInResult> {
  const { error } = await createClient().auth.signInWithPassword({
    email: input.email,
    password: input.password,
  });
  return { ok: !error };
}

/**
 * Emails a sign-in link that comes back to `redirectTo` (the app's
 * /auth/confirm). Not ok when the link could not be sent (a rate limit, say).
 */
export async function sendSignInLink(input: {
  email: string;
  redirectTo: string;
}): Promise<SignInResult> {
  const { error } = await createClient().auth.signInWithOtp({
    email: input.email,
    options: { emailRedirectTo: input.redirectTo },
  });
  return { ok: !error };
}

/**
 * Sends the browser to a social provider, which comes back to `redirectTo`
 * (the app's /auth/callback). `queryParams` go to the provider as they are.
 */
export async function signInWithProvider(
  provider: OAuthProvider,
  options: { redirectTo: string; queryParams?: Record<string, string> },
): Promise<void> {
  await createClient().auth.signInWithOAuth({
    provider: supabaseProvider[provider],
    options: {
      redirectTo: options.redirectTo,
      ...(options.queryParams && { queryParams: options.queryParams }),
    },
  });
}
