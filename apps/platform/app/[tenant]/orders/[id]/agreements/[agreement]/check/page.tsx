import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { BackLink } from "@/components/back-link";
import { PageHeader } from "@/components/page";
import { requireTab } from "@/lib/access";
import { checkRows, type CheckRecord } from "@/lib/agreement/check";
import { readCheckRecord } from "@/lib/agreement/check-data";
import { readAgreement } from "@/lib/agreement/order-data";
import { agreementPaths } from "@/lib/agreement/signed";
import { nameOf } from "@/lib/customer-choices";
import { CheckForm } from "./check-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("Agreements.checkPage"))("title") };
}

/**
 * Check and save: opens after a signature whose details aren't the ones in
 * the customer's record. In the staff's language, with the menu.
 */
export default async function CheckAgreementPage({
  params,
}: PageProps<"/[tenant]/orders/[id]/agreements/[agreement]/check">) {
  const { tenant: slug, id, agreement: agreementId } = await params;
  const { membership } = await requireTab(slug, "orders");
  const [t, locale, read] = await Promise.all([
    getTranslations("Agreements"),
    getLocale(),
    readAgreement(membership.tenant.id, agreementId),
  ]);
  const back = agreementPaths(slug, id).order;
  const agreement = read.ok && read.agreement.order_id === id ? read.agreement : null;
  const found = agreement?.to_check ? await readCheckRecord(membership.tenant.id, agreement.customer_id) : null;
  const record = found?.read ? found.record : null;
  const shown = (field: string, value: string) =>
    (field === "nationality" && nameOf(value, "region", locale)) || value;
  const none: CheckRecord = {
    id: "", updated_at: "", full_name: null, nationality: null, phone: null, email: null, local_address: null,
  };
  return (
    <div className="max-w-3xl">
      <BackLink href={back} label={t("toOrder")} />
      <PageHeader title={t("checkPage.title")} intro={agreement?.to_check ? t("checkPage.intro") : undefined} />
      {!agreement ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2.5 text-destructive">
          {t(!read.ok && read.reason === "not_allowed" ? "notAllowed" : !read.ok && read.reason === "failed" ? "unread" : "notFound")}
        </p>
      ) : (
        <>
          {agreement.answer !== "not_asked" && (
            <p data-testid="check-cover" className="mb-4 rounded-lg border bg-card p-4 text-2xl font-semibold">
              {t(`cover.${agreement.answer}`)}
            </p>
          )}
          {found?.read === false ? (
            <p role="alert" data-testid="check-unread" className="rounded-lg bg-destructive/10 px-3 py-2.5 text-destructive">
              {t("checkPage.refusal.unread")}
            </p>
          ) : agreement.to_check ? (
            <>
              {!record && (
                <p role="alert" className="mb-4 rounded-lg bg-destructive/10 px-3 py-2.5 text-destructive">
                  {t("checkPage.refusal.gone")}
                </p>
              )}
              <CheckForm
                slug={slug}
                agreementId={agreement.id}
                seen={record?.updated_at ?? ""}
                back={back}
                rows={checkRows(agreement, record ?? none).map((row) => ({
                  ...row,
                  ticked: row.ticked && record !== null,
                  nowShown: shown(row.field, row.now),
                  signedShown: shown(row.field, row.signed),
                }))}
              />
            </>
          ) : (
            <p>{t("checkPage.nothing")}</p>
          )}
        </>
      )}
    </div>
  );
}
