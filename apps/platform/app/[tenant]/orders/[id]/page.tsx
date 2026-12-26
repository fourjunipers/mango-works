import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { BackLink } from "@/components/back-link";
import { createClient } from "@mango/db/platform-server";
import { requireTab } from "@/lib/access";
import { readOrderAgreements } from "@/lib/agreement/order-data";
import {
  readCancelNote,
  readOrderHistory,
  readOrderLedger,
  readOrderView,
  readUnitRenewals,
} from "@/lib/order-data";
import { readBookedMailFailed, readCanceledMail } from "@/lib/booking-mail-data";
import { readOrderMails } from "@/lib/order-mail-data";
import { customerCardProfile } from "@/lib/customers-data";
import { readHandoverLines } from "@/lib/handover-checks-data";
import { withLateHours } from "@/lib/late-hours-data";
import { withLinePencils } from "@/lib/line-price-saved";
import { mayCorrectReading, mayUndoPayment } from "@/lib/roles";
import { orderViewFrom } from "@/lib/order-view-read";
import { withStaffCharges } from "@/lib/staff-charges";
import { readArchiveAfterDays, readStaffCharges } from "@/lib/staff-charges-data";
import { orderPapers } from "@/lib/papers-data";
import { depositSourcesOf } from "@/lib/order-page";
import { refundablePayments } from "@/lib/refund-way";
import { withUndone } from "@/lib/undo-payment";
import { readUndoable } from "@/lib/undo-payment-data";
import { readSavedCounts } from "@/lib/saved-counts-data";
import { OrderPaymentLink } from "@/components/payments/order-payment-link";
import { OrderPayments } from "@/components/payments/order-payments";
import { OrderPageClient } from "./order-page-client";

export async function generateMetadata({
  params,
}: PageProps<"/[tenant]/orders/[id]">): Promise<Metadata> {
  const t = await getTranslations("OrderActions.page");
  await params;
  return { title: t("title") };
}

/**
 * The order page (Phase 3 stage 9; docs/phase-3-plan.md §9, §9.1, §9.2):
 * stage 7's order_view through orderViewFrom(), laid out by PR 91's
 * components, with every action through the order functions. Owners,
 * managers and staff; the database answers anyone else not_allowed, which
 * the page says in words.
 */
export default async function OrderPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/orders/[id]">) {
  const { tenant: slug, id } = await params;
  const { membership } = await requireTab(slug, "orders");
  const tenantId = membership.tenant.id;
  const t = await getTranslations("OrderActions");
  const viewed = /^[0-9a-f-]{36}$/i.test(id)
    ? await readOrderView(tenantId, id)
    : ({ ok: false, reason: "not_found" } as const);
  // A late line's hourly part-day, from its stored snapshot (CR4).
  const read = viewed.ok ? await withLateHours(tenantId, viewed) : viewed;
  if (!read.ok) {
    return (
      <>
        <BackLink href={`/${slug}/orders`} label={t("page.back")} />
        <p
          role="alert"
          data-testid="order-refused"
          className="mt-4 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
        >
          {read.reason === "not_allowed"
            ? t("page.notAllowed")
            : t("page.notFound")}
        </p>
      </>
    );
  }
  if (read.order.status === "canceled")
    read.order.cancel_note = await readCancelNote(tenantId, id);
  const now = new Date();
  const order = orderViewFrom(await withLinePencils(tenantId, read, now), now);
  // Tax and insurance of the vehicles still to be handed over, for the
  // pickup dialog's warnings (a warning only, never a block).
  const unitIds = [
    ...new Set(
      order.rentals.flatMap((r) =>
        r.stage === "reserved" && r.unitId ? [r.unitId] : [],
      ),
    ),
  ];
  const customerId = read.customer?.id;
  const [history, rows, renewals, customerProfile, handovers, extra, archiveDays, papers, canceledMail, bookedMailFailed, savedCounts, agreements, mails, undoable] = await Promise.all([
    readOrderHistory(tenantId, id),
    readOrderLedger(tenantId, id),
    readUnitRenewals(tenantId, unitIds),
    customerId ? customerCardProfile(slug, tenantId, customerId) : null,
    readHandoverLines(tenantId, id, membership.role),
    readStaffCharges(tenantId, order),
    read.order.status === "archived" ? readArchiveAfterDays(tenantId) : null,
    orderPapers(await createClient(), tenantId, id),
    order.channel === "booking_page" && order.cancel ? readCanceledMail(tenantId, id) : null,
    order.channel === "booking_page" && read.order.status === "booked" ? readBookedMailFailed(tenantId, id) : false,
    // Of a draft's lines, and of an order saved short: what is free now.
    readSavedCounts(tenantId, read),
    readOrderAgreements(tenantId, id, membership.role),
    readOrderMails(tenantId, id),
    mayUndoPayment(membership.role) ? readUndoable(tenantId, id) : [],
  ]);
  order.payments.entries = withUndone(order.payments.entries, rows);
  return (
    <OrderPageClient
      slug={slug}
      read={read}
      order={withStaffCharges(order, extra.rows, history)}
      chargeBikes={read.order.status === "booked" ? extra.bikes : []}
      archiveDays={archiveDays}
      savedCounts={savedCounts}
      agreements={agreements}
      customerProfile={customerProfile}
      renewals={renewals}
      handovers={handovers}
      mayCorrect={mayCorrectReading(membership.role)}
      history={history}
      nowIso={now.toISOString()}
      depositSources={depositSourcesOf(rows)}
      papers={papers}
      canceledMail={canceledMail}
      bookedMailFailed={bookedMailFailed}
      mails={mails}
      payments={refundablePayments(rows)}
      undoable={undoable}
      onlinePayments={<OrderPayments slug={slug} tenant={membership.tenant} orderId={id} />}
      justReserved={(await searchParams).reserved === "1"}
      paymentLink={<OrderPaymentLink slug={slug} tenant={membership.tenant} orderId={id} />}
    />
  );
}
