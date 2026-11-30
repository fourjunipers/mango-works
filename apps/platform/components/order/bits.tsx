import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type Tone = "neutral" | "highlight" | "ok" | "bad" | "info";

const tones: Record<Tone, string> = {
  neutral: "border-border bg-muted text-muted-foreground",
  highlight: "border-highlight-border bg-highlight text-highlight-foreground",
  ok: "border-transparent bg-leaf-soft text-leaf",
  bad: "border-transparent bg-destructive/10 text-destructive",
  info: "border-border bg-card text-foreground",
};

/** A small status pill. */
export function Chip({
  tone = "neutral",
  className,
  children,
  ...rest
}: {
  tone?: Tone;
  className?: string;
  children: ReactNode;
  title?: string;
  "data-testid"?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-px text-xs font-medium whitespace-nowrap",
        tones[tone],
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}

/** A plate, in a fixed-width face so similar plates are told apart. */
export function Plate({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-md border bg-card px-1.5 py-px font-mono text-xs whitespace-nowrap text-foreground">
      {children}
    </span>
  );
}

/**
 * Dates first (§9.2 › Layout): a clear "Pickup" or "Return" label over a
 * larger, bold date and time.
 */
export function When({
  label,
  value,
  sub,
  size = "line",
}: {
  label: string;
  value: string;
  sub?: string | null;
  size?: "line" | "header";
}) {
  return (
    <div className="flex min-w-0 flex-col gap-px">
      <span className="text-[0.7rem] font-semibold tracking-wider text-muted-foreground uppercase">
        {label}
      </span>
      <span
        className={cn(
          "font-bold tracking-tight whitespace-nowrap tabular-nums",
          size === "header" ? "text-xl sm:text-[1.35rem]" : "text-[1.05rem]",
        )}
      >
        {value}
      </span>
      {sub && <span className="text-xs text-muted-foreground">{sub}</span>}
    </div>
  );
}

/** A card section with a heading. */
export function OrderCard({
  title,
  action,
  className,
  children,
}: {
  title?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={cn("min-w-0 rounded-lg border bg-card p-3 sm:p-4", className)}
    >
      {title && (
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <h2 className="text-[0.95rem] font-semibold">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
