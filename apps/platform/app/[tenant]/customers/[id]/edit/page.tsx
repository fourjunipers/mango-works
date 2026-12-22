import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { BackLink } from "@/components/back-link";
import { CustomersClosed } from "@/components/customer/closed";
import { CustomerForm } from "@/components/customer/customer-form";
import { PageHeader } from "@/components/page";
import { countryChoices, languageChoices } from "@/lib/customer-choices";
import { customerForPage } from "@/lib/customer-page";
import { valuesOf } from "@/lib/customers";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Customers.form");
  return { title: t("editTitle") };
}

/** Editing a customer: owners, managers and staff. */
export default async function EditCustomerPage({
  params,
}: PageProps<"/[tenant]/customers/[id]/edit">) {
  const { tenant: slug, id } = await params;
  const { read } = await customerForPage(slug, id);
  const [t, locale] = await Promise.all([getTranslations("Customers"), getLocale()]);
  if (!read.ok)
    return (
      <>
        <BackLink href={`/${slug}/customers`} label={t("back")} />
        <CustomersClosed reason={read.reason} />
      </>
    );
  const { customer } = read;
  return (
    <>
      <BackLink href={`/${slug}/customers/${customer.id}`} label={customer.full_name} />
      <PageHeader title={t("form.editTitle")} />
      <CustomerForm
        slug={slug}
        customer={{ id: customer.id, updatedAt: customer.updated_at }}
        initial={valuesOf(customer)}
        countries={countryChoices(locale, customer.nationality ?? "")}
        languages={languageChoices(locale, customer.language ?? "")}
      />
    </>
  );
}
