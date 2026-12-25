"use client";

import { useTranslations } from "next-intl";
import { FileText, Printer } from "lucide-react";

const link =
  "inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium underline underline-offset-4 hover:bg-muted";

const pdf = (slug: string, orderId: string, which: string) =>
  `/${slug}/orders/${orderId}/agreement/${which}/pdf`;

/**
 * "Show PDF" of a signed agreement, for the card on the order. It opens in a
 * new tab, so the order stays where it was; from there it is printed, saved
 * or shared.
 */
export function ShowAgreementPdf({
  slug,
  orderId,
  agreementId,
}: {
  slug: string;
  orderId: string;
  agreementId: string;
}) {
  const t = useTranslations("AgreementPdf");
  return (
    <a
      className={link}
      href={pdf(slug, orderId, agreementId)}
      target="_blank"
      rel="noopener"
      aria-label={`${t("show")} (${t("newTab")})`}
    >
      <FileText aria-hidden className="size-4 shrink-0" />
      {t("show")}
    </a>
  );
}

/**
 * "Print, to sign by hand", for an order that nobody signed yet: one link
 * for each language the shop's terms are in (`terms.texts` of the offer).
 */
export function PrintToSign({
  slug,
  orderId,
  languages,
}: {
  slug: string;
  orderId: string;
  languages: ("en" | "th")[];
}) {
  const t = useTranslations("AgreementPdf");
  if (languages.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {languages.map((language) => {
        const words =
          languages.length > 1
            ? t("toSignIn", { language: t(language) })
            : t("toSign");
        return (
          <a
            key={language}
            className={link}
            href={`${pdf(slug, orderId, "to-sign")}?language=${language}`}
            target="_blank"
            rel="noopener"
            aria-label={`${words} (${t("newTab")})`}
          >
            <Printer aria-hidden className="size-4 shrink-0" />
            {words}
          </a>
        );
      })}
    </span>
  );
}
