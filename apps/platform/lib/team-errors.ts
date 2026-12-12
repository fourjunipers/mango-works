import { raisedReason } from "./db-errors";

/**
 * The last owner of a shop can't be removed or made something else:
 * `raise exception 'A shop needs at least one owner'` (P0001, the
 * memberships guard). Read only under that code (lib/db-errors.ts).
 */
export const LAST_OWNER_REASONS = {
  "A shop needs at least one owner": ["P0001"],
} as const;

/** remove_member() and set_member_role()'s refusal as a Team screen key. */
export function memberChangeErrorKey(error: {
  code?: string;
  message?: string;
}): "errorLastOwner" | "errorNotAllowed" | "errorGeneric" {
  if (raisedReason(error, LAST_OWNER_REASONS)) return "errorLastOwner";
  if (error.code === "42501") return "errorNotAllowed";
  return "errorGeneric";
}
