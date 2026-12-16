/**
 * Result of a dashboard form's Server Action. Error values are keys under
 * "Errors" in messages/*.json (see lib/validation/vendor.ts).
 */
export type ActionState =
  | { status: "idle" }
  | { status: "saved"; notice?: string }
  | { status: "invalid"; errors: Partial<Record<string, string>> }
  | { status: "error"; notice?: string };

export const idleState: ActionState = { status: "idle" };

export const savedState: ActionState = { status: "saved" };

export function invalid(errors: Partial<Record<string, string>>): ActionState {
  return { status: "invalid", errors };
}

export const failed: ActionState = { status: "error" };

export function hasErrors(errors: object): boolean {
  return Object.keys(errors).length > 0;
}

/**
 * One result for a page that saves several sections with one button: any
 * failure wins (the first with a notice keeps it, so the vendor reads why),
 * then field errors (all sections' together), else saved.
 */
export function mergeStates(states: ActionState[]): ActionState {
  const failures = states.filter((s) => s.status === "error");
  if (failures.length > 0) return failures.find((s) => s.notice) ?? failed;
  const errors = Object.assign(
    {},
    ...states.map((s) => (s.status === "invalid" ? s.errors : {})),
  ) as Partial<Record<string, string>>;
  return hasErrors(errors) ? invalid(errors) : savedState;
}
