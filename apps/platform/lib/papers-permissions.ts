import type { Role } from "./roles";

/**
 * Who does what with papers (documents-and-emails.md §2). It mirrors
 * platform_private.paper_roles() in the database, which is the real rule
 * and is asked again by every call; this only decides what a screen offers.
 */
const allowed = {
  /** An order's papers, a paper's PDF, and "Make paper" on the order. */
  read: ["owner", "manager", "staff"],
  /** The Papers page and its CSV. */
  list: ["owner", "manager"],
  /** The seller's details, the first numbers, the switch. */
  settings: ["owner"],
} as const satisfies Record<string, readonly Role[]>;

export const canPapers = (role: Role, action: keyof typeof allowed): boolean =>
  (allowed[action] as readonly Role[]).includes(role);
