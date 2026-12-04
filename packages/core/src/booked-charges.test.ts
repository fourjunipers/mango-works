import { describe, expect, it } from "vitest";
import { planBookedCharges, type BookedPlan } from "./booked-charges";
import type { CouponSettings, DiscountRequest } from "./discounts";
import {
  depositSettingFor,
  lineDeposits,
  quote,
  type QuoteInput,
  type QuoteLineInput,
} from "./quote";
import {
  BANGKOK,
  bike300,
  bkk,
  fixed,
  input,
  line,
  perDay,
  thb,
} from "./quote-pinned.fixtures";
import { unitPrice } from "./rental-price";

const coupon = (more: Partial<CouponSettings> = {}): CouponSettings => ({
  id: "c1",
  code: "SAVE",
  currency: "THB",
  kind: "fixed",
  percentBp: null,
  amount: thb("500"),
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
  ...more,
});

/** A scooter from 1 Nov 2027 for `days` days, and anything else asked. */
function request(
  days: number,
  more: {
    coupon?: CouponSettings;
    lines?: QuoteLineInput[];
    deposit?: QuoteInput["deposit"];
  } = {},
): DiscountRequest {
  const lines = [line("scooter", bike300(), { days }), ...(more.lines ?? [])];
  return {
    quote: input({
      couponsEnabled: true,
      lines,
      ...(more.deposit ? { deposit: more.deposit } : {}),
    }),
    productTypes: Object.fromEntries(
      lines.map((each) => [each.id, each.vehicle ? "vehicle" : "gear"]),
    ),
    currency: "THB",
    now: bkk("2027-10-20"),
    timeZone: BANGKOK,
    channel: "walk_in",
    coupon: more.coupon
      ? {
          code: more.coupon.code,
          found: { settings: more.coupon, uses: { total: 0, customer: 0 } },
        }
      : null,
    returningCustomer: null,
    completedRentals: 0,
  };
}

function planned(plan: BookedPlan) {
  if (plan.outcome !== "planned") throw new Error(JSON.stringify(plan));
  return plan;
}

const priced = (q: QuoteInput) => {
  const p = quote(q);
  if (!p.ok) throw new Error("unpriced");
  return p;
};

/** What a discount took on one charge, line by line, added up. */
const took = (q: QuoteInput, discountId: string) =>
  priced(q).lines.reduce(
    (sum, l) =>
      sum +
      l.discounts
        .filter((d) => d.discountId === discountId)
        .reduce((s, d) => s + d.amount, 0n),
    0n,
  );

describe("planBookedCharges (decision 17, M8)", () => {
  it("a rental of 30 days or less is one booking charge", () => {
    const plan = planned(planBookedCharges(request(30)));
    expect(plan.charges.map((c) => c.kind)).toEqual(["booking"]);
    expect(priced(plan.charges[0].quote).totals.total).toBe(thb("3000"));
  });

  it("a 75-day rental is three month periods, date to date, each due at its start, adding up to the whole", () => {
    const plan = planned(planBookedCharges(request(75)));
    expect(
      plan.charges.map((c) => [
        c.kind,
        c.start.toISOString(),
        c.end.toISOString(),
      ]),
    ).toEqual([
      [
        "booking",
        bkk("2027-11-01").toISOString(),
        bkk("2027-12-01").toISOString(),
      ],
      [
        "period",
        bkk("2027-12-01").toISOString(),
        bkk("2028-01-01").toISOString(),
      ],
      [
        "period",
        bkk("2028-01-01").toISOString(),
        bkk("2028-01-15").toISOString(),
      ],
    ]);
    expect(plan.charges.map((c) => c.dueAt.getTime())).toEqual(
      plan.charges.map((c) => c.start.getTime()),
    );
    const totals = plan.charges.map((c) => priced(c.quote).totals.total);
    // ฿3,000, ฿3,000, then 14 long-stay days at ฿100.
    expect(totals).toEqual([thb("3000"), thb("3000"), thb("1400")]);
    const whole = unitPrice(bike300(), {
      start: bkk("2027-11-01"),
      end: new Date(bkk("2027-11-01").getTime() + 75 * 86_400_000),
      timeZone: BANGKOK,
    }).amount;
    expect(totals.reduce((a, b) => a + b, 0n)).toBe(whole);
    // A later period is a continuation of the rental.
    expect(plan.charges[1].quote.lines[0].rentalStart).toEqual(
      bkk("2027-11-01"),
    );
  });

  it("a percentage coupon applies to every booked period; its redemption is the sum of its amounts", () => {
    const plan = planned(
      planBookedCharges(
        request(75, {
          coupon: coupon({ kind: "percent", percentBp: 1000, amount: null }),
        }),
      ),
    );
    const id = "coupon:c1";
    const each = plan.charges.map((c) => took(c.quote, id));
    expect(each).toEqual([thb("300"), thb("300"), thb("140")]);
    expect(plan.couponAmount).toBe(each.reduce((a, b) => a + b, 0n));
  });

  it("a fixed coupon goes on the first charge only; the redemption is what it took there", () => {
    const plan = planned(planBookedCharges(request(75, { coupon: coupon() })));
    const id = "coupon:c1";
    const each = plan.charges.map((c) => took(c.quote, id));
    expect(each).toEqual([thb("500"), 0n, 0n]);
    expect(plan.couponAmount).toBe(thb("500"));
    expect(plan.couponAmount).toBe(each.reduce((a, b) => a + b, 0n));
  });

  it("minimum spend is judged on the whole booked rental, not one month", () => {
    // ฿7,400 booked; each month is ฿3,000 or less.
    const plan = planned(
      planBookedCharges(
        request(75, { coupon: coupon({ minSpend: thb("5000") }) }),
      ),
    );
    expect(plan.decision.coupon).toMatchObject({ applied: true });
    expect(plan.couponAmount).toBe(thb("500"));
    // A month alone would be refused.
    expect(
      planBookedCharges(
        request(30, { coupon: coupon({ minSpend: thb("5000") }) }),
      ),
    ).toMatchObject({
      outcome: "refused",
      reason: "below_minimum",
    });
  });

  it("the deposit is asked once, on the first charge", () => {
    const plan = planned(
      planBookedCharges(
        request(75, {
          deposit: { shop: { mode: "fixed_per_order", amount: thb("2000") } },
        }),
      ),
    );
    expect(plan.charges.map((c) => priced(c.quote).deposit.amount)).toEqual([
      thb("2000"),
      0n,
      0n,
    ]);
  });

  it("a deposit per vehicle stays on each vehicle's line of the first charge, asked once", () => {
    const second = line("scooter2", bike300(), { days: 75 });
    const plan = planned(
      planBookedCharges(
        request(75, {
          lines: [second],
          deposit: { shop: { mode: "per_product", amount: thb("2000") } },
        }),
      ),
    );
    // Each long rental's later months are charges of their own: none asks again.
    expect(plan.charges.map((c) => priced(c.quote).deposit.amount)).toEqual([
      thb("4000"),
      0n,
      0n,
      0n,
      0n,
    ]);
    // The setting in force on the first charge (the order's, else the
    // customer's, else the shop's), as quote() reads it.
    const first = plan.charges[0].quote;
    const inForce = depositSettingFor(first.deposit).setting;
    expect(inForce).toEqual({ mode: "per_product", amount: thb("2000") });
    expect(lineDeposits(inForce, first.lines)).toEqual([
      thb("2000"),
      thb("2000"),
    ]);
  });

  it("a customer's or an order's own deposit setting still wins over the shop's per vehicle", () => {
    const deposits = (deposit: QuoteInput["deposit"]) =>
      planned(planBookedCharges(request(75, { deposit }))).charges.map(
        (c) => priced(c.quote).deposit.amount,
      );
    const shop = { mode: "per_product" as const, amount: thb("2000") };
    expect(deposits({ shop, customer: { mode: "none" } })).toEqual([
      0n,
      0n,
      0n,
    ]);
    expect(
      deposits({
        shop,
        order: { mode: "fixed_per_order", amount: thb("7000") },
      }),
    ).toEqual([thb("7000"), 0n, 0n]);
    expect(deposits({ shop: { mode: "none" }, customer: shop })).toEqual([
      thb("2000"),
      0n,
      0n,
    ]);
    // ... and each vehicle's line carries it (the customer's per vehicle).
    const first = planned(
      planBookedCharges(
        request(75, { deposit: { shop: { mode: "none" }, customer: shop } }),
      ),
    ).charges[0].quote;
    expect(
      lineDeposits(depositSettingFor(first.deposit).setting, first.lines),
    ).toEqual([thb("2000")]);
  });

  it("flat-fee extras go on the first charge; time-priced extras follow each month", () => {
    const helmet = line("helmet", fixed("200"), {
      days: 75,
      vehicle: false,
      extraOf: { lineId: "scooter", includedQuantity: 0 },
    });
    const phone = line("phone", perDay(thb("10")), {
      days: 75,
      vehicle: false,
      extraOf: { lineId: "scooter", includedQuantity: 0 },
    });
    const plan = planned(
      planBookedCharges(request(75, { lines: [helmet, phone] })),
    );
    expect(plan.charges.map((c) => c.quote.lines.map((l) => l.id))).toEqual([
      ["scooter", "helmet", "phone"],
      ["scooter", "phone"],
      ["scooter", "phone"],
    ]);
  });

  it("a fixed coupon larger than the first charge is spread over the next ones (Mark, 1 Dec 2026): ฿5,000 on ฿7,400 takes ฿5,000", () => {
    const plan = planned(
      planBookedCharges(
        request(75, { coupon: coupon({ amount: thb("5000") }) }),
      ),
    );
    const id = "coupon:c1";
    const each = plan.charges.map((c) => took(c.quote, id));
    expect(each).toEqual([thb("3000"), thb("2000"), 0n]);
    expect(plan.couponAmount).toBe(thb("5000"));
    expect(plan.charges.map((c) => priced(c.quote).totals.total)).toEqual([
      0n,
      thb("1000"),
      thb("1400"),
    ]);
  });

  it("a fixed coupon larger than the whole booking takes what there is; no charge goes below 0, the deposit untouched", () => {
    const plan = planned(
      planBookedCharges(
        request(75, {
          coupon: coupon({ amount: thb("9000") }),
          deposit: { shop: { mode: "fixed_per_order", amount: thb("2000") } },
        }),
      ),
    );
    const id = "coupon:c1";
    expect(plan.couponAmount).toBe(thb("7400"));
    expect(plan.charges.map((c) => priced(c.quote).totals.total)).toEqual([
      0n,
      0n,
      0n,
    ]);
    expect(
      plan.charges.map((c) => took(c.quote, id)).reduce((a, b) => a + b, 0n),
    ).toBe(plan.couponAmount);
    expect(priced(plan.charges[0].quote).deposit.amount).toBe(thb("2000"));
  });

  it("each long rental's months run from its own pickup, also beside another long rental (Mark, 1 Dec 2026)", () => {
    const second = {
      ...line("second", bike300(), { days: 40 }),
      span: {
        start: bkk("2027-11-11"),
        end: new Date(bkk("2027-11-11").getTime() + 40 * 86_400_000),
        timeZone: BANGKOK,
      },
    };
    const plan = planned(planBookedCharges(request(75, { lines: [second] })));
    const row = (c: (typeof plan.charges)[number]) => [
      c.kind,
      c.rentalLineId,
      c.quote.lines
        .map(
          (l) =>
            `${l.id} ${l.span.start.toISOString()} ${l.span.end.toISOString()}`,
        )
        .join(" | "),
    ];
    expect(plan.charges.map(row)).toEqual([
      [
        "booking",
        null,
        `scooter ${bkk("2027-11-01").toISOString()} ${bkk("2027-12-01").toISOString()} | second ${bkk("2027-11-11").toISOString()} ${bkk("2027-12-11").toISOString()}`,
      ],
      [
        "period",
        "scooter",
        `scooter ${bkk("2027-12-01").toISOString()} ${bkk("2028-01-01").toISOString()}`,
      ],
      [
        "period",
        "second",
        `second ${bkk("2027-12-11").toISOString()} ${bkk("2027-12-21").toISOString()}`,
      ],
      [
        "period",
        "scooter",
        `scooter ${bkk("2028-01-01").toISOString()} ${bkk("2028-01-15").toISOString()}`,
      ],
    ]);
    expect(plan.charges.map((c) => c.dueAt.getTime())).toEqual(
      plan.charges.map((c) => c.start.getTime()),
    );
  });

  it("a refused coupon is answered as decideDiscounts answers it", () => {
    expect(
      planBookedCharges(request(75, { coupon: coupon({ active: false }) })),
    ).toMatchObject({
      outcome: "refused",
      reason: "not_active",
    });
  });
});
