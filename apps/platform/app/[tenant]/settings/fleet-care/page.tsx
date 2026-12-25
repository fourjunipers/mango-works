import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Panel } from "@/components/action-form";
import { PageHeader } from "@/components/page";
import { requireArea } from "@/lib/access";
import { getServiceTasks, getWarnings } from "@/lib/care-data";
import { kmText } from "@/lib/care-form";
import { taskName } from "@/lib/care-words";
import { TaskList } from "./task-list";
import { WarningsForm } from "./warnings-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("FleetCare");
  return { title: t("title") };
}

/**
 * Settings › Fleet care (docs/phase-1b-plan.md §4.5): the shop's service
 * tasks and when a warning starts. Owners and managers. The switches for what
 * jobs cost (job-costs.tsx) are not shown: no shop tracks costs.
 */
export default async function FleetCareSettingsPage({
  params,
}: PageProps<"/[tenant]/settings/fleet-care">) {
  const { tenant: slug } = await params;
  const { membership } = await requireArea(slug, "settings");
  const { tenant } = membership;
  const [t, tasks, warnings] = await Promise.all([
    getTranslations("FleetCare"),
    getServiceTasks(tenant.id),
    getWarnings(tenant.id),
  ]);
  return (
    <>
      <PageHeader title={t("title")} intro={t("intro")} />
      <div className="max-w-3xl space-y-6">
        <Panel title={t("tasks.title")} intro={t("tasks.intro")}>
          <TaskList
            slug={slug}
            unit={tenant.distanceUnit}
            tasks={tasks.map((task) => ({
              id: task.id,
              name: taskName(t, task),
              builtIn: task.code !== null,
              position: task.position,
              archived: task.archived,
            }))}
          />
          <p className="mt-5 border-t pt-4 text-sm">
            {t("whereSchedules")}{" "}
            <Link
              href={`/${slug}/products`}
              className="font-medium underline underline-offset-4"
            >
              {t("toProducts")}
            </Link>
          </p>
        </Panel>
        <Panel title={t("warnings.title")} intro={t("warnings.intro")}>
          <WarningsForm
            slug={slug}
            unit={tenant.distanceUnit}
            savedKm={warnings.service_warn_km}
            shown={{
              km: kmText(warnings.service_warn_km, tenant.distanceUnit),
              days: String(warnings.service_warn_days),
            }}
          />
        </Panel>
      </div>
    </>
  );
}
