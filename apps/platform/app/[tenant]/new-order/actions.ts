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
  pickedOf,
  reasonOfError,
  type CustomerRow,
  type PickedCustomer,
} from "@/lib/customers";
import { pickedCustomerProblem, type CustomerProblem } from "@/lib/customer-problem";
import { customerCall } from "@/lib/customers-data";
import type { CountLine } from "@/lib/free-count";
import type { LineUnit } from "@mango/core/line-price";
import type { Bike } from "@/lib/bike-list";
import { readBikes } from "@/lib/bike-list-read";
import { readFreeCounts, type CountAnswer } from "@/lib/free-count-data";
import { requireMembership } from "@/lib/session";
import { canBooking } from "@/lib/booking-permissions";
import { newOrderAsks, readNextPickups } from "@/lib/next-pickup";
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
 * never a price, except a staff price change (per day or month), from a
 * member who may change a price (checked here and by the database). Owners, managers and staff (booking_roles('orders')); the
 * database checks the role again.
 */

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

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
async function serverProblem(m: Member, draft: NewOrderDraft): Promise<CustomerProblem | null> {
  const reason = await orderProblem(m, draft);
  if (reason) return { reason };
  return draft.customerId ? pickedCustomerProblem(m.db, m.membership.tenant.id, draft.customerId) : null;
}

/**
 * Why the database refused the order's customer, exactly. create_order()
 * says customer_not_found for anyone archived, and a customer is archived by
 * a merge and by a delete; its guard says customer_merged with no name. When
 * they were merged or deleted after the check above, it is asked once more,
 * so that a merged one leads to the one they became. Null: nothing more is
 * known, and the refusal stays as it came.
 */
async function customerSince(
  m: Member,
  draft: NewOrderDraft,
  reason: string,
): Promise<CustomerProblem | null> {
  if (!draft.customerId || (reason !== "customer_not_found" && reason !== "customer_merged"))
    return null;
  const problem = await pickedCustomerProblem(m.db, m.membership.tenant.id, draft.customerId).catch(() => null);
  return problem?.reason === "server_error" ? null : problem;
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
function errorRefusal(error: unknown, what: string) {
  const e = error as { code?: string; message?: string };
  return refusalOfError({ code: e?.code, message: String(e?.message ?? error) }, what);
}

/** `plates`: false for a draft, which holds no bike (create_order() refuses one that names it). */
function bookingOf(draft: NewOrderDraft, plates = true): StaffBooking {
  const priceChanges = draft.lines.flatMap((l, line) =>
    l.price ? [{ line, each: BigInt(l.price.each), per: l.price.per, reason: "" }] : [],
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
      ...(l.unitId && plates ? { unitIds: [l.unitId] } : {}),
    })),
  };
}

export type PriceAnswer =
  | {
      ok: true;
      priced: PricedDraft;
      /** What each line's price is for, for the pencil; no part of the figures sent back. */
      units: (LineUnit | null)[];
    }
  | {
      ok: false;
      reason: string;
      line?: number | null;
      coupon?: CouponRefusal;
      /** With a price typed refused: its line keeps its pencil. */
      units?: (LineUnit | null)[];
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
    return { ok: true, priced: pricedDraftOf(planned, draft), units: planned.units };
  } catch (error) {
    return errorRefusal(error, "price a new order");
  }
}

/** A customer as New order picks one (lib/customers.ts). */
export type CustomerHit = PickedCustomer;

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
  if (found.ok) return found.rows.map(pickedOf);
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
  return data.map(pickedOf);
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
): Promise<
  ActionResult<{
    orderId: string;
    number: number;
    /** Made by an earlier press under the same key: what that order is ("booked", "new": held, "draft"). */
    found?: string;
  }>
> {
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
      ...bookingOf(draft, how !== "draft"),
      hold: how === "hold",
      draft: how === "draft",
      idempotencyKey,
      now: new Date(),
      shown,
    });
  } catch (error) {
    const refusal = errorRefusal(error, "book a new order");
    return refused({ ...refusal, ...(await customerSince(m, draft, refusal.reason)) });
  }
  if (answer.ok) {
    return {
      ok: true,
      orderId: answer.booking_id,
      number: answer.number,
      ...(answer.repeat ? { found: answer.status } : {}),
    };
  }
  const since = await customerSince(m, draft, answer.reason);
  if (since) return refused({ ok: false, ...since });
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

/**
 * "Next pickup of this bike", one answer per line: when the bike the line
 * names (or would get) goes out again sooner than the time between online
 * bookings; null, no line on the screen.
 */
export async function nextPickupsOf(
  slug: string,
  locationId: string,
  lines: readonly Pick<NewOrderDraft["lines"][number], "productId" | "unitId" | "pickupAt" | "returnAt">[],
  vehicleIds: readonly string[],
): Promise<(string | null)[]> {
  const m = await member(slug);
  if (!m || lines.length > 200) return [];
  return readNextPickups(
    m.db,
    m.membership.tenant.id,
    newOrderAsks(lines, new Set(vehicleIds), locationId),
  );
}

/**
 * What each line of the order finds free for its own dates, the order's
 * other lines taken off, and what keeps the rest (lib/free-count.ts): one
 * call for all lines. Null: no answer, and the screen shows no count; the
 * database decides at Reserve as always.
 */
export async function freeForLines(
  slug: string,
  locationId: string,
  lines: readonly CountLine[],
  /** The dates the next line from the search would have. */
  nextDates: { pickupAt: string; returnAt: string },
): Promise<CountAnswer | null> {
  const m = await member(slug);
  if (!m || !UUID.test(locationId) || !Array.isArray(lines) || lines.length > 200) return null;
  const dated = (d: { pickupAt: string; returnAt: string }) =>
    Date.parse(d?.returnAt) > Date.parse(d?.pickupAt);
  if (
    !dated(nextDates) ||
    !lines.every(
      (l) =>
        UUID.test(l.productId) &&
        (l.unitId === null || UUID.test(l.unitId)) &&
        Number.isInteger(l.quantity) &&
        l.quantity >= 1 &&
        l.quantity <= 1000 &&
        Number.isFinite(Date.parse(l.pickupAt)) &&
        Number.isFinite(Date.parse(l.returnAt)),
    )
  )
    return null;
  try {
    return await readFreeCounts(m.db, m.membership.tenant.id, locationId, lines, { nextDates });
  } catch (error) {
    reasonOfError(error as { code?: string; message: string }, "free count");
    return null;
  }
}

/** A model and the dates its bike is wanted for. */
export type BikesWanted = { productId: string; pickupAt: string; returnAt: string };
export type BikesAnswer = { ok: true; bikes: Bike[] } | { ok: false; reason: string };

/**
 * The bikes to choose from, for each model and dates asked: every bike of
 * the model at the place, free or with what keeps it (lib/bike-list-read.ts).
 * One call for all of them, answered in the same order. Null: not asked.
 */
export async function bikesForLines(
  slug: string,
  locationId: string,
  wanted: readonly BikesWanted[],
): Promise<BikesAnswer[] | null> {
  const m = await member(slug);
  if (!m || !UUID.test(locationId) || !Array.isArray(wanted) || wanted.length > 200) return null;
  if (
    !wanted.every(
      (w) =>
        UUID.test(w.productId) &&
        Number.isFinite(Date.parse(w.pickupAt)) &&
        Number.isFinite(Date.parse(w.returnAt)),
    )
  )
    return null;
  return Promise.all(
    wanted.map(async (w): Promise<BikesAnswer> => {
      const start = new Date(w.pickupAt);
      const end = new Date(w.returnAt);
      if (end <= start) return { ok: false, reason: "dates_invalid" };
      const read = await readBikes(m.db, m.membership.tenant.id, {
        product_id: w.productId,
        location_id: locationId,
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
      });
      return read.ok ? read : { ok: false, reason: read.reason };
    }),
  );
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
