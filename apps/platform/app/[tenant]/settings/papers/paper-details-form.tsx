"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  ActionForm,
  CheckboxInput,
  Panel,
  SelectInput,
  TextArea,
  TextInput,
} from "@/components/action-form";
import { moneyPaperKinds } from "@/lib/papers-kinds";
import type { PaperSettings } from "@/lib/papers-settings";
import { savePaperSettingsAction } from "./actions";

/** Settings › Papers, the seller's details and the first numbers: one Save. */
export function PaperDetailsForm({
  slug,
  settings,
}: {
  slug: string;
  settings: PaperSettings;
}) {
  const t = useTranslations("Settings.papers");
  const tKind = useTranslations("Papers.kind");
  const numbered = /^\d/.test(settings.branch);
  const [branch, setBranch] = useState(numbered ? "branch" : settings.branch);
  return (
    <ActionForm
      action={savePaperSettingsAction}
      hidden={{ slug }}
      submitLabel={t("save")}
      errorText={(key) => {
        const known = key as "errors.saveFailed";
        return t.has(known) ? t(known) : undefined;
      }}
      className="space-y-5"
    >
      <Panel title={t("details.title")} intro={t("details.intro")}>
        <div className="space-y-5">
          <TextInput
            name="legal_name"
            label={t("details.legalName")}
            help={t("details.legalNameHelp")}
            maxLength={200}
            defaultValue={settings.legalName}
          />
          <TextArea
            name="address"
            label={t("details.address")}
            maxLength={500}
            defaultValue={settings.address}
          />
          <CheckboxInput
            name="vat_registered"
            label={t("details.vat")}
            help={t("details.vatHelp")}
            defaultChecked={settings.vatRegistered}
          />
          <div className="grid gap-5 sm:grid-cols-2">
            <TextInput
              name="tax_id"
              label={t("details.taxId")}
              maxLength={40}
              defaultValue={settings.taxId}
            />
            <SelectInput
              name="branch"
              label={t("details.branch")}
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              options={[
                { value: "", label: t("details.branchNone") },
                { value: "head_office", label: t("details.headOffice") },
                { value: "branch", label: t("details.branchNumbered") },
              ]}
            />
            {branch === "branch" && (
              <TextInput
                name="branch_number"
                label={t("details.branchNumber")}
                help={t("details.branchNumberHelp")}
                inputMode="numeric"
                maxLength={5}
                defaultValue={numbered ? settings.branch : ""}
              />
            )}
          </div>
        </div>
      </Panel>
      <Panel title={t("numbers.title")} intro={t("numbers.intro")}>
        <div className="grid gap-5 sm:grid-cols-2">
          {moneyPaperKinds.map((kind) => {
            const started = settings.started.includes(kind);
            return (
              <TextInput
                key={kind}
                name={`first_${kind}`}
                label={`${tKind(kind)} (${kind})`}
                help={started ? t("numbers.started") : undefined}
                readOnly={started}
                inputMode="numeric"
                maxLength={9}
                placeholder="1"
                defaultValue={settings.firstNumbers[kind]?.toString() ?? ""}
              />
            );
          })}
        </div>
      </Panel>
    </ActionForm>
  );
}
