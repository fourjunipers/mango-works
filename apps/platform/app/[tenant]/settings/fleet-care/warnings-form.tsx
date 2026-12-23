"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CareRefusalMessage } from "@/components/care/refusal";
import { useCareSave } from "@/components/care/use-care-save";
import { describedBy, Field, inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import { readWarnings, type Problem, type TypedWarnings } from "@/lib/care-form";
import type { DistanceUnit } from "@/lib/distance";
import { saveWarningsAction } from "./actions";

/** How long before a task is due it shows "Due soon", for the whole shop. */
export function WarningsForm({
  slug,
  unit,
  savedKm,
  shown,
}: {
  slug: string;
  unit: DistanceUnit;
  savedKm: number;
  shown: TypedWarnings;
}) {
  const t = useTranslations("FleetCare");
  const [typed, setTyped] = useState(shown);
  const [problems, setProblems] = useState<
    Partial<Record<keyof TypedWarnings, Problem>>
  >({});
  const { pending, refusal, saved, send, clear } = useCareSave();
  const box = (field: keyof TypedWarnings, label: string) => {
    const error = problems[field] && t(`problem.${problems[field]}`);
    const id = `warn-${field}`;
    return (
      <Field id={id} label={label} help={t("warnings.help")} error={error}>
        <input
          id={id}
          value={typed[field]}
          inputMode={field === "km" ? "decimal" : "numeric"}
          maxLength={12}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, { help: true, error })}
          className={inputClass}
          onChange={(event) => {
            const { value } = event.target;
            clear();
            setTyped((now) => ({ ...now, [field]: value }));
            setProblems((now) => ({ ...now, [field]: undefined }));
          }}
        />
      </Field>
    );
  };
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const read = readWarnings(typed, unit, savedKm);
        const wrong = "errors" in read ? read.errors : {};
        setProblems(wrong);
        const first = Object.keys(wrong)[0];
        if (first) document.getElementById(`warn-${first}`)?.focus();
        else send(() => saveWarningsAction(slug, typed));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {box("km", t("warnings.km", { unit }))}
        {box("days", t("warnings.days"))}
      </div>
      {refusal && <CareRefusalMessage refusal={refusal} unit={unit} />}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" className="h-11 px-6" disabled={pending}>
          {t(pending ? "saving" : "save")}
        </Button>
        {saved && !pending && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("saved")}
          </p>
        )}
      </div>
    </form>
  );
}
