import { redirect } from "next/navigation";
import { requireReports } from "@/lib/report-access";

/** Reports opens on Sales. */
export default async function ReportsPage({
  params,
}: PageProps<"/[tenant]/reports">) {
  const { tenant: slug } = await params;
  await requireReports(slug);
  redirect(`/${slug}/reports/sales`);
}
