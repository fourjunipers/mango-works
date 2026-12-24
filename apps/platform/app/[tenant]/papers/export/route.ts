import type { NextRequest } from "next/server";
import { getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { exportPapers, papersCsv } from "@/lib/papers-csv";
import { canPapers } from "@/lib/papers-permissions";
import { parsePapersQuery } from "@/lib/papers-query";
import { requireMembership } from "@/lib/session";

const noStore = { "Cache-Control": "private, no-store" };
const refuse = (reason: string, status: number) =>
  Response.json({ reason }, { status, headers: noStore });

/** The headings, in the file's order (lib/papers-csv.ts). */
const columns = [
  "date",
  "number",
  "kind",
  "customer",
  "order",
  "sales",
  "beforeVat",
  "vat",
  "deposits",
  "currency",
  "corrects",
  "status",
] as const;

/** The bookkeeper's CSV of the Papers page: whole, or refused. */
export async function GET(
  request: NextRequest,
  { params }: RouteContext<"/[tenant]/papers/export">,
) {
  const { tenant: slug } = await params;
  const { membership } = await requireMembership(slug);
  if (!canPapers(membership.role, "list")) return refuse("not_allowed", 404);
  const { kind, from, to } = parsePapersQuery(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  const file = await exportPapers(await createClient(), membership.tenant.id, {
    ...(kind ? { kind } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  });
  if (file.kind !== "ready")
    return refuse(file.kind, file.kind === "failed" ? 503 : 404);

  const t = await getTranslations("Papers");
  const body = new TextEncoder().encode(
    papersCsv(file.data, {
      columns: columns.map((column) => t(`csv.${column}`)),
      kind: (code) => t(`kind.${code}`),
      walkIn: t("list.walkIn"),
      issued: t("csv.issued"),
      canceled: t("list.canceled"),
    }),
  );
  const name = ["papers", kind, from && `from-${from}`, to && `to-${to}`].filter(Boolean).join("-");
  return new Response(body, {
    headers: {
      ...noStore,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}.csv"`,
      "X-Report-Bytes": String(body.byteLength),
      "X-Report-Rows": String(file.data.length),
    },
  });
}
