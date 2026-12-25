import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Something to press that isn't the one button: an orange word, 44 px to the finger. */
export function Word({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex min-h-11 items-center rounded-sm text-left text-sm font-medium text-primary-text underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 lg:min-h-8",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Takes the box off what is handed in (Agreement, History, the check-out
 * record): each draws a card of its own on today's page, and the sheet is one
 * white surface. Their heading stays for a screen reader where the sheet says
 * it already (`titled`).
 */
export function Flat({ titled = false, className, children }: { titled?: boolean; className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "[&_section]:m-0 [&_section]:rounded-none [&_section]:border-0 [&_section]:bg-transparent [&_section]:p-0",
        titled && "[&_section>div:first-child>h2]:sr-only",
        className,
      )}
    >
      {children}
    </div>
  );
}
