import { canManageFleet, type Role } from "./roles";

/**
 * Who may do what in fleet care. The one place in the app: every screen and
 * every server action asks canCare(). It mirrors
 * platform_private.care_roles() in the database, which is the real rule
 * (tests/db/fleet-care-saves.test.ts holds the two together).
 */
export const careActions = [
  "read",
  "job",
  "last_done",
  "cost",
  "void",
  "setup",
] as const;
export type CareAction = (typeof careActions)[number];

const allowed: Record<CareAction, readonly Role[]> = {
  /** See tasks, schedules, jobs and what is due. */
  read: ["owner", "manager", "staff", "mechanic"],
  /** Open a job, edit it and mark it done. */
  job: ["owner", "manager", "staff", "mechanic"],
  /** Set, replace or remove a vehicle's "last done" entry. */
  last_done: ["owner", "manager", "mechanic"],
  /**
   * See and enter what a job cost. Staff too when the shop's setting is on
   * (tenants.staff_can_see_job_costs), and nobody while it does not track
   * costs: the database's job_cost_tenant_ids() has the whole rule.
   */
  cost: ["owner", "manager", "mechanic"],
  /** Void a job. */
  void: ["owner", "manager"],
  /** Tasks, schedules and the Fleet care settings. */
  setup: ["owner", "manager"],
};

export function careRoles(action: CareAction): readonly Role[] {
  return allowed[action];
}

export function canCare(role: Role, action: CareAction): boolean {
  return allowed[action].includes(role);
}

/** The shop's two settings about what jobs cost. */
export type JobCostSettings = { track: boolean; staff: boolean };

/**
 * Whether this role sees and enters what a job cost, as the database's
 * job_cost_tenant_ids() has it: nobody while the shop doesn't track costs.
 */
export function mayJobCost(role: Role, settings: JobCostSettings): boolean {
  return (
    settings.track &&
    (canCare(role, "cost") || (role === "staff" && settings.staff))
  );
}

/**
 * Whether this role sees and enters what a tax or insurance record cost:
 * owners and managers, while the shop tracks costs. A cost saved before stays
 * saved.
 */
export function mayRenewalCost(role: Role, settings: JobCostSettings): boolean {
  return settings.track && canManageFleet(role);
}
