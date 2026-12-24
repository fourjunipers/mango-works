/**
 * Passwords (neon-move-plan.md §8b.9 row 4.3; Mark, 11 Dec 2026).
 *
 * Only the demo and test accounts have one: the seed and the tests write it,
 * as a bcrypt hash (testing/password-user.ts), and none is copied from
 * Supabase at the move (Mark, 24 Dec 2026). The check is routed by the stored
 * hash's shape:
 *   - a hash of bcrypt's exact shape goes to bcryptjs's compare (verify
 *     only: nothing here ever makes a bcrypt hash);
 *   - any other string starting `$2` is a malformed bcrypt hash: refused
 *     (false), never thrown through to the user;
 *   - everything else goes to Better Auth's own scrypt verify.
 * New and changed passwords always use Better Auth's scrypt (`hash` below).
 * Nothing here logs a hash or a password.
 *
 * Not done in this step: upgrading a bcrypt hash to scrypt on a successful
 * sign-in (docs/PROGRESS.md, open).
 */
import bcrypt from "bcryptjs";
import { hashPassword, verifyPassword } from "better-auth/crypto";

/** bcrypt's shape: $2a$, $2b$ or $2y$, a two-digit cost, 53 characters. */
export const BCRYPT_HASH = /^\$2[aby]\$[0-9]{2}\$.{53}$/;

export async function verifyStoredPassword({
  hash,
  password,
}: {
  hash: string;
  password: string;
}): Promise<boolean> {
  if (BCRYPT_HASH.test(hash)) {
    try {
      return await bcrypt.compare(password, hash);
    } catch {
      return false;
    }
  }
  if (hash.startsWith("$2")) return false;
  return verifyPassword({ hash, password });
}

/** emailAndPassword.password in the instance's options. */
export const passwordOptions = {
  hash: hashPassword,
  verify: verifyStoredPassword,
};
