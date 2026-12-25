/**
 * Phase 3, stage 6, review of PR 102: what @mango/core and @mango/booking
 * build, held to the database's own rules.
 *
 *  1. Every rental-change builder's output (swap to a dearer and to a cheaper
 *     bike, extension, a later period re-issued, early return, a late charge
 *     and its difference for edit_return_time) in both tax styles, taxed and
 *     not, is stored by platform_private.store_charges(): the lines, rate
 *     groups and snapshot totals all agree (MUST 1: a cheaper bike's swap was
 *     refused, invalid_charge).
 *  2. planBookedCharges() through create_order(): a fixed coupon spread over
 *     the booking (Mark, 1 Dec 2026), its redemption the sum placed; and each
 *     long rental's months from its own pickup on one order.
 */
import { planBookedCharges } from "@mango/core/booked-charges";
import { quote, type QuoteInput, type QuoteLineInput } from "@mango/core/quote";
import {
  snapshotQuote,
  type SnapshotContext,
} from "@mango/core/quote-snapshot";
import {
  earlyReturn,
  settleSwap,
  swapAmounts,
} from "@mango/core/rental-period";
import { addWallMonths, fromWallClock, toWallClock } from "@mango/core/zoned";
import { bookingChargeOf } from "@mango/booking/charges";
import {
  earlyReturnChargeOf,
  extensionChargesOf,
  lateChargeOf,
  lateDifferenceOf,
  periodChargeOf,
  swapChargeOf,
} from "@mango/booking/rental-changes";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { brokenInvariants } from "./ledger";
import { minutes, vehicle } from "./order-status";
import { orderViewFrom } from "@/lib/order-view-read";
import { dueOf } from "../due-of";

/** The order's charge rules the differences carry: the default rules (issue 252). */
const ORDER_RULES = {
  version: 1,
  day_counting: "periods_24h",
  grace_minutes: 0,
  late_hourly: false,
} as const;

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("rental-money");
});
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

const BANGKOK = "Asia/Bangkok";
const at = (date: string) => new Date(`${date}T10:00:00+07:00`);
const thb = (baht: number) => BigInt(baht * 100);
const perDay = (baht: number) => ({
  method: "per_period" as const,
  amount: thb(baht),
  period: "day" as const,
});

const context = (
  input: QuoteInput,
  coupons: SnapshotContext["coupons"] = {},
): SnapshotContext => ({
  currency: "THB",
  exponent: 2,
  pricedAt: new Date("2027-01-15T03:00:00.000Z"),
  lines: Object.fromEntries(
    input.lines.map((l) => [
      l.id,
      {
        productName: l.id,
        productType: l.vehicle ? ("vehicle" as const) : ("gear" as const),
        taxProfile:
          l.taxRateBp === null
            ? null
            : { id: "00000000-0000-0000-0000-0000000000a7", name: "VAT 7%" },
      },
    ]),
  ),
  coupons,
});
const snap = (input: QuoteInput) => snapshotQuote(input, context(input));

/** store_charges' verdict on one charge: "" when it would store it. */
function stored(charge: unknown, kind: string) {
  const text = JSON.stringify([charge]).replaceAll("'", "''");
  return sql(
    `select platform_private.store_charges('${shop.id}', gen_random_uuid(), 'THB', '${text}'::jsonb, null, 200, false, array['${kind}']);`,
  ).failed;
}

const period = (pricing: ReturnType<typeof perDay>, charged: bigint) => ({
  rentalStart: at("2027-01-01"),
  start: at("2027-01-01"),
  end: at("2027-02-01"),
  at: at("2027-01-15"),
  timeZone: BANGKOK,
  pricing,
  priceBeforeDiscount: charged,
  charged,
});

const from = {
  rental: 0,
  product_id: "00000000-0000-0000-0000-000000000001",
  product_type: "vehicle",
  period_start: at("2027-01-15").toISOString(),
  period_end: at("2027-02-01").toISOString(),
};

const lineOf = (
  id: string,
  pricing: ReturnType<typeof perDay>,
  span: { start: Date; end: Date },
  rate: number | null,
  rentalStart?: Date,
  productId: string = from.product_id,
): QuoteLineInput => ({
  id,
  productId,
  pricing,
  quantity: 1,
  taxRateBp: rate,
  vehicle: true,
  rentalStart: rentalStart ?? null,
  span: { ...span, timeZone: BANGKOK },
});

describe.each([
  ["prices include VAT, taxed", true, 700],
  ["VAT added on top, taxed", false, 700],
  ["prices include VAT, not taxable", true, null],
  ["VAT added on top, not taxable", false, null],
] as const)(
  "every builder's charge is stored by store_charges(): %s",
  (_, taxInclusive, rate) => {
    const old = perDay(100);
    const input = (
      lines: QuoteLineInput[],
      credits: QuoteInput["credits"] = [],
    ): QuoteInput => ({
      taxInclusive,
      couponsEnabled: false,
      deposit: { shop: { mode: "none" } },
      lines,
      credits,
    });

    it("a swap to a dearer bike and to a cheaper one (MUST 1)", () => {
      for (const [pricing, leftover] of [
        [perDay(150), "credit"],
        [perDay(50), "credit"],
        [perDay(50), "refund"],
      ] as const) {
        const swap = swapAmounts(period(old, thb(3100)), pricing, { old: BigInt(0), new: BigInt(0), oldPeriod: BigInt(0) });
        const settled = settleSwap(
          swap.remainder.fullPrice.newCharged,
          swap.unusedCharged,
          leftover,
        );
        const q = input(
          [lineOf("b", pricing, swap.span, rate, at("2027-01-01"))],
          [{ id: "from-a", amount: settled.creditApplied, taxRateBp: rate }],
        );
        const rest = settled.creditKept + settled.refund;
        const charge = swapChargeOf(
          snap(q),
          () => 0,
          from,
          { option: "remainder", leftover },
          { amount: rest, taxRateBp: rate },
        );
        expect(stored(charge, "swap"), JSON.stringify(charge)).toBe("");
        if (rest > BigInt(0))
          expect(BigInt(charge.total) < BigInt(0)).toBe(true);
      }
    });

    it("an extension in two periods, and a later period re-issued for a new bike", () => {
      const one = input([
        lineOf(
          "a",
          old,
          { start: at("2027-02-01"), end: at("2027-03-01") },
          rate,
          at("2027-01-01"),
        ),
      ]);
      const two = input([
        lineOf(
          "a",
          old,
          { start: at("2027-03-01"), end: at("2027-03-10") },
          rate,
          at("2027-01-01"),
        ),
      ]);
      for (const charge of extensionChargesOf(
        [
          { snapshot: snap(one), dueAt: at("2027-02-01").toISOString() },
          { snapshot: snap(two), dueAt: at("2027-03-01").toISOString() },
        ],
        () => 0,
      ))
        expect(stored(charge, "extension")).toBe("");
      const later = periodChargeOf(
        snap(one),
        () => 0,
        at("2027-02-01").toISOString(),
      );
      expect(stored(later, "period")).toBe("");
    });

    it("an early return: credit, refund, and no charge", () => {
      const unused = earlyReturn(
        period(old, thb(3100)),
        "credit",
        // No season in this shop (issue 220): the list-only split.
        { period: BigInt(0), left: BigInt(0) },
      ).unusedCharged;
      for (const leftover of ["credit", "refund", "no_charge"] as const) {
        const charge = earlyReturnChargeOf({
          pricedAt: new Date().toISOString(),
          taxInclusive,
          leftover,
          credits: [
            { ...from, amount: unused, taxRateBp: rate },
            {
              ...from,
              rental: 1,
              product_type: "gear",
              amount: thb(30),
              taxRateBp: null,
            },
          ],
          // The order's rules: this shop's, the default (issue 252).
          chargeRules: { version: 1, day_counting: "periods_24h", grace_minutes: 0, late_hourly: false },
        });
        expect(stored(charge, "early_return"), JSON.stringify(charge)).toBe("");
      }
    });

    it("edit_return_time: a late charge, and its difference up and down", () => {
      const ends = at("2027-01-15");
      const lateQuote = (hours: number) =>
        input([
          lineOf(
            "a",
            old,
            { start: ends, end: new Date(ends.getTime() + hours * 3_600_000) },
            rate,
            at("2027-01-01"),
          ),
        ]);
      const first = lateChargeOf(snap(lateQuote(30)), () => 0);
      expect(stored(first, "late_return")).toBe("");
      const asStored = {
        id: "late",
        total: first.total,
        tax_total: first.tax_total,
        rate_groups: first.rate_groups as never,
        allocated: first.total,
        lines: first.lines.map((l) => ({
          rental_id: "r",
          kind: l.kind,
          product_id: l.product_id,
          product_type: l.product_type,
          period_start: l.period_start,
          period_end: l.period_end,
          quantity: 1,
          amount: l.amount,
          tax_rate_bp: l.tax_rate_bp,
          tax_profile_id: null,
          tax_profile_name: null,
          tax_inclusive: l.tax_inclusive,
          tax_amount: l.tax_amount,
        })),
      };
      const up = lateDifferenceOf(
        [asStored],
        lateChargeOf(snap(lateQuote(60)), () => 0),
        () => 0,
        new Date().toISOString(),
        ORDER_RULES,
      );
      expect(up).not.toBeNull();
      expect(stored(up, "difference"), JSON.stringify(up)).toBe("");
      const off = lateDifferenceOf(
        [asStored],
        null,
        () => 0,
        new Date().toISOString(),
        ORDER_RULES,
      );
      expect(BigInt(off!.total)).toBe(-BigInt(first.total));
      expect(stored(off, "difference"), JSON.stringify(off)).toBe("");
    });
  },
);

describe("planBookedCharges() through create_order()", () => {
  async function fixedCoupon(amount: bigint) {
    const on = await shop.members.owner.db.rpc("save_pricing_settings", {
      p_tenant_id: shop.id,
      p_settings: { coupons_enabled: true } as never,
    });
    if (on.error) throw new Error(on.error.message);
    const code =
      `SPREAD${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
    const { data, error } = await shop.members.owner.db.rpc("save_coupon", {
      p_tenant_id: shop.id,
      p_coupon: {
        code,
        kind: "fixed",
        amount: Number(amount),
        channels: ["staff", "booking_page", "marketplace"],
      },
    } as never);
    if (error) throw new Error(error.message);
    return { id: (data as unknown as { id: string }).id, code };
  }

  /** The order's planned charges, stored by create_order(). */
  async function book(
    rentals: { product: string; start: Date; days: number }[],
    coupon?: { id: string; code: string; amount: bigint },
  ) {
    const lines = rentals.map((r, i) =>
      lineOf(
        `l${i}`,
        perDay(100),
        {
          start: r.start,
          end: new Date(r.start.getTime() + r.days * 86_400_000),
        },
        null,
        undefined,
        r.product,
      ),
    );
    const plan = planBookedCharges({
      quote: {
        taxInclusive: true,
        couponsEnabled: true,
        deposit: { shop: { mode: "none" } },
        lines,
      },
      productTypes: Object.fromEntries(
        lines.map((l) => [l.id, "vehicle" as const]),
      ),
      currency: "THB",
      now: new Date(),
      timeZone: BANGKOK,
      channel: "walk_in",
      coupon: coupon
        ? {
            code: coupon.code,
            found: {
              settings: {
                id: coupon.id,
                code: coupon.code,
                currency: "THB",
                kind: "fixed",
                percentBp: null,
                amount: coupon.amount,
                allProducts: true,
                productIds: [],
                validFrom: null,
                validTo: null,
                pickupFrom: null,
                pickupTo: null,
                minDays: null,
                minSpend: null,
                maxUses: null,
                maxUsesPerCustomer: null,
                channels: ["staff", "booking_page", "marketplace"],
                withReturningDiscount: false,
                withSeasonDiscount: true,
                active: true,
                archived: false,
              },
              uses: { total: 0, customer: 0 },
            },
          }
        : null,
      returningCustomer: null,
      completedRentals: 0,
    });
    if (plan.outcome !== "planned") throw new Error(JSON.stringify(plan));
    const charges = plan.charges.map((c) => {
      const snapshot = snapshotQuote(
        c.quote,
        context(c.quote, plan.decision.coupons),
      );
      const charge = bookingChargeOf(snapshot, (id) => Number(id.slice(1)));
      return c.kind === "booking"
        ? charge
        : { ...charge, kind: "period", due_at: c.dueAt.toISOString() };
    });
    const { data, error } = await shop.members.staff.db.rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        lines: rentals.map((r, i) => ({
          product_id: r.product,
          location_id: shop.locationId,
          starts_at: lines[i].span.start.toISOString(),
          ends_at: lines[i].span.end.toISOString(),
          quantity: 1,
        })),
        charges,
        ...(coupon
          ? {
              coupon: {
                coupon_id: coupon.id,
                amount: plan.couponAmount.toString(),
              },
            }
          : {}),
      } as never,
    });
    if (error) throw new Error(error.message);
    const answer = data as unknown as { ok: boolean; order_id: string };
    expect(answer.ok, JSON.stringify(answer)).toBe(true);
    return { plan, orderId: answer.order_id };
  }

  it("a ฿5,000 fixed coupon on a 75-day rental of ฿7,500 takes ฿5,000 over the first two months; the redemption is the sum (Mark, 1 Dec 2026)", async () => {
    const bike = await vehicle(shop);
    const made = await fixedCoupon(thb(5000));
    const { plan, orderId } = await book(
      [{ product: bike.id, start: minutes(60 * 24 * 10), days: 75 }],
      {
        ...made,
        amount: thb(5000),
      },
    );
    expect(plan.couponAmount).toBe(thb(5000));
    expect(
      sql(
        `select string_agg(total::text, ',' order by coalesce(due_at, created_at)) from platform.order_charges where order_id = '${orderId}';`,
      ).out,
    ).toBe(
      plan.charges
        .map((c) => {
          const p = quote(c.quote);
          if (!p.ok) throw new Error("unpriced");
          return p.totals.total.toString();
        })
        .join(","),
    );
    expect(
      sql(
        `select amount from platform.coupon_redemptions where booking_id = '${orderId}';`,
      ).out,
    ).toBe(thb(5000).toString());
  });

  it("the order view reads them (stage 7): the coupon spread over the months, and each rental's months from its own pickup", async () => {
    const view = async (orderId: string) => {
      const { data, error } = await shop.members.staff.db.rpc(
        "order_view" as never,
        {
          p_tenant_id: shop.id,
          p_order_id: orderId,
        } as never,
      );
      if (error) throw new Error(error.message);
      return orderViewFrom(data as never, new Date());
    };
    const monthsOf = (v: Awaited<ReturnType<typeof view>>) =>
      v.charges.map((c) => (c.name.kind === "month" ? c.name.n : c.name.kind));

    // ฿7,500 over 75 days, ฿5,000 fixed coupon spread over the first months.
    const bike = await vehicle(shop);
    const made = await fixedCoupon(thb(5000));
    const coupon = await book(
      [{ product: bike.id, start: minutes(60 * 24 * 10), days: 75 }],
      {
        ...made,
        amount: thb(5000),
      },
    );
    const a = await view(coupon.orderId);
    expect(monthsOf(a)).toEqual([1, 2, 3]);
    expect(a.totals.total).toBe(Number(thb(7500 - 5000)));
    expect(a.totals.coupon).toBe(Number(thb(5000)));
    expect(a.totals.listTotal).toBe(Number(thb(7500)));
    expect(dueOf(a).dueNow + dueOf(a).dueLater).toBe(Number(thb(2500)));
    expect(a.rentals[0].lines.map((l) => l.period?.n)).toEqual([1, 2, 3]);

    // Two long rentals, ten days apart: each numbers its own months.
    const one = await vehicle(shop);
    const two = await vehicle(shop);
    const first = minutes(60 * 24 * 300);
    const two_ = await book([
      { product: one.id, start: first, days: 75 },
      {
        product: two.id,
        start: new Date(first.getTime() + 10 * 86_400_000),
        days: 40,
      },
    ]);
    const b = await view(two_.orderId);
    expect(b.rentals.map((r) => r.lines.map((l) => l.period?.n))).toEqual([
      [1, 2, 3],
      [1, 2],
    ]);
    // The charges in due order: the booking (month 1 of both), then each
    // rental's later months by its own count.
    expect(monthsOf(b)).toEqual([1, 2, 2, 3]);
  });

  it("two long rentals on one order bill their months from their own pickups (Mark, 1 Dec 2026)", async () => {
    const one = await vehicle(shop);
    const two = await vehicle(shop);
    const first = minutes(60 * 24 * 200);
    const second = new Date(first.getTime() + 10 * 86_400_000);
    const { plan, orderId } = await book([
      { product: one.id, start: first, days: 75 },
      { product: two.id, start: second, days: 40 },
    ]);
    const oneMonthAfter = (d: Date) =>
      fromWallClock(
        addWallMonths(toWallClock(d, BANGKOK), 1),
        BANGKOK,
      ).toISOString();
    const months = plan.charges
      .filter((c) => c.kind === "period")
      .map((c) => [c.rentalLineId, c.start.toISOString()]);
    // Each rental's second month starts a month after its own pickup.
    expect(months).toContainEqual(["l0", oneMonthAfter(first)]);
    expect(months).toContainEqual(["l1", oneMonthAfter(second)]);
    expect(
      sql(
        `select string_agg(to_char(due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), ',' order by due_at) from platform.order_charges where order_id = '${orderId}' and kind = 'period';`,
      ).out,
    ).toBe(
      months
        .map(([, start]) => start)
        .sort()
        .join(","),
    );
  });
});
