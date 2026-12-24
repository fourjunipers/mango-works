import type { NextRequest } from "next/server";
import { getTranslations } from "next-intl/server";
import { requireReports } from "@/lib/report-access";
import { parseReportQuery, queryParams } from "@/lib/report-query";
import { salesFilters } from "@/lib/report-view";
import { exportSales, salesCsv } from "@/lib/sales-csv";
import { resolvePeriod } from "@/lib/sales-period";

const noStore = { "Cache-Control": "no-store" };
const refuse = (reason: string, status: number) =>
  Response.json({ reason }, { status, headers: noStore });

/** The headings, in the file's order (lib/sales-csv.ts). */
const columns = [
  "date",
  "time",
  "zone",
  "place",
  "order",
  "line",
  "method",
  "sales",
  "deposits",
  "credit",
  "tax",
  "vat",
  "beforeVat",
  "currency",
  "who",
  "entered",
] as const;

/**
 * The CSV of the Sales page (sales plan, section 4). It takes the two dates
 * the page showed, never "today": a file asked for at midnight is still of
 * the day on the screen. Whole, or refused with the reason.
 */
export async function GET(
  request: NextRequest,
  { params }: RouteContext<"/[tenant]/reports/sales/export">,
) {
  const { tenant: slug } = await params;
  const { db, tenantId } = await requireReports(slug);
  const query = parseReportQuery(
    queryParams(new URL(request.url).searchParams),
  );
  if (query.problem || query.period !== "own") return refuse("invalid", 400);
  const period = resolvePeriod("own", query.to, query);
  if ("problem" in period) return refuse("invalid", 400);

  const file = await exportSales(db, tenantId, salesFilters(period, query));
  if (file.kind === "changed") return refuse("changed", 409);
  if (file.kind === "invalid") return refuse("invalid", 400);
  if (file.kind === "not_allowed" || file.kind === "not_found")
    return refuse(file.kind, 404);
  if (file.kind !== "ready") return refuse("failed", 503);

  const t = await getTranslations("Reports");
  const tOrder = await getTranslations("OrderPage");
  const tTeam = await getTranslations("Team");
  const tStaff = await getTranslations("StaffCharges");
  const body = new TextEncoder().encode(
    salesCsv(file.rows, file.currency, {
      columns: columns.map((column) => t(`csv.columns.${column}`)),
      line: (line) => t(`line.${line}`),
      method: (method) => t(`method.${method}`),
      extra: tOrder("chargeName.staff_charge"),
      reason: (reason) => tStaff(`reason.${reason}`),
      noName: tTeam("noName"),
    }),
  );
  const some = query.place || query.method || query.who ? "-filtered" : "";
  return new Response(body, {
    headers: {
      ...noStore,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="sales-${period.from}-to-${period.to}${some}.csv"`,
      "X-Report-Bytes": String(body.byteLength),
      "X-Report-Rows": String(file.rows.length),
    },
  });
}
