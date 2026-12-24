import "server-only";
import { notFound } from "next/navigation";
import { createClient } from "@mango/db/platform-server";
import { memberName } from "./member-name";
import { canReport } from "./report-permissions";
import type { ReportPlace } from "./report-view";
import { asReportDb } from "./sales-data";
import { requireMembership } from "./session";

/**
 * The reports' door (sales plan, section 6). Every page, the list's next
 * rows and the CSV's address come through here before they read anything.
 * Anyone but an owner or a manager is told the page does not exist, as
 * someone from another shop is. The database refuses the reads by itself.
 */
export async function requireReports(slug: string) {
  const { membership } = await requireMembership(slug);
  if (!canReport(membership.role)) notFound();
  const { tenant } = membership;
  return {
    tenantId: tenant.id,
    slug: tenant.slug,
    currency: tenant.currency,
    /** The default location's zone. */
    timezone: tenant.timezone,
    db: asReportDb(await createClient()),
  };
}

/** The shop's locations, the default first. Null: they could not be read. */
export async function getReportPlaces(
  tenantId: string,
): Promise<ReportPlace[] | null> {
  const db = await createClient();
  const { data, error } = await db
    .from("locations")
    .select("id, name, timezone, is_default")
    .eq("tenant_id", tenantId)
    .order("is_default", { ascending: false })
    .order("name");
  if (error) {
    console.error("report read failed", "locations", error.code);
    return null;
  }
  return data.map(({ id, name, timezone }) => ({ id, name, timezone }));
}

/** The team, for the filter by person. Null: it could not be read. */
export async function getReportPeople(
  tenantId: string,
): Promise<{ id: string; name: string }[] | null> {
  const db = await createClient();
  const { data, error } = await db.rpc("tenant_members", {
    p_tenant_id: tenantId,
  });
  if (error) {
    console.error("report read failed", "tenant_members", error.code);
    return null;
  }
  return data
    .map((m) => ({ id: m.user_id, name: memberName(m) ?? "" }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
