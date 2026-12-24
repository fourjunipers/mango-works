"use client";

import { useTranslations } from "next-intl";
import { saveBuyerAction } from "@/app/[tenant]/papers/to/[order]/actions";
import { ActionForm, CheckboxInput, Panel, TextArea, TextInput } from "@/components/action-form";
import type { OrderBuyer, PaperTo } from "@/lib/papers-buyer";
import { BranchFields } from "./branch-fields";

/** Who a paper is made out to, as it will stand there. */
export function PaperToLines({ to }: { to: PaperTo }) {
  const t = useTranslations("Papers.to");
  const tShop = useTranslations("Settings.papers.details");
  return (
    <div data-testid="paper-to" className="break-words">
      <p className="font-medium">{to.name ?? t("walkIn")}</p>
      {to.address && <p className="whitespace-pre-line">{to.address}</p>}
      {to.tax_id && (
        <p>
          {tShop("taxId")} {to.tax_id}
        </p>
      )}
      {to.branch && (
        <p>
          {to.branch === "head_office"
            ? tShop("headOffice")
            : `${tShop("branchNumbered")} ${to.branch}`}
        </p>
      )}
    </div>
  );
}

/** NOT YET TRIED ON THE DATABASE: see lib/papers-buyer.ts. */
export function BuyerForm({ slug, order, buyer }: { slug: string; order: string; buyer: OrderBuyer }) {
  const t = useTranslations("Papers.to");
  const { saved } = buyer;
  const mayTick = buyer.withholds_tax ? buyer.may_stop_withholding : buyer.may_withhold;
  return (
    <ActionForm
      action={saveBuyerAction}
      hidden={{
        slug,
        order,
        customer_id: buyer.customer_id ?? "",
        ...(mayTick ? { may_tick: "1" } : {}),
      }}
      submitLabel={t("form.save")}
      errorText={(key) => {
        const known = key as "errors.failed";
        return t.has(known) ? t(known) : undefined;
      }}
    >
      <Panel title={t("form.title")} intro={t("form.intro")}>
        <div className="space-y-5">
          <TextInput
            name="name"
            label={t("form.name")}
            help={t("form.nameHelp")}
            maxLength={200}
            defaultValue={saved?.name ?? buyer.paper_to.name ?? ""}
          />
          <TextArea name="address" label={t("form.address")} maxLength={500} defaultValue={saved?.address ?? ""} />
          <div className="grid gap-5 sm:grid-cols-2">
            <TextInput
              name="tax_id"
              label={t("form.taxId")}
              help={t("form.taxIdHelp")}
              maxLength={40}
              defaultValue={saved?.tax_id ?? ""}
            />
            <BranchFields branch={saved?.branch ?? ""} />
          </div>
          {(mayTick || buyer.withholds_tax) && (
            <CheckboxInput
              name="withholds_tax"
              label={t("form.withholds")}
              help={t("form.withholdsHelp")}
              defaultChecked={buyer.withholds_tax}
              disabled={!mayTick}
            />
          )}
        </div>
      </Panel>
    </ActionForm>
  );
}
