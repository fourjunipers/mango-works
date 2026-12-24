/**
 * Google and LINE for both apps' instances (neon-move-plan.md §8b.9 row
 * 4.5). Each app has its own secrets in its own site's environment (server
 * only, no NEXT_PUBLIC_ name); a provider is offered when both of its
 * variables are set, and a pair with one missing refuses the build:
 *
 *   MW_GOOGLE_CLIENT_ID, MW_GOOGLE_CLIENT_SECRET   a Google OAuth web client
 *   MW_LINE_CHANNEL_ID, MW_LINE_CHANNEL_SECRET     a LINE Login channel
 *
 * Each provider's callback is Better Auth's own, under the app's basePath:
 * <MW_SITE_URL>/auth/api/callback/google and .../callback/line, the addresses
 * registered in each console.
 *
 * What each provider tells Better Auth about the user decides the joining
 * rule (instance.ts, account.accountLinking), so it is set here, not left to
 * the provider's defaults:
 *   - Google: only with a verified address. When Google's email_verified is
 *     anything but exactly true, the sign-in is refused and nothing is
 *     written. Else the address is proven, and the instance hears of it
 *     before the joining rule is asked (onProvenAddress).
 *   - LINE: emailVerified is always false, so a LINE sign-in is never joined
 *     to another account by email. A LINE account never holds an address
 *     either: every one gets the placeholder (placeholder.ts), also when LINE
 *     names an email, so nobody else's proof of that address touches the LINE
 *     sign-in. The ID token is checked by us
 *     (line-id-token.ts) before anything is read from it; with no ID token,
 *     or one that fails, the sign-in is refused (no fallback to LINE's
 *     profile endpoint).
 *   - Both: ID-token sign-in (POST /sign-in/social with an idToken) is off:
 *     the only way in is the redirect and the callback, so LINE's tokens
 *     always go through our check; and the user's profile is never
 *     overwritten at sign-in (overrideUserInfoOnSignIn false), so a LINE
 *     user who has set a real email keeps it.
 */
import { google, type GoogleOptions, type LineOptions } from "better-auth/social-providers";
import { verifyLineIdToken } from "./line-id-token";
import { linePlaceholderEmail } from "./placeholder";

export type ProviderSecrets = {
  google?: { clientId: string; clientSecret: string };
  line?: { channelId: string; channelSecret: string };
};

/** Both or neither of a pair; names the missing variable, never a value. */
function pair(env: NodeJS.ProcessEnv, a: string, b: string): [string, string] | null {
  const x = env[a]?.trim() ?? "";
  const y = env[b]?.trim() ?? "";
  if (!x && !y) return null;
  if (!x || !y) throw new Error(`${!x ? a : b} is missing: set both ${a} and ${b}, or neither`);
  return [x, y];
}

/** The providers' secrets from the server's variables (read only when the instance is built). */
export function providerSecrets(env: NodeJS.ProcessEnv = process.env): ProviderSecrets {
  const secrets: ProviderSecrets = {};
  const google = pair(env, "MW_GOOGLE_CLIENT_ID", "MW_GOOGLE_CLIENT_SECRET");
  if (google) secrets.google = { clientId: google[0], clientSecret: google[1] };
  const line = pair(env, "MW_LINE_CHANNEL_ID", "MW_LINE_CHANNEL_SECRET");
  if (line) secrets.line = { channelId: line[0], channelSecret: line[1] };
  return secrets;
}

type LineUserInfo = NonNullable<LineOptions["getUserInfo"]>;

/** LINE's user, from its ID token once our check has passed it; null refuses the sign-in. */
export function lineUserInfo(line: NonNullable<ProviderSecrets["line"]>): LineUserInfo {
  return async (tokens) => {
    const claims = verifyLineIdToken(tokens.idToken ?? "", {
      channelId: line.channelId,
      channelSecret: line.channelSecret,
      nonce: (tokens as { expectedIdTokenNonce?: string }).expectedIdTokenNonce,
    });
    if (!claims) return null;
    return {
      user: {
        name: typeof claims.name === "string" ? claims.name : "",
        email: linePlaceholderEmail(claims.sub),
        image: typeof claims.picture === "string" ? claims.picture : undefined,
        emailVerified: false,
      },
      data: claims,
    };
  };
}

type GoogleUserInfo = NonNullable<GoogleOptions["getUserInfo"]>;

/**
 * Google's user as Better Auth reads it from the ID token, with a verified
 * address only; null refuses the sign-in, as for LINE.
 */
export function googleUserInfo(
  secrets: NonNullable<ProviderSecrets["google"]>,
  onProvenAddress: (email: string) => Promise<void>,
): GoogleUserInfo {
  const provider = google(secrets);
  return async (tokens) => {
    const found = await provider.getUserInfo(tokens);
    const email = found?.user.email;
    if (!found || !email || found.data.email_verified !== true) return null;
    await onProvenAddress(email);
    return { ...found, user: { ...found.user, emailVerified: true } };
  };
}

/**
 * `onProvenAddress` runs when Google says the address is verified, before
 * Better Auth looks for a user with it; if it fails, so does the sign-in.
 */
export function socialProviders(
  secrets: ProviderSecrets,
  onProvenAddress: (email: string) => Promise<void> = async () => undefined,
) {
  const providers: { google?: GoogleOptions; line?: LineOptions } = {};
  if (secrets.google)
    providers.google = {
      clientId: secrets.google.clientId,
      clientSecret: secrets.google.clientSecret,
      disableIdTokenSignIn: true,
      overrideUserInfoOnSignIn: false,
      getUserInfo: googleUserInfo(secrets.google, onProvenAddress),
    };
  if (secrets.line)
    providers.line = {
      clientId: secrets.line.channelId,
      clientSecret: secrets.line.channelSecret,
      disableIdTokenSignIn: true,
      overrideUserInfoOnSignIn: false,
      getUserInfo: lineUserInfo(secrets.line),
    };
  return providers;
}
