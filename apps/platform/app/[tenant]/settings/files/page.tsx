import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { Panel } from "@/components/action-form";
import { PageHeader } from "@/components/page";
import { requireArea } from "@/lib/access";
import { filesConfig } from "@/lib/files/config";
import { filesStillToDelete } from "@/lib/files/delete";
import { ROOT_FOLDER_NAME } from "@/lib/files/drive-check";
import { memberDb } from "@/lib/files/requests";
import { driveStatus, filesWithoutRecord } from "@/lib/files/storage-page";
import { formatInstant } from "@/lib/shop-time";
import { cn } from "@/lib/utils";
import { CheckNow, ConnectDrive, DisconnectDrive, NoRecordActions, SayGone } from "./storage-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Files");
  return { title: t("title") };
}

/** The words the return from Google may bring back (?files=...): one of ours, or nothing. */
const RETURNED = ["connected", "cancelled", "other_account", "no_drive_access", "no_answer", "state_expired"] as const;
const DISCONNECT_REASONS = ["owner", "revoked", "blocked_by_admin"] as const;
const REASONS = ["by_hand", "checks_failed", "record_gone", "customer_deleted", "top_folder_changed"] as const;
const PROBLEMS = ["no_drive", "no_answer", "refused", "folder_unreadable", "just_sent", "top_folder_gone"] as const;
const TYPES = ["passport", "driving_licence", "idp", "visa", "other", "receipt"] as const;
const oneOf = <T extends string>(list: readonly T[], value: unknown): T | null =>
  list.find((word) => word === value) ?? null;

/**
 * Settings › File storage (file storage part 3; the building plan, sections
 * 3 and 4). Owners and managers see the state in plain words, "Check now",
 * "Still to delete" with "I deleted it in Drive myself", and the files of
 * deleted jobs and vehicles. Only the owner connects and disconnects. With a
 * setting missing there is no such page.
 */
export default async function FilesSettingsPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/settings/files">) {
  const [{ tenant: slug }, query] = await Promise.all([params, searchParams]);
  const { membership } = await requireArea(slug, "settings");
  if (!filesConfig()) notFound();
  const { tenant, role } = membership;
  const db = await memberDb();
  const [t, locale, status, toDelete, noRecord] = await Promise.all([
    getTranslations("Files"),
    getLocale(),
    driveStatus(db, tenant.id),
    filesStillToDelete(db, tenant.id),
    filesWithoutRecord(db, tenant.id),
  ]);
  if (!status.ok || !status.full) notFound();
  const owner = role === "owner";
  const when = (instant: string | null) => (instant ? formatInstant(new Date(instant), tenant.timezone, locale) : "");
  const returned = oneOf(RETURNED, query.files) ?? (typeof query.files === "string" ? "failed" : null);
  const connected = status.state === "connected";
  const disconnectReason = oneOf(DISCONNECT_REASONS, status.disconnectedReason);
  const typeWords = (type: string) => t(`type.${oneOf(TYPES, type) ?? "other"}`);

  return (
    <>
      <PageHeader title={t("title")} intro={t("intro")} />
      <div className="max-w-3xl space-y-6">
        {returned && (
          <p
            role={returned === "connected" ? "status" : "alert"}
            className={cn(
              "rounded-lg border p-4 text-sm",
              returned === "connected" ? "bg-card" : "border-destructive/40 bg-destructive/5",
            )}
          >
            {t(`returned.${returned}`)}
          </p>
        )}

        <Panel title={t("drive.title")}>
          <div className="space-y-3">
            {status.state === "none" && (
              <>
                <p className="text-lg font-medium">{t("drive.none")}</p>
                <p className="text-sm text-muted-foreground">{t("drive.noneHelp")}</p>
              </>
            )}
            {status.state !== "none" && (
              <p>
                <span className="block text-sm text-muted-foreground">
                  {t(connected ? "drive.connectedTo" : "drive.filesIn")}
                </span>
                <span className="block text-xl font-semibold break-all">{status.accountEmail}</span>
              </p>
            )}
            {connected && (
              <p className="text-sm text-muted-foreground">
                {t("drive.since", { date: when(status.connectedAt) })}{" "}
                {status.checkedAt ? t("drive.checked", { date: when(status.checkedAt) }) : t("drive.notChecked")}
              </p>
            )}
            {connected && status.problem === "full" && (
              <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
                {t("drive.full")}
              </p>
            )}
            {status.state === "disconnected" && (
              <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
                {t(`drive.disconnected.${disconnectReason ?? "owner"}`, { date: when(status.disconnectedAt) })}
              </p>
            )}
            {!connected && status.filesExist && status.accountEmail && (
              <p className="text-sm">{t("drive.sameAccount", { email: status.accountEmail })}</p>
            )}
            {!connected &&
              (owner ? (
                <ConnectDrive slug={slug} again={status.state === "disconnected"} />
              ) : (
                <p className="text-sm text-muted-foreground">{t("drive.ownerOnly")}</p>
              ))}
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              <li>{t("drive.yours")}</li>
              <li>{t("drive.logged")}</li>
            </ul>
          </div>
        </Panel>

        {connected && (
          <Panel title={t("check.title")} intro={t("check.intro")}>
            <CheckNow slug={slug} />
          </Panel>
        )}

        {noRecord.ok && noRecord.files.length > 0 && (
          <Panel title={t("noRecord.title")} intro={t("noRecord.intro")}>
            <ul className="divide-y">
              {noRecord.files.map((file) => (
                <li key={file.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                  <p className="text-sm">
                    {t("noRecord.row", {
                      type: typeWords(file.fileType),
                      added: when(file.createdAt),
                      gone: when(file.recordGoneAt),
                    })}
                  </p>
                  <NoRecordActions slug={slug} fileId={file.id} canOpen={connected} />
                </li>
              ))}
            </ul>
          </Panel>
        )}

        <Panel title={t("toDelete.title")} intro={t("toDelete.intro")}>
          {!toDelete.ok || toDelete.files.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("toDelete.none")}</p>
          ) : (
            <ul className="divide-y">
              {toDelete.files.map((file) => {
                const problem = oneOf(PROBLEMS, file.problem);
                return (
                  <li key={file.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                    <p className="font-medium">{typeWords(file.fileType)}</p>
                    <p className="text-sm text-muted-foreground">
                      {t("toDelete.marked", { date: when(file.deletedAt) })}{" "}
                      {t(`toDelete.reason.${oneOf(REASONS, file.reason) ?? "by_hand"}`)}
                    </p>
                    <p className={cn("text-sm", problem === "top_folder_gone" && "rounded-md border border-destructive/40 bg-destructive/5 p-3")}>
                      {t(`toDelete.problem.${problem ?? "waiting"}`, { folder: ROOT_FOLDER_NAME })}
                    </p>
                    <SayGone slug={slug} fileId={file.id} />
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        {owner && connected && (
          <Panel title={t("disconnect.title")}>
            <p className="text-sm font-medium">{t("disconnect.before")}</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
              <li>{t("disconnect.stops1")}</li>
              <li>{t("disconnect.stops2")}</li>
              <li>{t("disconnect.stays1")}</li>
              <li>{t("disconnect.stays2")}</li>
              <li>{t("disconnect.stays3")}</li>
            </ul>
            <div className="mt-4">
              <DisconnectDrive slug={slug} />
            </div>
          </Panel>
        )}
        {!owner && connected && <p className="text-sm text-muted-foreground">{t("drive.ownerOnly")}</p>}
      </div>
    </>
  );
}
