import "server-only";
import {
  FreshSessionRequired,
  SignInUnavailable,
  requireFreshSession,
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
