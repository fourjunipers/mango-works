import type { Role } from "./roles";

/**
 * Who may do what with a location's cash drawer (SPEC › Sales history,
 * "Daily close"): owners, managers and staff see it, record cash paid out
 * and cash collected, and close the day; only owners and managers void a
 * record or reopen today's close. Mechanics and drivers have no way in.
 *
 * The one place in the app. It mirrors platform_private.cash_roles() in the
 * database, which is the real rule (tests/db/cash-screens.test.ts holds the
 * two together); this only decides what the screens offer and ask for.
 */
export const cashActions = [
  "read",
  "record",
  "close",
  "void",
  "reopen",
] as const;
export type CashAction = (typeof cashActions)[number];

const allowed: Record<CashAction, readonly Role[]> = {
  read: ["owner", "manager", "staff"],
  record: ["owner", "manager", "staff"],
  close: ["owner", "manager", "staff"],
  void: ["owner", "manager"],
  reopen: ["owner", "manager"],
};

export function cashRoles(action: CashAction): readonly Role[] {
  return allowed[action];
}

export function canCash(role: Role, action: CashAction): boolean {
  return allowed[action].includes(role);
}
