"use client";

import { useActionState } from "react";
import { idleState, type ActionState } from "@/lib/forms";

/** Why an admin action changed nothing. Admin is English only (CLAUDE.md). */
const REASONS: Record<string, string> = {
  notReady: "This shop isn't ready yet: something is still missing.",
  photoDeleteFailed:
    "Some of the shop's photos couldn't be deleted, so the shop was not deleted. Try again.",
};
const CHANGED_NOTHING =
  "That didn't work. Somebody may have changed it a moment ago. Reload the page, look again, then try once more.";

/** A one-button admin form that says so when its action fails. */
export function AdminActionForm({
  action,
  className,
  children,
}: {
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
  className?: string;
  children: React.ReactNode;
}) {
  const [state, dispatch] = useActionState(action, idleState);
  return (
    <form action={dispatch} className={className}>
      {children}
      {state.status === "error" && (
        <p role="alert" className="w-full text-sm text-destructive">
          {REASONS[state.notice ?? ""] ?? CHANGED_NOTHING}
        </p>
      )}
    </form>
  );
}
