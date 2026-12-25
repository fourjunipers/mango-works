"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { SelectInput, TextInput } from "@/components/action-form";

/** Head office or branch, of the shop or of a buyer: "", "head_office" or "00001". */
export function BranchFields({ branch: saved }: { branch: string }) {
  const t = useTranslations("Settings.papers.details");
  const numbered = /^\d/.test(saved);
  const [branch, setBranch] = useState(numbered ? "branch" : saved);
  return (
    <>
      <SelectInput
        name="branch"
        label={t("branch")}
        value={branch}
        onChange={(e) => setBranch(e.target.value)}
        options={[
          { value: "", label: t("branchNone") },
          { value: "head_office", label: t("headOffice") },
          { value: "branch", label: t("branchNumbered") },
        ]}
      />
      {branch === "branch" && (
        <TextInput
          name="branch_number"
          label={t("branchNumber")}
          help={t("branchNumberHelp")}
          inputMode="numeric"
          maxLength={5}
          defaultValue={numbered ? saved : ""}
        />
      )}
    </>
  );
}
