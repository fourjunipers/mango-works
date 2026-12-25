/**
 * The sign-in helper's own types (root CLAUDE.md, the Neon rules: sign-in
 * goes through one helper). Nothing here names Supabase, so another sign-in
 * provider (Better Auth, Neon move stage 4) can sit behind the same entry
 * points without changing a caller.
 */

/** Social sign-in providers, by our names (each entry point maps them). */
export type OAuthProvider = "google" | "line" | "apple";

/** Who is signed in, from the session alone (no call to the provider). */
export type SessionUser = {
  id: string;
  /** A LINE user may have no email. */
  email: string | null;
};

/** The user a sign-in has just finished for. */
export type SignedInUser = SessionUser & {
  /** The provider has confirmed the email belongs to them. */
  emailVerified: boolean;
};

/**
 * A sign-in started in the browser: did the provider accept it. `too_many`:
 * refused for the number of tries, which says nothing about the password or
 * the account.
 */
export type SignInResult = { ok: boolean; reason?: "too_many" };

/**
 * A sign-out. `ok`: the session is known to be over on the provider's side.
 * Not ok: this device's cookies are cleared, but that could not be confirmed.
 */
export type SignOutResult = { ok: boolean };

/**
 * A sign-in finished on the server. `ok` is the provider's answer; `user`
 * is who it is for, when the provider says (it may say ok and give none).
 */
export type SignInOutcome = { ok: boolean; user: SignedInUser | null };
