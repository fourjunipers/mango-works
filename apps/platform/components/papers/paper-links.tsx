"use client";

import { useTranslations } from "next-intl";
import { FileText, Printer } from "lucide-react";

const link =
  "inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium underline underline-offset-4 hover:bg-muted";

export const paperHref = (slug: string, id: string, print = false) =>
  `/${slug}/papers/${id}/pdf${print ? "?print=1" : ""}`;

/**
 * Two quick clicks open one tab: the second would lie over the first with a
 * COPY, and the original underneath.
 */
export const oneTab = (e: { detail: number; preventDefault: () => void }) => {
  if (e.detail > 1) e.preventDefault();
};

/**
 * Show and Print. Both open the paper in a new tab, so the page stays where
 * it was; Print's asks the browser to print it at once. A browser that
 * doesn't (most phones) shows the paper, to be printed or shared from there.
 */
export function PaperLinks({ slug, id, code }: { slug: string; id: string; code: string }) {
  const t = useTranslations("Papers");
  return (
    <span className="inline-flex shrink-0 gap-1">
      <a
        className={link}
        href={paperHref(slug, id)}
        target="_blank"
        rel="noopener"
        aria-label={`${t("showOf", { code })} (${t("newTab")})`}
      >
        <FileText aria-hidden className="size-4" />
        {t("show")}
      </a>{" "}
      <a
        className={link}
        href={paperHref(slug, id, true)}
        target="_blank"
        rel="noopener"
        onClick={oneTab}
        aria-label={`${t("printOf", { code })} (${t("newTab")})`}
      >
        <Printer aria-hidden className="size-4" />
        {t("print")}
      </a>
    </span>
  );
}
