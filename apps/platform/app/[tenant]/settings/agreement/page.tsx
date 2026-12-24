import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page";
import { requireArea } from "@/lib/access";
import { getNewestAgreement } from "@/lib/agreement/data";
import { AgreementForm } from "./agreement-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Settings.agreement");
  return { title: t("title") };
}

/**
 * Settings › Agreement: the shop writes its rental agreement (terms, tick
 * boxes, the cover question, the privacy notice). Owners and managers, as
 * every Settings page but Extras; the database refuses anyone else's save
 * (save_agreement_terms()). Nothing shows it to a customer yet, and the
 * page says so.
 */
export default async function AgreementPage({
  params,
}: PageProps<"/[tenant]/settings/agreement">) {
  const { tenant: slug } = await params;
  const { membership } = await requireArea(slug, "settings");
  const [t, newest] = await Promise.all([
    getTranslations("Settings.agreement"),
    getNewestAgreement(membership.tenant.id),
  ]);
  return (
    <>
      <PageHeader title={t("title")} intro={t("intro")} />
      <p
        role="note"
        className="mb-6 max-w-3xl rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
      >
        {t("notUsedYet")}
      </p>
      <AgreementForm slug={slug} newest={newest} />
    </>
  );
}
