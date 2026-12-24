import { Wrench } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ServiceStateName } from "@mango/core/service-state.cases";
import type { DueState } from "@/lib/due-list";
import { cn } from "@/lib/utils";

const look = {
  overdue: "bg-destructive/10 text-destructive",
  due: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  due_soon: "bg-highlight text-highlight-foreground",
  fine: "bg-muted text-muted-foreground",
} as const;
const shape =
  "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium";

/** A task's state as a small label: words, not colour alone. */
export function StateBadge({ state }: { state: ServiceStateName }) {
  const t = useTranslations("FleetCare");
  return <span className={cn(shape, look[state])}>{t(`state.${state}`)}</span>;
}

/** A vehicle's worst state, beside its plate on the Fleet list. */
export function ServiceMark({ state }: { state: DueState }) {
  const t = useTranslations("FleetCare");
  const tDue = useTranslations("FleetDue");
  return (
    <span className={cn(shape, look[state])} data-testid="service-mark">
      <Wrench aria-hidden className="size-3" />
      <span className="sr-only">{tDue("service")} </span>
      {t(`state.${state}`)}
    </span>
  );
}
