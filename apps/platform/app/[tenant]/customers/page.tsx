import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Plus } from "lucide-react";
import { createClient } from "@mango/db/platform-server";
import { CustomersClosed } from "@/components/customer/closed";
import { PageHeader } from "@/components/page";
import { buttonVariants } from "@/components/ui/button";
import { canSeeCustomers, noQuery } from "@/lib/customers";
import { readCustomerList } from "@/lib/customers-data";
import { requireMembership } from "@/lib/session";
import { CustomerList } from "./customer-list";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Customers");
  return { title: t("title") };
}

/**
 * Customers (customer profiles, plan 1.2): owners, managers and staff. A
 * mechanic or driver who opens the address is told it is not theirs, and
 * nothing is read. A database without the customer functions yet says that
 * the page is not available yet.
 */
export default async function CustomersPage({ params }: PageProps<"/[tenant]/customers">) {
  const { tenant: slug } = await params;
  const { membership } = await requireMembership(slug);
  const [t, locale] = await Promise.all([getTranslations("Customers"), getLocale()]);
  const answer = canSeeCustomers(membership.role)
    ? await readCustomerList(await createClient(), membership.tenant.id, noQuery, null, locale)
    : ({ ok: false, reason: "not_allowed" } as const);
  return (
    <>
      <PageHeader
        title={t("title")}
        actions={
          answer.ok && (
            <Link
              href={`/${slug}/customers/new`}
              className={buttonVariants({ className: "h-11 px-4" })}
            >
              <Plus aria-hidden />
              {t("add")}
            </Link>
          )
        }
      />
      {answer.ok ? (
        <CustomerList slug={slug} first={answer} />
      ) : (
        <CustomersClosed reason={answer.reason} />
      )}
    </>
  );
}
