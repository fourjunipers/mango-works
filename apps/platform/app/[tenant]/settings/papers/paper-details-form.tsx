"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  ActionForm,
  CheckboxInput,
  Panel,
  TextArea,
  TextInput,
} from "@/components/action-form";
import { BranchFields } from "@/components/papers/branch-fields";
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
  // The version these boxes were filled from. Only this form's own save moves
  // it on: when the page is read again, the boxes keep what stood in them.
  const [version, setVersion] = useState(settings.version ?? "");
  return (
    <ActionForm
      action={async (state, sent) => {
        const answer = await savePaperSettingsAction(state, sent);
        if (answer.ok) setVersion(String(answer.values?.version ?? ""));
        return answer;
      }}
      hidden={{ slug, version }}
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
            <BranchFields branch={settings.branch} />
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
