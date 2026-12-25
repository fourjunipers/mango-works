import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Plus } from "lucide-react";
import { createClient } from "@mango/db/platform-server";
import { CustomersClosed } from "@/components/customer/closed";
import { FilesLeft } from "@/components/customer/delete-screen";
import { PageHeader } from "@/components/page";
import { buttonVariants } from "@/components/ui/button";
import { photosOnTheirWay, wasDeleted } from "@/lib/customer-delete-data";
import { filesConfig } from "@/lib/files/config";
import { canSeeCustomers, isCustomerId, noQuery } from "@/lib/customers";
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
export default async function CustomersPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/customers">) {
  const [{ tenant: slug }, { deleted }] = await Promise.all([params, searchParams]);
  const { membership } = await requireMembership(slug);
  const [t, locale] = await Promise.all([getTranslations("Customers"), getLocale()]);
  const answer = canSeeCustomers(membership.role)
    ? await readCustomerList(await createClient(), membership.tenant.id, noQuery, null, locale)
    : ({ ok: false, reason: "not_allowed" } as const);
  // After a delete the address names who it was; that they were deleted is
  // the database's word, never the address's.
  const gone =
    answer.ok &&
    typeof deleted === "string" &&
    isCustomerId(deleted) &&
    (await wasDeleted(await createClient(), membership.tenant.id, deleted));
  const left =
    gone && filesConfig()
      ? await photosOnTheirWay(await createClient(), membership.tenant.id, deleted)
      : 0;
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
      {gone && (
        <div
          role="status"
          data-testid="customer-deleted"
          className="mb-4 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
        >
          <p>{t("delete.done")}</p>
          <FilesLeft slug={slug} count={left} />
        </div>
      )}
      {answer.ok ? (
        <CustomerList slug={slug} first={answer} />
      ) : (
        <CustomersClosed reason={answer.reason} />
      )}
    </>
  );
}
