"use server";

import { createClient } from "@mango/db/platform-server";
import type { CouponRefusal } from "@mango/core/discounts";
import { readProductOrders, readShopOrderSettings } from "@/lib/order-data";
import {
  getPriceCheckProducts,
  getPriceCheckReads,
} from "@/lib/new-order-data";
import { refusalOfError, refused, type ActionResult } from "@/lib/order-calls";
import { overlapOf } from "@/lib/order-refusals";
import {
  draftProblem,
  mayChangePrice,
  pricedDraftOf,
  pricedDraftShapeOf,
  stepProblem,
  type NewOrderDraft,
  type PricedDraft,
} from "@/lib/new-order-draft";
import { requireMembership } from "@/lib/session";
import { canBooking } from "@/lib/booking-permissions";
import {
  bookAsStaff,
  planStaffBooking,
  staffCaller,
  type StaffBooking,
  type StaffDb,
} from "@/lib/staff-booking";

/**
 * New order's server side (Phase 3 stage 9): the live price, the customer
 * search and add, and the order itself through bookAsStaff() (create_order
 * in hold, draft or reserve mode). Everything is priced here by
 * @mango/core from the database's rows; the browser sends products, dates,
 * quantities, a unit when one is named, the customer and the coupon code,
 * never a price, except a staff price change with its reason, from a
 * member who may change a price (checked here and by the database). Owners, managers and staff (booking_roles('orders')); the
 * database checks the role again.
 */

async function member(slug: string) {
  const { membership } = await requireMembership(slug);
  if (!canBooking(membership.role, "orders")) return null;
  return { membership, db: await createClient() };
}

type Member = NonNullable<Awaited<ReturnType<typeof member>>>;

/**
 * What the server checks before pricing or booking, whatever the browser
 * sent (review of PR 106): the draft's shape (a counter order only), the
 * place is the shop's, every time on the shop's step by that place's
 * clock, and the customer the shop's own.
 */
async function serverProblem(m: Member, draft: NewOrderDraft): Promise<string | null> {
  const problem = draftProblem(draft);
  if (problem) return problem;
  const tenantId = m.membership.tenant.id;
  const [places, settings] = await Promise.all([
    m.db.from("locations").select("timezone").eq("tenant_id", tenantId).eq("id", draft.locationId),
    readShopOrderSettings(tenantId),
  ]);
  if (places.error) throw places.error;
  const place = places.data[0];
  if (!place) return "location_not_found";
  const step = stepProblem(draft, place.timezone, settings.timeStepMinutes);
  if (step) return step;
  // A staff price change only from a member who may (§3.10): the screen
  // shows the fields to them alone, and store_charges() refuses it anyway
  // (price_change_not_allowed), so a refusal here costs no database call.
  if (
    draft.lines.some((l) => l.price) &&
    !mayChangePrice(m.membership.role, settings.staffCanChangePrice)
  )
    return "price_change_not_allowed";
  if (draft.customerId) {
    const found = await m.db
      .from("customers")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("id", draft.customerId);
    if (found.error) throw found.error;
    if (found.data.length === 0) return "customer_not_found";
  }
  return null;
}

/** A raised error as a refusal: its own reason when it is one, else server_error. */
function errorRefusal(error: unknown) {
  const e = error as { code?: string; message?: string };
  return refusalOfError({ code: e?.code, message: String(e?.message ?? error) });
}

function bookingOf(draft: NewOrderDraft): StaffBooking {
  const priceChanges = draft.lines.flatMap((l, line) =>
    l.price ? [{ line, amount: BigInt(l.price.amount), reason: l.price.reason.trim() }] : [],
  );
  return {
    ...(priceChanges.length > 0 ? { priceChanges } : {}),
    channel: draft.channel,
    locationId: draft.locationId,
    customerId: draft.customerId,
    notes: draft.notes?.trim() || null,
    couponCode: draft.couponCode?.trim() || null,
    lines: draft.lines.map((l) => ({
      productId: l.productId,
      start: new Date(l.pickupAt),
      end: new Date(l.returnAt),
      quantity: l.quantity,
      ...(l.parent === null ? {} : { parent: l.parent }),
      ...(l.unitId ? { unitIds: [l.unitId] } : {}),
    })),
  };
}

export type PriceAnswer =
  | { ok: true; priced: PricedDraft }
  | { ok: false; reason: string; line?: number | null; coupon?: CouponRefusal };

/** The draft priced as it would be booked (nothing is held or written). */
export async function priceDraft(
  slug: string,
  draft: NewOrderDraft,
): Promise<PriceAnswer> {
  const m = await member(slug);
  if (!m) return { ok: false, reason: "not_allowed" };
  try {
    const problem = await serverProblem(m, draft);
    if (problem) return { ok: false, reason: problem };
    const planned = await planStaffBooking(
      m.db as unknown as StaffDb,
      m.membership.tenant.id,
      { ...bookingOf(draft), now: new Date() },
    );
    if (!planned.ok) return planned;
    return { ok: true, priced: pricedDraftOf(planned, draft) };
  } catch (error) {
    return errorRefusal(error);
  }
}

export type CustomerHit = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
};

/** Customers by name, phone or email (owners, managers and staff read them: RLS). */
export async function findCustomers(
  slug: string,
  query: string,
): Promise<CustomerHit[]> {
  const m = await member(slug);
  if (!m) return [];
  const q = query.trim().slice(0, 100);
  if (q.length < 2) return [];
  // PostgREST's or() filter: commas and brackets would end the term.
  const term = `%${q.replace(/[,()%_\\*]/g, " ").trim()}%`;
  const { data, error } = await m.db
    .from("customers")
    .select("id, full_name, phone, email")
    .eq("tenant_id", m.membership.tenant.id)
    .is("archived_at", null)
    .or(`full_name.ilike.${term},phone.ilike.${term},email.ilike.${term}`)
    .order("full_name")
    .limit(8);
  if (error) throw error;
  return data.map((c) => ({
    id: c.id,
    name: c.full_name,
    phone: c.phone,
    email: c.email,
  }));
}

/** A new customer through save_customer(): name, phone and email as typed. */
export async function addCustomer(
  slug: string,
  input: { name: string; phone: string; email: string },
): Promise<ActionResult<{ customer: CustomerHit }>> {
  const m = await member(slug);
  if (!m) return refused({ ok: false, reason: "not_allowed" });
  const name = input.name.trim().slice(0, 200);
  if (!name) return refused({ ok: false, reason: "customer_needed" });
  const phone = input.phone.trim().slice(0, 40);
  const email = input.email.trim().slice(0, 320);
  const { data, error } = await m.db.rpc("save_customer", {
    p_tenant_id: m.membership.tenant.id,
    p_customer: {
      full_name: name,
      ...(phone ? { phone } : {}),
      ...(email ? { email } : {}),
    },
  });
  if (error) {
    // A malformed email or phone: the form says so.
    if (error.code === "22023")
      return refused({ ok: false, reason: "invalid_customer" });
    throw error;
  }
  const saved = data as unknown as { ok: boolean; id: string; reason?: string };
  if (!saved.ok) return refused({ ok: false, reason: saved.reason ?? "stale" });
  return {
    ok: true,
    customer: { id: saved.id, name, phone: phone || null, email: email || null },
  };
}

/**
 * The order: held, saved as a draft, or reserved (a customer is needed to
 * reserve, §9.2 answer 7). A line refused as taken is answered with the
 * booking in the way (product_orders over that line's dates), so the
 * screen says "This vehicle is booked from … (order #…)".
 */
export async function placeOrder(
  slug: string,
  draft: NewOrderDraft,
  how: "hold" | "draft" | "reserve",
  idempotencyKey: string,
  /**
   * The figures New order showed for this draft (issue 153): its
   * PricedDraft. Required: left out, or not that shape, is invalid_request
   * with nothing priced or booked; bookAsStaff() refuses total_changed
   * when it prices the draft otherwise.
   */
  shownFigures: PricedDraft,
): Promise<ActionResult<{ orderId: string; number: number }>> {
  if (!["hold", "draft", "reserve"].includes(how))
    return refused({ ok: false, reason: "invalid_request" });
  const shown = pricedDraftShapeOf(shownFigures, Array.isArray(draft?.lines) ? draft.lines.length : -1);
  if (!shown) return refused({ ok: false, reason: "invalid_request" });
  if (how === "reserve" && !draft.customerId)
    return refused({ ok: false, reason: "customer_needed" });
  if (!/^[0-9a-f-]{36}$/i.test(idempotencyKey))
    return refused({ ok: false, reason: "invalid_request" });
  const m = await member(slug);
  if (!m) return refused({ ok: false, reason: "not_allowed" });
  const tenantId = m.membership.tenant.id;
  let answer: Awaited<ReturnType<typeof bookAsStaff>>;
  try {
    const problem = await serverProblem(m, draft);
    if (problem) return refused({ ok: false, reason: problem });
    // The pricing reads on the member's own client; create_order through
    // the price writer (staffCaller(), neon-move-plan.md row 5.3).
    answer = await bookAsStaff(staffCaller(m.db as unknown as StaffDb), tenantId, {
      ...bookingOf(draft),
      hold: how === "hold",
      draft: how === "draft",
      idempotencyKey,
      now: new Date(),
      shown,
    });
  } catch (error) {
    return refused(errorRefusal(error));
  }
  if (answer.ok) {
    return { ok: true, orderId: answer.booking_id, number: answer.number };
  }
  // The coupon's refusal detail stays on the server; the reason is shown.
  const refusal = { ok: false as const, reason: answer.reason, line: answer.line };
  if (
    (answer.reason === "unit_taken" || answer.reason === "unavailable") &&
    typeof answer.line === "number" &&
    draft.lines[answer.line]
  ) {
    const line = draft.lines[answer.line];
    const rows = await readProductOrders(
      tenantId,
      line.productId,
      line.pickupAt,
      line.returnAt,
    );
    return refused(refusal, overlapOf(rows, line.unitId));
  }
  return refused(refusal);
}

/** Free counts of the shop's products at a place over the line's dates (search to add). */
export async function freeCounts(
  slug: string,
  locationId: string,
  pickupAt: string,
  returnAt: string,
): Promise<Record<string, number | null>> {
  const m = await member(slug);
  if (!m || !/^[0-9a-f-]{36}$/i.test(locationId)) return {};
  const start = new Date(pickupAt);
  const end = new Date(returnAt);
  if (!(end.getTime() > start.getTime())) return {};
  const products = await getPriceCheckProducts(m.membership.tenant.id);
  const reads = await getPriceCheckReads(
    m.membership.tenant.id,
    locationId,
    products.map((p) => p.id),
    { start, end },
  );
  if (!reads) return {};
  return Object.fromEntries(
    reads.rows.map((r) => [r.product_id, r.unlimited ? null : (r.available ?? 0)]),
  );
}
