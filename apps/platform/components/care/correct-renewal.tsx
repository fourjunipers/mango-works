"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { correctRenewalAction } from "@/app/[tenant]/fleet/care-actions";
import {
  ActionForm,
  SelectInput,
  TextInput,
  type FormAction,
} from "@/components/action-form";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import { renewalKinds } from "@/lib/fleet";
import { answered } from "@/lib/no-answer";

/** The action; an answer that never came is said in words, the form kept. */
const correct: FormAction = (state, data) =>
  answered(() => correctRenewalAction(state, data), {
    errors: { form: "refusal.no_answer" },
  });

/**
 * Corrects one tax, insurance or inspection record: everyone who may record
 * one. The cost shows by mayRenewalCost(); where it doesn't, none is sent and a
 * saved one stays.
 */
export function CorrectRenewal({
  slug,
  currency,
  showCost,
  label,
  values,
}: {
  slug: string;
  currency: string;
  showCost: boolean;
  /** The record in words, for a screen reader: every line has this button. */
  label: string;
  values: {
    id: string;
    kind: string;
    provider: string;
    reference_no: string;
    starts_at: string;
    expires_at: string;
    cost: string;
  };
}) {
  const t = useTranslations("FleetCare");
  const tRenewals = useTranslations("Fleet.renewals");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-11 px-4"
        aria-label={t("renewal.correctLabel", { record: label })}
        onClick={() => setOpen(true)}
      >
        {t("renewal.correct")}
      </Button>
      <OrderSheet
        open={open}
        onClose={() => setOpen(false)}
        title={t("renewal.title")}
      >
        <ActionForm
          action={correct}
          hidden={{
            slug,
            renewal: values.id,
            ...(showCost ? { cost_shown: values.cost } : {}),
          }}
          submitLabel={t("renewal.save")}
          onOk={() => setOpen(false)}
          errorText={(key) => {
            const known = key as "refusal.failed";
            return key.startsWith("refusal.") && t.has(known)
              ? t(known)
              : undefined;
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectInput
              name="fix_kind"
              label={tRenewals("kindLabel")}
              defaultValue={values.kind}
              options={renewalKinds.map((kind) => ({
                value: kind,
                label: tRenewals(`kind.${kind}`),
              }))}
            />
            <TextInput
              name="fix_provider"
              label={tRenewals("provider")}
              maxLength={200}
              defaultValue={values.provider}
            />
            <TextInput
              name="fix_reference_no"
              label={tRenewals("reference")}
              maxLength={100}
              defaultValue={values.reference_no}
            />
            {showCost && (
              <TextInput
                name="fix_cost"
                label={tRenewals("cost", { currency })}
                help={t("renewal.costHelp")}
                inputMode="decimal"
                defaultValue={values.cost}
              />
            )}
            <TextInput
              name="fix_starts_at"
              label={tRenewals("start")}
              type="date"
              defaultValue={values.starts_at}
            />
            <TextInput
              name="fix_expires_at"
              label={tRenewals("expiry")}
              type="date"
              required
              defaultValue={values.expires_at}
            />
          </div>
        </ActionForm>
      </OrderSheet>
    </>
  );
}
