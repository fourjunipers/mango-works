import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { PageHeader } from "@/components/page";
import { requireArea } from "@/lib/access";
import { canPapers } from "@/lib/papers-permissions";
import { readPaperSettings } from "@/lib/papers-settings";
import { PaperDetailsForm } from "./paper-details-form";
import { SwitchPapers } from "./switch-papers";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Settings.papers");
  return { title: t("title") };
}

/**
 * Settings › Papers (documents-and-emails.md §9; part 2.1): the shop's
 * details on its papers, the first numbers, and the switch that nobody can
 * undo. The owner alone; the database refuses everybody else too. No shop
 * can switch papers on before Mango Works opens it (papers_not_open).
 */
export default async function PaperSettingsPage({
  params,
}: PageProps<"/[tenant]/settings/papers">) {
  const { tenant: slug } = await params;
  const { membership } = await requireArea(slug, "settings");
  if (!canPapers(membership.role, "settings")) notFound();
  const { tenant } = membership;
  const [t, locale, read] = await Promise.all([
    getTranslations("Settings.papers"),
    getLocale(),
    readPaperSettings(await createClient(), tenant.id),
  ]);
  const settings = read.kind === "ready" ? read.data : null;
  return (
    <>
      <PageHeader title={t("title")} intro={t("intro")} />
      <div className="max-w-3xl space-y-8">
        {!settings ? (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            {t("unread")}
          </p>
        ) : (
          <>
            {settings.on && (
              <div data-testid="papers-on" className="rounded-lg border bg-leaf-soft p-3 text-sm">
                <p>
                  {t("on", {
                    date: new Intl.DateTimeFormat(locale, {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: tenant.timezone,
                    }).format(new Date(settings.on)),
                  })}
                </p>
                <Link href={`/${slug}/papers`} className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">
                  {t("toList")}
                </Link>
              </div>
            )}
            <PaperDetailsForm slug={slug} settings={settings} />
            {!settings.on && (
              // Other details saved: the sample is to be looked at again.
              <SwitchPapers key={settings.version} slug={slug} settings={settings} />
            )}
          </>
        )}
      </div>
    </>
  );
}
