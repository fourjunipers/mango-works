import { requireAdmin } from "@/lib/auth/session";
import { newestRecords } from "@/lib/admin-record";
import { createAdminClient } from "@mango/db/admin";
import { formatBangkok } from "@mango/core/time";

/** Each action of app/admin/actions.ts in words; a new one shows its name. */
const ACTIONS: Record<string, string> = {
  approveShop: "Approved a shop",
  returnShop: "Returned a shop with notes",
  setShopSuspended: "Suspended a shop or made it live",
  setBoost: "Set the boost level",
  clearFlags: "Marked a shop's edits as reviewed",
  deleteShop: "Deleted a shop",
  saveCatalogEntry: "Saved a catalog entry",
  reviewCatalogRequest: "Reviewed a catalog request",
  saveRankingWeights: "Saved the ranking weights",
  saveStation: "Saved a station",
  setStationActive: "Switched a station on or off",
};
const OUTCOMES = { done: "Done", failed: "Failed" } as const;

/** What admins changed here (lib/admin-record.ts). English only, as all of Admin. */
export default async function RecordPage() {
  await requireAdmin();
  const records = await newestRecords(createAdminClient());
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">Record</h1>
        <p className="text-muted-foreground">
          The newest 100 things an admin did here, in Bangkok time. Nobody can
          change or delete a line.
        </p>
      </div>
      {records.length === 0 ? (
        <p>Nothing yet.</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card shadow-sm">
          {records.map((r) => (
            <li
              key={r.id}
              className="grid gap-1 p-4 md:grid-cols-[11rem_minmax(0,1fr)_14rem_6rem] md:gap-4"
            >
              <time dateTime={r.at} className="text-sm text-muted-foreground">
                {formatBangkok(r.at)}
              </time>
              <div className="min-w-0 break-words">
                <p className="font-medium">{ACTIONS[r.action] ?? r.action}</p>
                <p className="text-sm text-muted-foreground">
                  {r.subject}
                  {r.subjectId ? ` ${r.subjectId}` : ""}
                </p>
                {r.detail && <p className="text-sm">{r.detail}</p>}
              </div>
              <p className="min-w-0 text-sm break-words">{r.who}</p>
              <p
                className={`text-sm font-medium ${r.outcome === "done" ? "" : "text-destructive"}`}
              >
                {r.outcome ? OUTCOMES[r.outcome] : "Not known"}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
