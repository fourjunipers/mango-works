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
import {
  reasonOfError,
  type CustomerRow,
  type ExistingCustomer,
  type PickedCustomer,
} from "@/lib/customers";
import { customerCall, readDuplicates } from "@/lib/customers-data";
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
 * clock, and the customer the shop's own, neither merged away nor deleted
 * since the page was opened.
 */
async function serverProblem(m: Member, draft: NewOrderDraft): Promise<Problem | null> {
  const reason = await orderProblem(m, draft);
  if (reason) return { reason };
  return draft.customerId ? customerProblem(m, draft.customerId) : null;
}

/** Why the draft can't go on; with customer_merged, the customer it became. */
type Problem = { reason: string; mergedInto?: CustomerHit };

/**
 * The customer's own problem (customer profiles PR 2): not this shop's,
 * merged into another (named, through a chain of merges, so the screen can
 * offer them) or deleted. "Do not rent" is no problem: it warns on the
 * screen and blocks nothing. On a database without those columns yet, the
 * check is as it was.
 */
async function customerProblem(m: Member, customerId: string): Promise<Problem | null> {
  const read = (id: string) =>
    m.db
      .from("customers")
      .select(
        "id, full_name, phone, email, do_not_rent, do_not_rent_reason, merged_into_id, anonymised_at",
      )
      .eq("tenant_id", m.membership.tenant.id)
      .eq("id", id);
  let id = customerId;
  // A merge never makes a ring; the count only keeps a surprise from looping.
  for (let hop = 0; hop < 20; hop++) {
    const { data, error } = await read(id);
    if (error) {
      if (reasonOfError(error, "new order customer") !== "not_available")
        return { reason: "server_error" };
      const old = await m.db
        .from("customers")
        .select("id")
        .eq("tenant_id", m.membership.tenant.id)
        .eq("id", id);
      if (old.error) throw old.error;
      return old.data.length === 0 ? { reason: "customer_not_found" } : null;
    }
    const row = data[0];
    if (!row) return { reason: "customer_not_found" };
    if (row.anonymised_at) return { reason: "customer_anonymised" };
    if (!row.merged_into_id)
      return hop === 0 ? null : { reason: "customer_merged", mergedInto: hitOf(row) };
    id = row.merged_into_id;
  }
  return { reason: "customer_not_found" };
}

async function orderProblem(m: Member, draft: NewOrderDraft): Promise<string | null> {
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
  | {
      ok: false;
      reason: string;
      line?: number | null;
      coupon?: CouponRefusal;
      /** With customer_merged: the customer the picked one became. */
      mergedInto?: CustomerHit;
    };

/** The draft priced as it would be booked (nothing is held or written). */
export async function priceDraft(
  slug: string,
  draft: NewOrderDraft,
): Promise<PriceAnswer> {
  const m = await member(slug);
  if (!m) return { ok: false, reason: "not_allowed" };
  try {
    const problem = await serverProblem(m, draft);
    if (problem) return { ok: false, ...problem };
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

/** A customer as New order picks one (lib/customers.ts). */
export type CustomerHit = PickedCustomer;

const hitOf = (row: {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  do_not_rent?: boolean;
  do_not_rent_reason?: string | null;
}): CustomerHit => ({
  id: row.id,
  name: row.full_name,
  phone: row.phone,
  email: row.email,
  doNotRent: row.do_not_rent ?? false,
  reason: row.do_not_rent_reason ?? null,
});

/**
 * Customers by name, phone, email or LINE id, as the Customers list finds
 * them (customer_list()): "081 234 5678" finds +66812345678. On a database
 * without that function yet, the search is the one from before it.
 */
export async function findCustomers(
  slug: string,
  query: string,
): Promise<CustomerHit[]> {
  const m = await member(slug);
  if (!m) return [];
  const q = query.trim().slice(0, 100);
  if (q.length < 2) return [];
  const found = await customerCall<{ rows: CustomerRow[] }>(m.db, "customer_list", {
    p_tenant_id: m.membership.tenant.id,
    p_filters: { q, archived: "no", page_size: 8 },
  });
  if (found.ok) return found.rows.map(hitOf);
  return found.reason === "not_available" ? findCustomersBefore(m, q) : [];
}

/** The search from before customer_list() (migration 20270101001600). */
async function findCustomersBefore(m: Member, q: string): Promise<CustomerHit[]> {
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
  if (error) {
    reasonOfError(error, "customer search");
    return [];
  }
  return data.map(hitOf);
}

/**
 * Customers who may be the one being typed into New order's quick add: a
 * hint, never a block, so any failure is no hint. Each comes with "Do not
 * rent" and its reason, so using them warns as picking them does; one whose
 * flag can't be read is left out rather than offered without its warning.
 */
export async function findExisting(
  slug: string,
  typed: { name: string; phone: string; email: string },
): Promise<ExistingCustomer[]> {
  const m = await member(slug);
  if (!m) return [];
  const [name, phone, email] = [
    typed.name.trim().slice(0, 200),
    typed.phone.trim().slice(0, 40),
    typed.email.trim().slice(0, 320),
  ];
  if (!name && !phone && !email) return [];
  const tenantId = m.membership.tenant.id;
  const found = await readDuplicates(m.db, tenantId, { full_name: name, phone, email });
  if (!found.ok || found.rows.length === 0) return [];
  // At most five (customer_duplicates()).
  const flags = await m.db
    .from("customers")
    .select("id, do_not_rent, do_not_rent_reason")
    .eq("tenant_id", tenantId)
    .in("id", found.rows.map((row) => row.id));
  if (flags.error) {
    reasonOfError(flags.error, "duplicate flags");
    return [];
  }
  const flagOf = new Map(flags.data.map((row) => [row.id, row]));
  return found.rows.flatMap((row) => {
    const flag = flagOf.get(row.id);
    return flag
      ? [{ ...hitOf({ ...row, ...flag }), archived: row.archived, matches: row.matches }]
      : [];
  });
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
  const saved = await customerCall<{ id: string }>(m.db, "save_customer", {
    p_tenant_id: m.membership.tenant.id,
    p_customer: {
      full_name: name,
      ...(phone ? { phone } : {}),
      ...(email ? { email } : {}),
    },
  });
  // A malformed email or phone: the form says so.
  if (!saved.ok)
    return refused({
      ok: false,
      reason: saved.reason === "invalid" ? "invalid_customer" : saved.reason,
    });
  return {
    ok: true,
    customer: {
      id: saved.id,
      name,
      phone: phone || null,
      email: email || null,
      doNotRent: false,
      reason: null,
    },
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
    if (problem) return refused({ ok: false, ...problem });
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
