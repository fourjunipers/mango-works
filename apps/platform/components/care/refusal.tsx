"use client";

import { useLocale, useTranslations } from "next-intl";
import { FocusedAlert } from "@/components/focused-alert";
import { Button } from "@/components/ui/button";
import type { CareRefusal } from "@/lib/care-save";
import { formatDistance, type DistanceUnit } from "@/lib/distance";

/** Why nothing (or perhaps something: "no_answer") was saved, in words. */
export function CareRefusalMessage({
  refusal,
  unit,
  names = {},
  rest = "",
  above,
}: {
  refusal: CareRefusal;
  unit: DistanceUnit;
  /** The tasks' names by id, where a refusal can be about some of many. */
  names?: Record<string, string>;
  /** What to do next, after an archived task is named. */
  rest?: string;
  /** "Last done" above the odometer: the km sent, and what a yes does. */
  above?: { typedKm: number; onYes: () => void };
}) {
  const t = useTranslations("FleetCare.refusal");
  const locale = useLocale();
  const about = (refusal.taskIds ?? []).flatMap((id) => names[id] ?? []);
  const words = () => {
    const tasks = about.join(", ");
    switch (refusal.reason) {
      case "above_odometer":
        return t("above_odometer", {
          current: formatDistance(refusal.currentKm ?? 0, unit, locale),
          typed: formatDistance(above?.typedKm ?? 0, unit, locale),
        });
      case "changed":
        return t("changed", { tasks });
      case "task_archived":
        return about.length > 0
          ? `${t("task_archived_named", { tasks, count: about.length })} ${rest}`.trim()
          : t("task_archived");
      default:
        return t(refusal.reason);
    }
  };
  return (
    <FocusedAlert
      as="div"
      answer={refusal}
      className="rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <p>{words()}</p>
      {refusal.reason === "above_odometer" && above && (
        <Button
          type="button"
          variant="outline"
          className="mt-3 h-11 px-4 text-foreground"
          onClick={above.onYes}
        >
          {t("above_odometer_yes")}
        </Button>
      )}
    </FocusedAlert>
  );
}
