import "server-only";
import {
  FreshSessionRequired,
  RecentSignInRequired,
  SignInUnavailable,
  requireFreshSession,
  requireRecentSignIn,
} from "@mango/db/auth/server";

/**
 * For an action that changes who has access or what a role may do
 * (neon-move-plan.md §8b.5): asks the sign-in provider itself for a fresh
 * session. False: go on. Anything else: change nothing, and answer "Please
 * sign in again" (true: there is no fresh session) or "Please try again"
 * ("unavailable": the provider is down, so nobody knows). Call it once the
 * input is read and before any database call. Any other failure is thrown.
 */
export async function mustSignInAgain(): Promise<boolean | "unavailable"> {
  try {
    await requireFreshSession();
    return false;
  } catch (error) {
    if (error instanceof FreshSessionRequired) return true;
    if (error instanceof SignInUnavailable) return "unavailable";
    throw error;
  }
}

/** How old a sign-in may be for a change of role, in minutes. */
const RECENT_MINUTES = 10;

/**
 * For a change of role: a fresh session, as above, whose sign-in is at most
 * 10 minutes old. False: go on. "old": signed in longer ago; "none": not
 * signed in; "unavailable": nobody knows. Any other failure is thrown.
 */
export async function mustSignInRecently(): Promise<false | "old" | "none" | "unavailable"> {
  try {
    await requireRecentSignIn(RECENT_MINUTES);
    return false;
  } catch (error) {
    if (error instanceof RecentSignInRequired) return "old";
    if (error instanceof FreshSessionRequired) return "none";
    if (error instanceof SignInUnavailable) return "unavailable";
    throw error;
  }
}
