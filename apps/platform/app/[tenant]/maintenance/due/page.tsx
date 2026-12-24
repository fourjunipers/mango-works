import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { BackLink } from "@/components/back-link";
import { DueServices } from "@/components/care/due-services";
import { PageHeader } from "@/components/page";
import { requireTab } from "@/lib/access";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("FleetDue");
  return { title: t("title") };
}

/**
 * The whole due list (docs/phase-1b-plan.md §4.3), a table on a computer.
 * For the roles with the Maintenance tab, who are the ones who read fleet
 * care (lib/unit-path.test.ts holds the two together).
 */
export default async function DuePage({
  params,
  searchParams,
}: PageProps<"/[tenant]/maintenance/due">) {
  const [{ tenant: slug }, query] = await Promise.all([params, searchParams]);
  const { membership } = await requireTab(slug, "maintenance");
  const [t, tPage] = await Promise.all([
    getTranslations("FleetDue"),
    getTranslations("Maintenance"),
  ]);
  return (
    <>
      <BackLink href={`/${slug}/maintenance`} label={tPage("title")} />
      <PageHeader title={t("title")} intro={t("intro")} />
      <DueServices
        slug={slug}
        tenant={membership.tenant}
        role={membership.role}
        query={query}
        now={new Date()}
        full
      />
    </>
  );
}
