/**
 * A checked session: the user the sign-in helper has just checked, and the
 * only thing the signer's two user functions accept (neon-move-plan.md
 * §8b.3 point 2: app code cannot sign for an id it made up).
 *
 * Only this package marks a session as checked. The mark is held in a
 * WeakSet, so a copy, a JSON round trip or an object with the same fields is
 * not checked; the object is frozen, so its id cannot be changed after the
 * check. What stops an app from calling `checkedSession` itself: it is not in
 * package.json's exports, so `@mango/db/...` cannot name this file, and
 * ESLint's `mango/signer-only` (its internals part) refuses any other path
 * to it from outside packages/db (a relative path, a node_modules path, an
 * `@mango/db/src/` deep path). The exports alone would not: a relative
 * import bypasses them. Inside packages/db, only the sign-in helper calls it.
 */
import type { SessionUser } from "./types";

declare const checked: unique symbol;

/** A SessionUser the helper has checked. The brand exists only in types. */
export type CheckedSession = Readonly<SessionUser> & {
  readonly [checked]: true;
};

const marks = new WeakSet<object>();

/** Marks a user the helper has just checked. Call only from src/auth. */
export function checkedSession(user: SessionUser): CheckedSession {
  const frozen = Object.freeze({ id: user.id, email: user.email });
  marks.add(frozen);
  return frozen as CheckedSession;
}

export function isCheckedSession(value: unknown): value is CheckedSession {
  return typeof value === "object" && value !== null && marks.has(value);
}
