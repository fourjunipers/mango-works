import type { ReactNode } from "react";
import { PageHeader } from "@/components/page";
import { RefreshButton } from "@/components/refresh-button";
import type { Report, ReportQuery } from "@/lib/report-query";
import { ReportTabs } from "./bits";

/** The top of every report: the three reports, its name, and refresh. */
export function ReportPage({
  slug,
  report,
  query,
  title,
  intro,
  children,
}: {
  slug: string;
  report: Report;
  query: ReportQuery;
  title: string;
  intro?: string;
  children: ReactNode;
}) {
  return (
    <>
      <ReportTabs slug={slug} active={report} query={query} />
      <PageHeader
        title={title}
        intro={intro}
        actions={
          <div className="[&_button]:h-11 print:hidden">
            <RefreshButton />
          </div>
        }
      />
      {/* An email or a place's name may be one long word: it wraps. */}
      <div className="space-y-4 wrap-anywhere">{children}</div>
    </>
  );
}
