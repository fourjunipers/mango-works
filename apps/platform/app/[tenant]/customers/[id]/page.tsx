import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { BackLink } from "@/components/back-link";
import { ArchiveButton } from "@/components/customer/archive-button";
import { CustomersClosed } from "@/components/customer/closed";
import { CustomerOrders } from "@/components/customer/customer-orders";
import { FlagActions, FlagNotice } from "@/components/customer/flag-card";
import {
  ChangesCard,
  ContactCard,
  PossibleDuplicatesCard,
  TotalsCards,
} from "@/components/customer/profile-cards";
import { RecordFiles } from "@/components/files/record-files";
import { Chip, OrderCard } from "@/components/order/bits";
import { buttonVariants } from "@/components/ui/button";
import { nameOf } from "@/lib/customer-choices";
import { customerHistory, ordersMovedFrom } from "@/lib/customer-history";
import { customerForPage } from "@/lib/customer-page";
import { deletesCustomers, managesCustomers } from "@/lib/customers";
import {
  readCustomerAudit,
  readCustomerOrders,
  readDuplicates,
} from "@/lib/customers-data";
import { customerPhotoList } from "@/lib/files/customer-photos";
import { getMemberNames } from "@/lib/fleet-data";
import { cn } from "@/lib/utils";

// The person's name is not put in the page's title: titles are kept in the
// browser's history.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OrderPage.customer");
  return { title: t("title") };
}

/**
 * One customer (customer profiles, plan 1.3): contact, notes, tags, "Do not
 * rent", totals by currency as the database answers them, and the orders.
 * Owners and managers also set the flag and see the possible duplicates and
 * the changes.
 */
export default async function CustomerPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/customers/[id]">) {
  const [{ tenant: slug, id }, { merged }] = await Promise.all([params, searchParams]);
  const { membership, read } = await customerForPage(slug, id);
  const [t, locale] = await Promise.all([
    getTranslations("Customers"),
    getLocale(),
  ]);
  const tPhotos = await getTranslations("Files.photos");
  const back = <BackLink href={`/${slug}/customers`} label={t("back")} />;
  if (!read.ok)
    return (
      <>
        {back}
        <CustomersClosed reason={read.reason} />
      </>
    );
  const { customer, flag } = read;
  const { tenant, role } = membership;
  const manages = managesCustomers(role);
  const db = await createClient();
  const [orders, duplicates, audit, members, photos] = await Promise.all([
    readCustomerOrders(db, tenant.id, customer.id, null),
    manages
      ? readDuplicates(db, tenant.id, {
          id: customer.id,
          full_name: customer.full_name,
          ...(customer.phone ? { phone: customer.phone } : {}),
          ...(customer.email ? { email: customer.email } : {}),
        })
      : null,
    manages ? readCustomerAudit(tenant.id, customer.id) : null,
    manages ? getMemberNames(tenant.id) : null,
    customerPhotoList(membership, customer.id),
  ]);
  const archived = customer.archived_at !== null;
  // After a merge the address names the customer who was merged away; what is
  // said comes from the merge's own audit row, never from the address.
  const moved = typeof merged === "string" && audit ? ordersMovedFrom(audit, merged) : null;

  return (
    <>
      {back}
      {moved !== null && (
        <p
          role="status"
          data-testid="customer-merged"
          className="mb-4 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
        >
          {t("merge.moved", { count: moved })}
        </p>
      )}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight break-words">
            {customer.full_name}
          </h1>
          {(flag.do_not_rent || archived || customer.tags.length > 0) && (
            <p className="flex flex-wrap gap-1.5" data-testid="customer-chips">
              {flag.do_not_rent && <Chip tone="bad">{t("doNotRent")}</Chip>}
              {archived && <Chip>{t("archived")}</Chip>}
              {customer.tags.map((tag) => (
                <Chip key={tag} tone="info" className="max-w-full">
                  <span className="truncate">{tag}</span>
                </Chip>
              ))}
            </p>
          )}
          {archived && (
            <p className="text-sm text-muted-foreground">{t("profile.archivedNote")}</p>
          )}
        </div>
        <Link
          href={`/${slug}/customers/${customer.id}/edit`}
          className={cn(buttonVariants({ variant: "outline" }), "h-11 px-4")}
        >
          {t("profile.edit")}
        </Link>
      </div>
      <div className="space-y-3">
        <FlagNotice flag={flag} timeZone={tenant.timezone} />
        <div className="grid gap-3 lg:grid-cols-2">
          <ContactCard
            customer={customer}
            country={nameOf(customer.nationality, "region", locale)}
            language={nameOf(customer.language, "language", locale)}
          />
          <TotalsCards totals={read.totals} completedRentals={read.completed_rentals} />
        </div>
        {photos && (
          <OrderCard title={tPhotos("title")}>
            {photos === "failed" ? (
              <p role="alert" className="text-sm text-destructive">
                {tPhotos("listFailed")}
              </p>
            ) : (
              <RecordFiles
                slug={slug}
                recordKind="customer"
                recordId={customer.id}
                files={photos.files}
                connected={photos.connected}
                mayConnect={photos.mayConnect}
              />
            )}
          </OrderCard>
        )}
        {customer.notes && (
          <OrderCard title={t("field.notes")}>
            <p className="text-sm break-words whitespace-pre-line">{customer.notes}</p>
          </OrderCard>
        )}
        {duplicates && (
          <PossibleDuplicatesCard answer={duplicates} slug={slug} customerId={customer.id} />
        )}
        <OrderCard title={t("profile.history")}>
          {orders.ok ? (
            <CustomerOrders
              slug={slug}
              customerId={customer.id}
              first={orders}
              nowIso={new Date().toISOString()}
              timeZone={tenant.timezone}
            />
          ) : (
            <p role="alert" className="text-sm text-destructive">
              {t("profile.ordersFailed")}
            </p>
          )}
        </OrderCard>
        {manages && (
          <ChangesCard
            lines={audit && customerHistory(audit)}
            names={members ?? new Map()}
            timeZone={tenant.timezone}
          />
        )}
        <div className="flex flex-wrap gap-2">
          {manages && (
            <FlagActions
              slug={slug}
              customerId={customer.id}
              updatedAt={customer.updated_at}
              flag={flag}
            />
          )}
          <ArchiveButton
            slug={slug}
            customerId={customer.id}
            updatedAt={customer.updated_at}
            archived={archived}
          />
          {deletesCustomers(role) && (
            <Link
              href={`/${slug}/customers/${customer.id}/delete`}
              className={cn(buttonVariants({ variant: "ghost" }), "h-11 px-3 text-muted-foreground")}
            >
              {t("delete.title")}
            </Link>
          )}
        </div>
      </div>
    </>
  );
}
