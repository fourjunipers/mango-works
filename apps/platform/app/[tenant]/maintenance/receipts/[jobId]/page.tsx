import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { atMostOne } from "@mango/db/rows";
import { createClient } from "@mango/db/platform-server";
import { Panel } from "@/components/action-form";
import { Receipts } from "@/components/files/receipts";
import { PageHeader } from "@/components/page";
import { requireTab } from "@/lib/access";
import { filesConfig } from "@/lib/files/config";
import { recordFiles } from "@/lib/files/delete";
import { memberDb } from "@/lib/files/requests";
import { driveStatus } from "@/lib/files/storage-page";
import { getMemberNames } from "@/lib/fleet-data";
import { formatInstant } from "@/lib/shop-time";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Files.receipts");
  return { title: t("pageTitle") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The receipts of one maintenance job (file storage part 3). A page of its
 * own until the job form is there (fleet care 6 and 7), which will show the
 * same field. Who gets in is the database's rule, the one of "job costs":
 * owner, manager and mechanic, and staff when the shop lets staff see job
 * costs; nobody while the shop does not track costs. Anybody else, and
 * everybody while file storage is off: "Page not found".
 */
export default async function JobReceiptsPage({ params }: PageProps<"/[tenant]/maintenance/receipts/[jobId]">) {
  const { tenant: slug, jobId } = await params;
  const { membership } = await requireTab(slug, "maintenance");
  if (!filesConfig() || !UUID.test(jobId)) notFound();
  const { tenant, role } = membership;
  const db = await memberDb();
  const supabase = await createClient();
  const [t, locale, listed, status, job, names] = await Promise.all([
    getTranslations("Files.receipts"),
    getLocale(),
    recordFiles(db, tenant.id, "maintenance_job", jobId),
    driveStatus(db, tenant.id),
    atMostOne(supabase.from("maintenance_jobs").select("id, opened_at").eq("tenant_id", tenant.id).eq("id", jobId)),
    getMemberNames(tenant.id),
  ]);
  if (!listed.ok || job.error) notFound();
  const found = job.data;
  if (!found) notFound();
  const when = (instant: string) => formatInstant(new Date(instant), tenant.timezone, locale);
  const connected = status.ok && (status.full ? status.state === "connected" : status.connected);

  return (
    <>
      <PageHeader title={t("pageTitle")} intro={t("job", { date: when(found.opened_at) })} />
      <div className="max-w-3xl">
        <Panel title={t("title")} intro={t("intro")}>
          <Receipts
            slug={slug}
            jobId={jobId}
            canDelete={listed.canDelete}
            connected={connected}
            mayConnect={role === "owner"}
            files={listed.files.map((file) => ({
              id: file.id,
              state: file.state,
              problem: file.problem,
              added: when(file.createdAt),
              by: names.get(file.createdBy) ?? null,
            }))}
          />
        </Panel>
      </div>
    </>
  );
}
