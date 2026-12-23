import type { ReactNode } from "react";

/** One boxed line; `alert` when it tells of something that went wrong. */
export function Notice({
  alert = false,
  children,
}: {
  alert?: boolean;
  children: ReactNode;
}) {
  return (
    <p
      role={alert ? "alert" : "status"}
      className={`rounded-md border p-3 text-sm ${alert ? "border-destructive/40" : ""}`}
    >
      {children}
    </p>
  );
}
