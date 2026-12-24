import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { BackLink } from "@/components/back-link";
import { MergeScreen } from "@/components/customer/merge-screen";
import { PageHeader } from "@/components/page";
import type { MergeRead } from "@/lib/customer-merge";
import { readMergePair } from "@/lib/customer-merge-data";
import { isCustomerId, managesCustomers } from "@/lib/customers";
import { requireMembership } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Customers.merge");
  return { title: t("title") };
}

/**
 * Merging two customers who are one person (customer profiles PR 6): owners
 * and managers, from "Possible duplicates" on a profile. The address holds
 * the two ids and nothing else: `id` is the profile the person came from,
 * `other` the possible duplicate.
 */
export default async function MergeCustomersPage({
  params,
}: PageProps<"/[tenant]/customers/[id]/merge/[other]">) {
  const { tenant: slug, id, other } = await params;
  const { membership } = await requireMembership(slug);
  const [t, locale] = await Promise.all([getTranslations("Customers"), getLocale()]);
  let read: MergeRead;
  if (!managesCustomers(membership.role)) read = { ok: false, reason: "not_allowed" };
  else if (!isCustomerId(id) || !isCustomerId(other)) read = { ok: false, reason: "not_found" };
  else if (id.toLowerCase() === other.toLowerCase()) read = { ok: false, reason: "same_customer" };
  else read = await readMergePair(await createClient(), membership.tenant.id, id, other, locale);
  return (
    <>
      <BackLink
        href={read.ok ? `/${slug}/customers/${read.sides[0].id}` : `/${slug}/customers`}
        label={read.ok ? (read.sides[0].shown.full_name ?? t("back")) : t("back")}
      />
      <PageHeader title={t("merge.title")} />
      <MergeScreen slug={slug} read={read} />
    </>
  );
}
