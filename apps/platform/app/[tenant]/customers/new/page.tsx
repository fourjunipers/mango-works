import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { BackLink } from "@/components/back-link";
import { CustomersClosed } from "@/components/customer/closed";
import { CustomerForm } from "@/components/customer/customer-form";
import { PageHeader } from "@/components/page";
import { countryChoices, languageChoices } from "@/lib/customer-choices";
import { canSeeCustomers, emptyCustomer } from "@/lib/customers";
import { customersReady } from "@/lib/customers-data";
import { photoField } from "@/lib/files/customer-photos";
import { requireMembership } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Customers.form");
  return { title: t("addTitle") };
}

/** Adding a customer: owners, managers and staff. */
export default async function NewCustomerPage({
  params,
}: PageProps<"/[tenant]/customers/new">) {
  const { tenant: slug } = await params;
  const { membership } = await requireMembership(slug);
  const [t, locale] = await Promise.all([getTranslations("Customers"), getLocale()]);
  const ready = canSeeCustomers(membership.role)
    ? await customersReady(membership.tenant.id)
    : ({ ok: false, reason: "not_allowed" } as const);
  const photos = ready === true ? await photoField(membership) : null;
  return (
    <>
      <BackLink href={`/${slug}/customers`} label={t("back")} />
      <PageHeader title={t("form.addTitle")} />
      {ready === true ? (
        <CustomerForm
          slug={slug}
          // The passport number shows with the photos: file storage is on.
          initial={photos ? { ...emptyCustomer, passport_number: "" } : emptyCustomer}
          countries={countryChoices(locale, "")}
          languages={languageChoices(locale, "")}
          photos={photos}
        />
      ) : (
        <CustomersClosed reason={ready.reason} />
      )}
    </>
  );
}
