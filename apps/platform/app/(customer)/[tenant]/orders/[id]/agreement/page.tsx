import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { StaffAgreementPage } from "@/components/agreement/staff-wrapper";
import { languages, type Language } from "@/lib/agreement/form";
import { readOffer } from "@/lib/agreement/order-data";
import { pageMessages } from "@/lib/agreement/page-messages";
import { agreementPaths } from "@/lib/agreement/signed";
import { words } from "@/lib/agreement/words/v2";
import { countryChoices } from "@/lib/customer-choices";
import { requireMembership } from "@/lib/session";

type Props = PageProps<"/[tenant]/orders/[id]/agreement">;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { tenant: slug, id } = await params;
  const { membership } = await requireMembership(slug);
  const read = await readOffer(membership.tenant.id, id);
  // The language of the terms, as all of the page.
  return {
    title: read.ok ? words[read.offer.terms.language].title : (await getTranslations("Agreements"))("title"),
  };
}

/**
 * Give to customer: the page a customer reads, fills in and signs on the
 * shop's device. It lies in a [tenant] folder of its own, because the
 * other one's layout draws the menu. Reading it stores nothing.
 */
export default async function GiveAgreementPage({ params }: Props) {
  const { tenant: slug, id } = await params;
  const { membership } = await requireMembership(slug);
  const read = await readOffer(membership.tenant.id, id);
  if (!read.ok) return <Refused reason={read.reason} back={agreementPaths(slug, id).order} />;

  const { offer, customer } = read;
  const written = languages.filter((one) => offer.terms.texts[one]);
  // New terms can come in a language these lack, so both are sent along.
  const each = async <T,>(make: (language: Language) => T | Promise<T>) =>
    Object.fromEntries(await Promise.all(languages.map(async (one) => [one, await make(one)] as const)));
  return (
    <StaffAgreementPage
      // Another order's page, or this one read again, starts empty.
      key={`${id}-${written.join()}`}
      slug={slug}
      orderId={id.toLowerCase()}
      pageKey={randomUUID()}
      offer={offer}
      customer={customer}
      countries={await each((one) => countryChoices(one, customer.nationality ?? ""))}
      messages={await each(pageMessages)}
      nowIso={new Date().toISOString()}
    />
  );
}

/** For the staff, before the device is handed over: in their language, with the way back. */
async function Refused({ reason, back }: { reason: string; back: string }) {
  const t = await getTranslations("Agreements");
  const words =
    reason === "not_allowed"
      ? t("notAllowed")
      : reason === "no_customer"
        ? t("noCustomer")
        : reason === "failed"
          ? t("unread")
          : reason === "order_canceled" || reason === "customer_deleted" || reason === "hold_expired"
            ? t(`refused.${reason}`)
            : t("refused.other");
  return (
    <main className="mx-auto max-w-[720px] px-4 py-8">
      <p role="alert" data-testid="agreement-refused" className="rounded-lg bg-destructive/10 px-3 py-2.5 text-destructive">
        {words}
      </p>
      <Link href={back} className="mt-4 inline-flex min-h-11 items-center underline underline-offset-4">
        {t("toOrder")}
      </Link>
    </main>
  );
}
