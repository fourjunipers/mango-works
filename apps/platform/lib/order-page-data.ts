import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { OrderPageProps } from "@/app/[tenant]/orders/[id]/use-order-page";
import type { requireTab } from "@/lib/access";
import { readOrderAgreements } from "@/lib/agreement/order-data";
import { customerCardProfile } from "@/lib/customers-data";
import { readHandoverLines } from "@/lib/handover-checks-data";
import { withLateHours } from "@/lib/late-hours-data";
import {
  readCancelNote,
  readOrderHistory,
  readOrderLedger,
  readOrderView,
  readUnitRenewals,
} from "@/lib/order-data";
import { depositSourcesOf } from "@/lib/order-page";
import { orderViewFrom } from "@/lib/order-view-read";
import { orderPapers } from "@/lib/papers-data";
import { refundablePayments } from "@/lib/refund-way";
import { mayCorrectReading } from "@/lib/roles";
import { readSavedCounts } from "@/lib/saved-counts-data";
import { withStaffCharges } from "@/lib/staff-charges";
import { readArchiveAfterDays, readStaffCharges } from "@/lib/staff-charges-data";

/**
 * Everything an order page shows, read once for today's page and the new one
 * (orders/[id] and orders/[id]/sheet): the two never say different things.
 */
export async function readOrderPage(
  slug: string,
  membership: Awaited<ReturnType<typeof requireTab>>["membership"],
  id: string,
): Promise<
  | { ok: false; reason: string }
  | { ok: true; props: Omit<OrderPageProps, "justReserved"> }
> {
  const tenantId = membership.tenant.id;
  const viewed = /^[0-9a-f-]{36}$/i.test(id)
    ? await readOrderView(tenantId, id)
    : ({ ok: false, reason: "not_found" } as const);
  // A late line's hourly part-day, from its stored snapshot (CR4).
  const read = viewed.ok ? await withLateHours(tenantId, viewed) : viewed;
  if (!read.ok) return { ok: false, reason: read.reason };
  if (read.order.status === "canceled")
    read.order.cancel_note = await readCancelNote(tenantId, id);
  const now = new Date();
  const order = orderViewFrom(read, now);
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
  const [history, rows, renewals, customerProfile, handovers, extra, archiveDays, papers, savedCounts, agreements] = await Promise.all([
    readOrderHistory(tenantId, id),
    readOrderLedger(tenantId, id),
    readUnitRenewals(tenantId, unitIds),
    customerId ? customerCardProfile(slug, tenantId, customerId) : null,
    readHandoverLines(tenantId, id, membership.role),
    readStaffCharges(tenantId, order),
    read.order.status === "archived" ? readArchiveAfterDays(tenantId) : null,
    orderPapers(await createClient(), tenantId, id),
    // Of a draft's lines, and of an order saved short: what is free now.
    readSavedCounts(tenantId, read),
    readOrderAgreements(tenantId, id),
  ]);
  return {
    ok: true,
    props: {
      slug,
      read,
      order: withStaffCharges(order, extra.rows, history),
      chargeBikes: read.order.status === "booked" ? extra.bikes : [],
      archiveDays,
      savedCounts,
      agreements,
      customerProfile,
      renewals,
      handovers,
      mayCorrect: mayCorrectReading(membership.role),
      history,
      nowIso: now.toISOString(),
      depositSources: depositSourcesOf(rows),
      papers,
      payments: refundablePayments(rows),
    },
  };
}
