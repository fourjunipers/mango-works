import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Panel } from "@/components/action-form";
import { getScheduleRows, getServiceTasks, getWarnings } from "@/lib/care-data";
import { taskName } from "@/lib/care-words";
import type { TenantSummary } from "@/lib/session";
import { ScheduleEditor } from "./schedule-editor";

/**
 * A vehicle product's Service schedule tab (docs/phase-1b-plan.md §2.4):
 * owners and managers; the page draws it for nobody else.
 */
export async function ScheduleTab({
  slug,
  tenant,
  productId,
}: {
  slug: string;
  tenant: TenantSummary;
  productId: string;
}) {
  const [t, tasks, rows, warnings] = await Promise.all([
    getTranslations("FleetCare"),
    getServiceTasks(tenant.id),
    getScheduleRows(tenant.id, { product_id: productId }),
    getWarnings(tenant.id),
  ]);
  const inUse = tasks.filter((task) => !task.archived);
  return (
    <Panel intro={`${t("schedule.intro")} ${t("schedule.restart")}`} className="max-w-3xl">
      {inUse.length === 0 ? (
        <p className="text-sm">
          <Link
            href={`/${slug}/settings/fleet-care`}
            className="font-medium underline underline-offset-4"
          >
            {t("schedule.noTasks")}
          </Link>
        </p>
      ) : (
        <ScheduleEditor
          slug={slug}
          productId={productId}
          tasks={inUse.map((task) => ({ id: task.id, name: taskName(t, task) }))}
          rows={rows}
          unit={tenant.distanceUnit}
          warnings={{
            km: warnings.service_warn_km,
            days: warnings.service_warn_days,
          }}
        />
      )}
    </Panel>
  );
}
