import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { BackLink } from "@/components/back-link";
import { DeleteScreen } from "@/components/customer/delete-screen";
import { PageHeader } from "@/components/page";
import type { DeleteRead } from "@/lib/customer-delete";
import { readDeleteCustomer } from "@/lib/customer-delete-data";
import { missingTaxPapers } from "@/lib/papers-data";
import { deletesCustomers, isCustomerId } from "@/lib/customers";
import { requireMembership } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Customers.delete");
  return { title: t("title") };
}

/**
 * Deleting a customer (customer profiles PR 7): owners only, from the bottom
 * of a profile. The address holds the customer's id and nothing else.
 */
export default async function DeleteCustomerPage({
  params,
}: PageProps<"/[tenant]/customers/[id]/delete">) {
  const { tenant: slug, id } = await params;
  const { membership } = await requireMembership(slug);
  const t = await getTranslations("Customers");
  let read: DeleteRead;
  if (!deletesCustomers(membership.role)) read = { ok: false, reason: "not_allowed" };
  else if (!isCustomerId(id)) read = { ok: false, reason: "not_found" };
  else read = await readDeleteCustomer(await createClient(), membership.tenant.id, id);
  // Asked for only when there is a customer to delete; it stops nothing.
  const papers = read.ok
    ? await missingTaxPapers(await createClient(), membership.tenant.id, read.customer.id)
    : null;
  return (
    <>
      <BackLink
        href={read.ok ? `/${slug}/customers/${read.customer.id}` : `/${slug}/customers`}
        label={read.ok ? read.customer.name : t("back")}
      />
      <PageHeader title={t("delete.title")} />
      <DeleteScreen slug={slug} read={read} papers={papers} />
    </>
  );
}
