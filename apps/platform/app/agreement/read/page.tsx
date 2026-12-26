import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { LinkAgreementPage } from "@/components/agreement/link-wrapper";
import { languages, type Language } from "@/lib/agreement/form";
import { LINK_PATH } from "@/lib/agreement/link";
import { agreementLinkConfig, keptLink, linkMark, showLink } from "@/lib/agreement/link-data";
import { linkPageMessages } from "@/lib/agreement/page-messages";
import { words } from "@/lib/agreement/words/v2";
import { countryChoices } from "@/lib/customer-choices";

/** Never made at build time: the setting and the cookie are asked on each visit. */
export const dynamic = "force-dynamic";

/** The start page says why a link can't be read. */
async function opened() {
  if (!agreementLinkConfig()) notFound();
  const secret = await keptLink();
  const link = secret && (await showLink(secret));
  if (!link || link.state !== "open") redirect(LINK_PATH);
  return { secret: secret!, offer: link.offer };
}

export async function generateMetadata(): Promise<Metadata> {
  return { title: words[(await opened()).offer.terms.language].title };
}

/**
 * The page that is signed on the shop's device, on the customer's own phone.
 * Its details are empty: whoever has the link would read them.
 */
export default async function ReadAgreementPage() {
  const { secret, offer } = await opened();
  const each = async <T,>(make: (language: Language) => T | Promise<T>) =>
    Object.fromEntries(await Promise.all(languages.map(async (one) => [one, await make(one)] as const)));
  return (
    <LinkAgreementPage
      link={linkMark(secret)}
      pageKey={randomUUID()}
      offer={offer}
      countries={await each((one) => countryChoices(one, ""))}
      messages={await each(linkPageMessages)}
      nowIso={new Date().toISOString()}
    />
  );
}
