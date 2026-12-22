import "server-only";
import {
  FreshSessionRequired,
  requireFreshSession,
} from "@mango/db/auth/server";

/**
 * For an action that changes who has access or what a role may do
 * (neon-move-plan.md §8b.5): asks the sign-in provider itself for a fresh
 * session. True: there is none, so answer "Please sign in again" and change
 * nothing. False: go on. Call it once the input is read and before any
 * database call. Any other failure is thrown.
 */
export async function mustSignInAgain(): Promise<boolean> {
  try {
    await requireFreshSession();
    return false;
  } catch (error) {
    if (error instanceof FreshSessionRequired) return true;
    throw error;
  }
}
