/**
 * Reading our own error text, only after the error's code (neon-move-plan.md
 * Q4 (a), step 5.5; root CLAUDE.md: never branch on an error's message).
 *
 * Two kinds of text are ours, and Neon's Data API passes both through
 * unchanged (step 5.0, item 5): a reason our SQL raises (`raise exception
 * 'currency_locked'`), and the name of a constraint or unique index we
 * chose. Each is read here, and only under the code it is raised with:
 *
 * - raisedReason(): the message must BE the reason, exactly, and the code
 *   one of those the table lists for it (P0001 by default in plpgsql; some
 *   reasons are raised with 22023, 42501 or 55P03).
 * - constraintNamed(): the name must appear in quotes in the message, and
 *   the code be the constraint's (unique 23505, check 23514, exclusion
 *   23P01, foreign key 23503). The words around the name are Postgres's and
 *   are not read.
 *
 * Text that PostgREST, Neon or Storage writes is never read, whatever it
 * says. Each table is checked against the migrations by
 * lib/db-errors.test.ts: the reason raised as the whole message, under
 * exactly the listed codes.
 */

export type DbError = { code?: string; message?: string } | null | undefined;

/** Our raised reasons: each with the codes it is raised with. */
export type ReasonCodes = Readonly<Record<string, readonly string[]>>;

/** Our constraint and index names: each with its violation's code. */
export type ConstraintCodes = Readonly<Record<string, string>>;

/** The reason `error` raised, if it is one of `reasons` under one of its codes. */
export function raisedReason<T extends ReasonCodes>(
  error: DbError,
  reasons: T,
): (keyof T & string) | null {
  if (!error?.code || error.message === undefined) return null;
  if (!Object.hasOwn(reasons, error.message)) return null;
  return reasons[error.message].includes(error.code)
    ? (error.message as keyof T & string)
    : null;
}

/** The constraint `error` names, if it is one of `names` under its code. */
export function constraintNamed<T extends ConstraintCodes>(
  error: DbError,
  names: T,
): (keyof T & string) | null {
  if (!error?.code) return null;
  const message = error.message ?? "";
  for (const name of Object.keys(names))
    if (names[name] === error.code && message.includes(`"${name}"`))
      return name as keyof T & string;
  return null;
}
