"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CareRefusalMessage } from "@/components/care/refusal";
import { useCareSave } from "@/components/care/use-care-save";
import type { JobCostSettings } from "@/lib/care-permissions";
import type { DistanceUnit } from "@/lib/distance";
import { saveJobCostSettingAction } from "./actions";

/**
 * Whether jobs have a cost, and whether staff see it. Two database functions
 * hold them, so each switch is saved by itself, at once: one Save for both
 * could stop half done.
 */
export function JobCosts({
  slug,
  unit,
  saved: given,
}: {
  slug: string;
  unit: DistanceUnit;
  saved: JobCostSettings;
}) {
  const t = useTranslations("FleetJobs.settings");
  const tCare = useTranslations("FleetCare");
  const [now, setNow] = useState(given);
  const { pending, refusal, saved, send } = useCareSave();
  const box = (name: keyof JobCostSettings) => (
    <div>
      <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
        <input
          type="checkbox"
          checked={now[name]}
          aria-disabled={pending || undefined}
          aria-describedby={`job-cost-${name}`}
          className="size-5 shrink-0 accent-primary"
          onChange={(event) => {
            // One at a time; not `disabled`, which would drop the focus.
            if (pending) return;
            const on = event.target.checked;
            const was = now;
            setNow({ ...now, [name]: on });
            send(
              () => saveJobCostSettingAction(slug, { [name]: on }),
              undefined,
              // Not saved, or not known to be: as it was, and it says so.
              () => setNow(was),
            );
          }}
        />
        {t(name)}
      </label>
      <p
        id={`job-cost-${name}`}
        className="pl-8 text-sm text-muted-foreground"
      >
        {t(`${name}Help`)}
      </p>
    </div>
  );
  return (
    <div className="space-y-3" data-testid="job-costs">
      {box("track")}
      {/* With no costs there is nothing for staff to see. */}
      {now.track && box("staff")}
      {refusal && (
        <>
          <CareRefusalMessage refusal={refusal} unit={unit} />
          {refusal.reason === "no_answer" && (
            <p className="text-sm">{t("failedNow")}</p>
          )}
        </>
      )}
      <p role="status" className="min-h-5 text-sm text-muted-foreground">
        {pending ? tCare("saving") : saved ? tCare("saved") : ""}
      </p>
    </div>
  );
}
