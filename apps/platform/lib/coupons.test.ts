/**
 * The coupon's way from the database to decideDiscounts(), quote() and
 * create_order() (lib/coupons.ts, lib/staff-booking.ts, lib/coupon-save.ts).
 * tests/db/coupons.test.ts holds the same against real rows.
 */
import { describe, expect, it } from "vitest";
import { quote } from "@mango/core/quote";
import type { BookingInputs } from "./booking-inputs";
import {
  codeGiven,
  couponFoundOf,
  couponOutcomeOf,
  couponRequestOf,
  couponUseOf,
  decideFor,
  readCoupon,
  returningCustomerOf,
  type CouponInputs,
} from "./coupons";
import {
  COUPON_SAVE_REASON_CODES,
  COUPON_SAVE_REASONS,
  saveCoupon,
  type CouponSaveDb,
} from "./coupon-save";
import { quoteInputFor, type PricingInputs } from "./pricing-inputs";
import { bookAsStaff, planStaffBooking, reserveAsStaff, type StaffDb } from "./staff-booking";
import { pricedDraftOf, type PricedDraft } from "./new-order-draft";

const TENANT = "11111111-1111-4111-8111-111111111111";
const PLACE = "22222222-2222-4222-8222-222222222222";
const SCOOTER = "33333333-3333-4333-8333-333333333333";
const HELMET = "66666666-6666-4666-8666-666666666666";
const COUPON = "44444444-4444-4444-8444-444444444444";
const CUSTOMER = "55555555-5555-4555-8555-555555555555";

const start = new Date("2026-06-15T03:00:00Z");
const end = new Date("2026-06-17T03:00:00Z");
const now = new Date("2026-06-01T03:00:00Z");

const product = (
  id: string,
  type: "vehicle" | "gear",
  amount: string | null,
): PricingInputs["products"][number] => ({
  product_id: id,
  product_name: type,
  product_type: type,
  currency: "THB",
  pricing_method: amount === null ? null : "per_period",
  price_amount: amount,
  price_period: amount === null ? null : "day",
  base_amount: null,
  long_stay_day: null,
  deposit: null,
  replacement_price: null,
  taxable: false,
  tax_rate_bp: null,
  tax_profile_id: null,
  tax_profile_name: null,
  template: null,
});

/** A scooter at ฿300.00 a day and a helmet at ฿50.00 a day; coupons on. */
const pricing = (
  settings: Partial<NonNullable<PricingInputs["settings"]>> = {},
  scooter: string | null = "30000",
): PricingInputs => ({
  settings: {
    currency: "THB",
    rounding_step: null,
    tax_inclusive: true,
    coupons_enabled: true,
    deposit_mode: "none",
    deposit_percent_bp: null,
    deposit_amount: null,
    default_tax_profile_id: null,
    returning_enabled: false,
    returning_percent_bp: null,
    returning_rentals_needed: 1,
    ...settings,
  },
  products: [product(SCOOTER, "vehicle", scooter), product(HELMET, "gear", "5000")],
  seasons: [],
  extras: [],
});

const row = (
  over: Partial<NonNullable<CouponInputs["coupon"]>> = {},
  uses = { total: 0, customer: 0 },
): CouponInputs => ({
  coupon: {
    id: COUPON,
    code: "SAVE200",
    name: "Two hundred off",
    currency: "THB",
    kind: "fixed",
    percent_bp: null,
    amount: "20000",
    all_products: false,
    product_ids: [SCOOTER],
    valid_from: "2026-01-01",
    valid_to: null,
    pickup_from: null,
    pickup_to: null,
    min_days: null,
    min_spend: "50000",
    max_uses: 3,
    max_uses_per_customer: 1,
    channels: ["staff", "booking_page"],
    with_returning_discount: true,
    with_season_discount: true,
    active: true,
    archived: false,
    ...over,
  },
  uses,
});

const invoice = (inputs: PricingInputs) =>
  quoteInputFor(inputs, [
    {
      id: "0",
      productId: SCOOTER,
      quantity: 1,
      span: { start, end, timeZone: "Asia/Bangkok" },
    },
    {
      id: "1",
      productId: HELMET,
      quantity: 2,
      span: { start, end, timeZone: "Asia/Bangkok" },
    },
  ]);

const ask = (
  inputs: PricingInputs,
  more: Partial<Parameters<typeof decideFor>[0]> = {},
) =>
  decideFor({
    pricing: inputs,
    quote: invoice(inputs),
    now,
    timeZone: "Asia/Bangkok",
    channel: "walk_in",
    ...more,
  });

describe("from platform.coupon_inputs() to decideDiscounts()", () => {
  it("couponFoundOf(): every setting under its name, amounts as bigint, and the uses", () => {
    expect(couponFoundOf(row({}, { total: 2, customer: 1 }))).toEqual({
      settings: {
        id: COUPON,
        code: "SAVE200",
        currency: "THB",
        kind: "fixed",
        percentBp: null,
        amount: BigInt(20000),
        allProducts: false,
        productIds: [SCOOTER],
        validFrom: "2026-01-01",
        validTo: null,
        pickupFrom: null,
        pickupTo: null,
        minDays: null,
        minSpend: BigInt(50000),
        maxUses: 3,
        maxUsesPerCustomer: 1,
        channels: ["staff", "booking_page"],
        withReturningDiscount: true,
        withSeasonDiscount: true,
        active: true,
        archived: false,
      },
      uses: { total: 2, customer: 1 },
    });
    expect(couponFoundOf({ coupon: null, uses: null })).toBeNull();
    expect(couponFoundOf(null)).toBeNull();
    // An amount that is not a string of digits is not money.
    expect(() => couponFoundOf(row({ amount: "200.00" }))).toThrow(RangeError);
  });

  it("returningCustomerOf(): the three settings; never saved, or no percentage, is off", () => {
    expect(returningCustomerOf(null)).toBeNull();
    expect(returningCustomerOf(pricing().settings)).toBeNull();
    expect(
      returningCustomerOf(
        pricing({
          returning_enabled: true,
          returning_percent_bp: 1000,
          returning_rentals_needed: 3,
        }).settings,
      ),
    ).toEqual({ enabled: true, percentBp: 1000, completedRentalsNeeded: 3 });
    // A read from before stage 8 has none of the three.
    const old = { ...pricing().settings! };
    delete old.returning_enabled;
    delete old.returning_percent_bp;
    delete old.returning_rentals_needed;
    expect(returningCustomerOf(old)).toBeNull();
  });

  it("codeGiven(): something must be left of it once spaces and invisible characters are gone", () => {
    expect(codeGiven("save200")).toBe(true);
    for (const empty of [undefined, null, "", "   ", "\u00a0\u200b\t"]) {
      expect(codeGiven(empty), JSON.stringify(empty)).toBe(false);
    }
  });

  it("readCoupon(): one call, the code as typed; the booking priced again and the customer are passed; an error is thrown with its code", async () => {
    const calls: Record<string, unknown>[] = [];
    const answer = row();
    const db = {
      rpc(_fn: "coupon_inputs", args: Record<string, unknown>) {
        calls.push(args);
        return Promise.resolve({ data: answer, error: null });
      },
    };
    expect(await readCoupon(db, TENANT, " save 200 ")).toBe(answer);
    await readCoupon(db, TENANT, "x", { bookingId: "b", customerId: CUSTOMER });
    expect(calls).toEqual([
      {
        p_tenant_id: TENANT,
        p_code: " save 200 ",
        p_booking_id: null,
        p_customer_id: null,
      },
      {
        p_tenant_id: TENANT,
        p_code: "x",
        p_booking_id: "b",
        p_customer_id: CUSTOMER,
      },
    ]);
    await expect(
      readCoupon(
        {
          rpc: () =>
            Promise.resolve({
              data: null,
              error: { code: "57014", message: "timeout" },
            }),
        },
        TENANT,
        "x",
      ),
    ).rejects.toMatchObject({ code: "57014" });
  });
});

describe("a code that could not be a coupon's is never sent to the database", () => {
  const nul = `SAVE${String.fromCharCode(0)}10`;
  const surrogate = `SAVE${String.fromCharCode(0xd83c)}10`;
  const never = {
    rpc(): never {
      throw new Error("coupon_inputs() was called");
    },
  };

  it("readCoupon(): a NUL, a lone surrogate, a hyphen, a sharp s, 41 letters: no call, and no coupon", async () => {
    for (const typed of [
      nul,
      surrogate,
      "summer-10",
      `stra${String.fromCharCode(0xdf)}e`,
      "a".repeat(41),
    ]) {
      expect(
        await readCoupon(never, TENANT, typed, { bookingId: "b" }),
        JSON.stringify(typed),
      ).toEqual({ coupon: null, uses: null });
    }
  });

  it("decideFor() then answers unknown for it, and the price is the one without a code", async () => {
    const inputs = pricing();
    for (const typed of [nul, surrogate]) {
      const decided = ask(inputs, {
        code: typed,
        coupon: await readCoupon(never, TENANT, typed),
      });
      expect(decided.decision).toMatchObject({
        outcome: "refused",
        reason: "unknown",
      });
    }
  });

  it("bookAsStaff(): the booking is refused with coupon_refused, unknown; nothing is read for the code and no order is made", async () => {
    for (const typed of [nul, surrogate]) {
      const s = staffDb({});
      expect(
        await bookAsStaff(s.db, TENANT, counter({ couponCode: typed })),
      ).toEqual({ ok: false, reason: "coupon_refused", coupon: "unknown" });
      expect(s.called().sort()).toEqual(["booking_inputs", "pricing_inputs"]);
    }
  });
});

describe("decideFor() and what create_order() is handed", () => {
  it("a coupon for the scooter alone: taken on its line, and the use is what the quote says it took", () => {
    const inputs = pricing();
    const decided = ask(inputs, { code: "save 200", coupon: row() });
    expect(decided.decision.outcome).toBe("decided");
    const priced = quote(decided.quote);
    if (!priced.ok) throw new Error("not priced");
    // ฿600 for the scooter less ฿200; the helmets (2 × 2 days × ฿50) as they are.
    expect(priced.lines.map((line) => line.amount)).toEqual([
      BigInt(40000),
      BigInt(20000),
    ]);
    const use = couponUseOf(decided.decision, priced);
    expect(use).toEqual({ couponId: COUPON, amount: BigInt(20000) });
    expect(couponRequestOf(use!)).toEqual({
      coupon_id: COUPON,
      amount: "20000",
    });
    // Whose use it is, is the order's customer: the coupon carries no
    // customer of its own, in the use or in the request.
    expect(Object.keys(use!).sort()).toEqual(["amount", "couponId"]);
    expect(Object.keys(couponRequestOf(use!)).sort()).toEqual([
      "amount",
      "coupon_id",
    ]);
    expect(couponOutcomeOf(decided.decision)).toMatchObject({
      applied: true,
      code: "SAVE200",
    });
  });

  it("the amount is added up from the quote's lines by the coupon's discount id: a percentage over two lines beside the returning-customer discount", () => {
    const inputs = pricing({
      returning_enabled: true,
      returning_percent_bp: 1000,
    });
    const decided = ask(inputs, {
      code: "SAVE200",
      coupon: row({
        kind: "percent",
        percent_bp: 2000,
        amount: null,
        all_products: true,
        product_ids: [],
        min_spend: null,
      }),
      completedRentals: 1,
    });
    const priced = quote(decided.quote);
    if (!priced.ok) throw new Error("not priced");
    // 10% returning first: ฿540 and ฿180 left; then 20%: ฿108 and ฿36.
    expect(couponUseOf(decided.decision, priced)!.amount).toBe(BigInt(14400));
    expect(priced.totals.discount).toBe(BigInt(8000 + 14400));
  });

  it("refused: the reason, the price without the code, and no use", () => {
    const inputs = pricing();
    const decided = ask(inputs, {
      code: "SAVE200",
      coupon: row({}, { total: 3, customer: 0 }),
    });
    expect(decided.decision).toMatchObject({
      outcome: "refused",
      reason: "used_up",
    });
    const priced = quote(decided.quote);
    if (!priced.ok) throw new Error("not priced");
    expect(priced.totals.discount).toBe(BigInt(0));
    expect(couponUseOf(decided.decision, priced)).toBeNull();
    expect(couponOutcomeOf(decided.decision)).toBeNull();
    // A code the shop does not have.
    expect(
      ask(inputs, { code: "NOPE", coupon: { coupon: null, uses: null } })
        .decision,
    ).toMatchObject({ outcome: "refused", reason: "unknown" });
  });

  it("not applied (it would take nothing, or the returning discount is better): no use to write", () => {
    // The scooter is free with the 100% returning discount it stacks on.
    const inputs = pricing({
      returning_enabled: true,
      returning_percent_bp: 10000,
    });
    const decided = ask(inputs, {
      code: "SAVE200",
      coupon: row({ min_spend: null }),
      completedRentals: 1,
    });
    expect(couponOutcomeOf(decided.decision)).toMatchObject({
      applied: false,
      because: "takes_nothing",
    });
    const priced = quote(decided.quote);
    if (!priced.ok) throw new Error("not priced");
    expect(couponUseOf(decided.decision, priced)).toBeNull();
  });

  it("no code: decided with no coupon; a line with no price is left for quote() to name", () => {
    const decided = ask(pricing());
    expect(decided.decision).toMatchObject({ outcome: "decided", coupon: null });
    const unpriced = pricing({}, null);
    const stuck = ask(unpriced, { code: "SAVE200", coupon: row() });
    expect(stuck.decision.outcome).toBe("cant_price");
    expect(stuck.quote).toEqual(invoice(unpriced));
  });
});

// ------------------------------------------------------------- staff path

type Reply = {
  data: unknown;
  error: { code?: string; message: string } | null;
};

const bookingInputs = {
  location: { id: PLACE, timezone: "Asia/Bangkok" },
  // Which products are vehicles: a line for N of those is sent as N.
  products: [
    { product_id: SCOOTER, type: "vehicle" },
    { product_id: HELMET, type: "gear" },
  ],
} as unknown as BookingInputs;

type SentOrder = {
  lines: Record<string, unknown>[];
  coupon?: unknown;
  charges?: unknown[];
};

function staffDb(scene: {
  pricing?: PricingInputs;
  coupon?: CouponInputs;
  reserve?: Reply;
  /** customer_completed_rentals()'s count for the order's customer. */
  completed?: number;
}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const db: StaffDb = {
    // The shop's charge rules: no rows, the defaults.
    from: () => ({
      select: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }),
    }),
    rpc(fn, args) {
      calls.push({ fn, args });
      const answers: Record<string, Reply> = {
        booking_inputs: { data: bookingInputs, error: null },
        pricing_inputs: { data: scene.pricing ?? pricing(), error: null },
        coupon_inputs: {
          data: scene.coupon ?? { coupon: null, uses: null },
          error: null,
        },
        customer_completed_rentals: {
          data: { ok: true, completed_rentals: scene.completed ?? 0 },
          error: null,
        },
        // One rental for every line it was sent, as the database answers.
        create_order: scene.reserve ?? {
          data: {
            ok: true,
            order_id: "b-1",
            number: 7,
            code: "ABCDEF",
            status: "booked",
            lines: (
              (args.p_order as { lines?: unknown[] } | undefined)?.lines ?? []
            ).map((_, index) => ({
              rental_id: `n-${index + 1}`,
              reservation_id: `r-${index + 1}`,
              unit_ids: [`u-${index + 1}`],
              shortage: 0,
            })),
          },
          error: null,
        },
      };
      return Promise.resolve(answers[fn]);
    },
  };
  const called = () => calls.map((call) => call.fn);
  return { db, calls, called };
}

const counter = (over: Partial<Parameters<typeof bookAsStaff>[2]> = {}) => ({
  channel: "walk_in" as const,
  locationId: PLACE,
  lines: [{ productId: SCOOTER, start, end, quantity: 1 }],
  now,
  ...over,
});

describe("bookAsStaff(): a counter booking with a coupon", () => {
  it("a good code: decided, priced by quote(), and create_order() is handed the coupon with what it took and the booking charge, as the member", async () => {
    const s = staffDb({ coupon: row() });
    const answer = await bookAsStaff(
      s.db,
      TENANT,
      counter({ couponCode: "save200", customerId: CUSTOMER }),
    );
    expect(s.called().at(-1)).toBe("create_order");
    expect(s.called().slice(0, -1).sort()).toEqual([
      "booking_inputs",
      "coupon_inputs",
      "customer_completed_rentals",
      "pricing_inputs",
    ]);
    // The customer's completed rentals are read for the order's customer
    // (stage 12), as the member.
    expect(
      s.calls.find((call) => call.fn === "customer_completed_rentals")!.args,
    ).toEqual({ p_tenant_id: TENANT, p_customer_id: CUSTOMER });
    // The uses counted beside the total are the order's customer's.
    expect(
      s.calls.find((call) => call.fn === "coupon_inputs")!.args,
    ).toMatchObject({ p_code: "save200", p_customer_id: CUSTOMER });
    if (!answer.ok) throw new Error(answer.reason);
    expect(answer.quote.totals.total).toBe(BigInt(40000));
    expect(answer.coupon).toMatchObject({ applied: true, couponId: COUPON });
    // The order under the booking's names, one entry per line asked for.
    expect(answer).toMatchObject({
      booking_id: "b-1",
      number: 7,
      code: "ABCDEF",
      status: "booked",
      lines: [
        {
          reservation_id: "r-1",
          rental_ids: ["n-1"],
          unit_ids: ["u-1"],
          shortage: 0,
        },
      ],
    });
    expect(answer).not.toHaveProperty("order_id");
    expect(s.calls.at(-1)!.args).toEqual({
      p_tenant_id: TENANT,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        // Whose use the coupon's is: the order's customer, said once.
        customer_id: CUSTOMER,
        lines: [
          {
            product_id: SCOOTER,
            location_id: PLACE,
            starts_at: start.toISOString(),
            ends_at: end.toISOString(),
            quantity: 1,
          },
        ],
        coupon: { coupon_id: COUPON, amount: "20000" },
        // The booking charge: the quote's snapshot, amounts as digits.
        charges: [
          expect.objectContaining({
            kind: "booking",
            priced_at: now.toISOString(),
            total: "40000",
            tax_total: "0",
            deposit: "0",
            lines: [
              expect.objectContaining({
                rental: 0,
                kind: "period",
                product_id: SCOOTER,
                product_type: "vehicle",
                quantity: 1,
                list_price: "60000",
                discount_total: "20000",
                amount: "40000",
                tax_amount: "0",
              }),
            ],
          }),
        ],
      },
    });
  });

  it("two scooters and their helmets: priced as two lines, sent as one rental per bike, the helmets with the first bike, and answered as the two lines asked for", async () => {
    const s = staffDb({});
    const answer = await bookAsStaff(
      s.db,
      TENANT,
      counter({
        hold: true,
        lines: [
          { productId: SCOOTER, start, end, quantity: 2 },
          { productId: HELMET, start, end, quantity: 2, parent: 0 },
          { productId: SCOOTER, start, end, quantity: 1 },
        ],
      }),
    );
    const sent = s.calls.at(-1)!.args.p_order as SentOrder & {
      action: string;
    };
    expect(sent.action).toBe("hold");
    const span = {
      location_id: PLACE,
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
    };
    expect(sent.lines).toEqual([
      { product_id: SCOOTER, ...span, quantity: 1 },
      { product_id: SCOOTER, ...span, quantity: 1 },
      { product_id: HELMET, ...span, quantity: 2, parent: 0 },
      { product_id: SCOOTER, ...span, quantity: 1 },
    ]);
    // One charge. A vehicle line for N bikes is billed one line per bike,
    // each naming its own rental (§14, stage 5); the helmets stay one line,
    // on their line's first rental.
    expect(sent.charges).toEqual([
      expect.objectContaining({
        kind: "booking",
        total: "200000",
        lines: [
          expect.objectContaining({ rental: 0, quantity: 1, amount: "60000" }),
          expect.objectContaining({ rental: 1, quantity: 1, amount: "60000" }),
          expect.objectContaining({ rental: 2, quantity: 2, amount: "20000" }),
          expect.objectContaining({ rental: 3, quantity: 1, amount: "60000" }),
        ],
      }),
    ]);
    if (!answer.ok) throw new Error(answer.reason);
    expect(answer.quote.lines).toHaveLength(3);
    expect(answer.quote.totals.total).toBe(BigInt(200000));
    expect(answer.lines).toEqual([
      {
        reservation_id: "r-1",
        rental_ids: ["n-1", "n-2"],
        unit_ids: ["u-1", "u-2"],
        shortage: 0,
      },
      {
        reservation_id: "r-3",
        rental_ids: ["n-3"],
        unit_ids: ["u-3"],
        shortage: 0,
      },
      {
        reservation_id: "r-4",
        rental_ids: ["n-4"],
        unit_ids: ["u-4"],
        shortage: 0,
      },
    ]);

    // A refusal names the caller's line, not the rental's place in what was sent.
    const refused = staffDb({
      reserve: {
        data: { ok: false, reason: "unavailable", line: 3 },
        error: null,
      },
    });
    expect(
      await bookAsStaff(
        refused.db,
        TENANT,
        counter({
          lines: [
            { productId: SCOOTER, start, end, quantity: 2 },
            { productId: HELMET, start, end, quantity: 2, parent: 0 },
            { productId: SCOOTER, start, end, quantity: 1 },
          ],
        }),
      ),
    ).toEqual({ ok: false, reason: "unavailable", line: 2 });
  });

  it("no code: the coupon is never read and create_order() is sent none; a staff discount still prices", async () => {
    const s = staffDb({});
    const answer = await bookAsStaff(
      s.db,
      TENANT,
      counter({
        discounts: [
          { id: "staff", source: "staff", lines: "all", amount: BigInt(10000) },
        ],
      }),
    );
    expect(s.called()).not.toContain("coupon_inputs");
    if (!answer.ok) throw new Error(answer.reason);
    expect(answer.coupon).toBeNull();
    expect(answer.quote.totals.total).toBe(BigInt(50000));
    const sent = s.calls.at(-1)!.args.p_order as SentOrder;
    expect(sent).not.toHaveProperty("coupon");
    // No customer was named, so none is sent; the charge is what was priced.
    expect(sent).not.toHaveProperty("customer_id");
    expect(sent.charges).toEqual([
      expect.objectContaining({ kind: "booking", total: "50000" }),
    ]);
  });

  it("a refused code books nothing and says why; a product with no price books nothing", async () => {
    const refused = staffDb({ coupon: row({ channels: ["booking_page"] }) });
    expect(
      await bookAsStaff(refused.db, TENANT, counter({ couponCode: "SAVE200" })),
    ).toEqual({ ok: false, reason: "coupon_refused", coupon: "wrong_channel" });
    expect(refused.called()).not.toContain("create_order");

    const unpriced = staffDb({ pricing: pricing({}, null) });
    expect(await bookAsStaff(unpriced.db, TENANT, counter())).toEqual({
      ok: false,
      reason: "cant_be_priced",
      line: 0,
    });
    expect(unpriced.called()).not.toContain("create_order");
  });

  it("what create_order() answers is passed on: used up or changed under the lock, or no customer to count for; a lock not had in time, or a deadlock Postgres broke, is try_again", async () => {
    for (const reason of [
      "coupon_used_up",
      "coupon_not_valid",
      "customer_needed",
    ]) {
      const s = staffDb({
        coupon: row(),
        reserve: { data: { ok: false, reason, line: null }, error: null },
      });
      expect(
        await bookAsStaff(s.db, TENANT, counter({ couponCode: "SAVE200" })),
      ).toEqual({ ok: false, reason, line: null });
    }
    for (const code of ["55P03", "57014", "40P01"]) {
      const s = staffDb({
        coupon: row(),
        reserve: { data: null, error: { code, message: "timeout" } },
      });
      expect(
        await bookAsStaff(s.db, TENANT, counter({ couponCode: "SAVE200" })),
      ).toEqual({ ok: false, reason: "try_again" });
    }
  });

  it("reserveAsStaff() sends a coupon only when it is given one", async () => {
    const s = staffDb({});
    const line = { productId: SCOOTER, locationId: PLACE, start, end, quantity: 1 };
    await reserveAsStaff(s.db, TENANT, { channel: "phone", lines: [line] });
    await reserveAsStaff(s.db, TENANT, {
      channel: "phone",
      lines: [line],
      coupon: null,
    });
    await reserveAsStaff(s.db, TENANT, {
      channel: "phone",
      lines: [line],
      coupon: { couponId: COUPON, amount: BigInt(1) },
    });
    expect(s.called()).toEqual(["create_order", "create_order", "create_order"]);
    const sent = s.calls.map(
      (call) => (call.args.p_order as SentOrder).coupon,
    );
    expect(sent).toEqual([
      undefined,
      undefined,
      { coupon_id: COUPON, amount: "1" },
    ]);
  });
});

// ------------------------------------------------------------ save_coupon

describe("saveCoupon(): the answers of platform.save_coupon()", () => {
  const db = (reply: Reply) => {
    const calls: unknown[] = [];
    const client: CouponSaveDb = {
      rpc(fn, args) {
        calls.push([fn, args]);
        return Promise.resolve(reply);
      },
    };
    return { client, calls };
  };

  it("saved: the coupon as the database answers it, sent under the database's names", async () => {
    const saved = { id: COUPON, code: "SUMMER10", product_ids: [] };
    const s = db({ data: saved, error: null });
    expect(
      await saveCoupon(s.client, TENANT, {
        code: "summer 10",
        kind: "percent",
        percent_bp: 1000,
      }),
    ).toEqual({ ok: true, coupon: saved });
    expect(s.calls).toEqual([
      [
        "save_coupon",
        {
          p_tenant_id: TENANT,
          p_coupon: { code: "summer 10", kind: "percent", percent_bp: 1000 },
        },
      ],
    ]);
  });

  it("a lock that could not be had in time (55P03), a statement the API ended (57014), or a deadlock Postgres broke (40P01), is try_again: nothing was written", async () => {
    for (const code of ["55P03", "57014", "40P01"]) {
      expect(
        await saveCoupon(
          db({ data: null, error: { code, message: "canceling statement" } })
            .client,
          TENANT,
          { id: COUPON, active: false },
        ),
      ).toEqual({ ok: false, reason: "try_again" });
    }
  });

  it("each refusal the database names is an answer; anything else is thrown with its code", async () => {
    expect(COUPON_SAVE_REASONS).toEqual([
      "only_owner_or_manager",
      "invalid_coupon",
      "invalid_code",
      "code_taken",
      "coupon_not_found",
      "product_not_found",
    ]);
    // Each under the code save_coupon() raises it with (Neon step 5.5).
    for (const reason of COUPON_SAVE_REASONS) {
      const code = COUPON_SAVE_REASON_CODES[reason][0];
      expect(
        await saveCoupon(
          db({ data: null, error: { code, message: reason } }).client,
          TENANT,
          {},
        ),
      ).toEqual({ ok: false, reason });
    }
    await expect(
      saveCoupon(
        db({ data: null, error: { code: "23514", message: "check" } }).client,
        TENANT,
        {},
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("bookAsStaff(): the shop's charge rules changed before the save (review of PR 150, S2)", () => {
  it("is refused charge_rules_changed, sent once: never priced again and saved behind staff's back", async () => {
    const s = staffDb({
      reserve: { data: null, error: { code: "P0001", message: "charge_rules_changed" } },
    });
    const answer = await bookAsStaff(s.db, TENANT, counter());
    expect(answer).toMatchObject({ ok: false, reason: "charge_rules_changed" });
    expect(s.called().filter((fn) => fn === "create_order")).toHaveLength(1);
  });
});

// Issue 153: New order sends back the figures it showed (its PricedDraft),
// and bookAsStaff() compares them with what it prices now, every field,
// before create_order(): any difference is total_changed with nothing
// sent. Without them (the database tests' bookings) it books as before.
describe("bookAsStaff(): the figures New order showed (issue 153)", () => {
  /** What New order showed for `booking`: its PricedDraft, priced as the screen prices it. */
  async function shownFor(
    booking: ReturnType<typeof counter>,
    scene: Parameters<typeof staffDb>[0] = {},
  ): Promise<PricedDraft> {
    const planned = await planStaffBooking(staffDb(scene).db, TENANT, booking);
    if (!planned.ok) throw new Error(planned.reason);
    return pricedDraftOf(planned, booking);
  }

  it("the figures it prices now: create_order() is sent, once", async () => {
    const booking = counter({ couponCode: "save200", customerId: CUSTOMER });
    const shown = await shownFor(booking, { coupon: row() });
    const s = staffDb({ coupon: row() });
    expect(shown.total).toBe(40000);
    const answer = await bookAsStaff(s.db, TENANT, { ...booking, shown });
    expect(answer).toMatchObject({ ok: true });
    expect(s.called().filter((fn) => fn === "create_order")).toHaveLength(1);
  });

  it("any figure other than shown, one at a time: total_changed, create_order() never called", async () => {
    const booking = counter();
    const shown = await shownFor(booking);
    const changed: [string, PricedDraft][] = [
      ["total", { ...shown, total: shown.total + 1 }],
      ["net", { ...shown, net: shown.net + 1 }],
      ["vat", { ...shown, vat: [{ rateBp: 700, amount: 1 }] }],
      ["taxInclusive", { ...shown, taxInclusive: !shown.taxInclusive }],
      ["deposit", { ...shown, deposit: shown.deposit + 1 }],
      ["returning", { ...shown, returning: 1 }],
      ["coupon", { ...shown, coupon: { applied: false, amount: 0 } }],
      ["a line's amount", { ...shown, lines: [{ ...shown.lines[0], amount: shown.lines[0].amount + 1 }] }],
      ["a line's list price", { ...shown, lines: [{ ...shown.lines[0], listPrice: shown.lines[0].listPrice + 1 }] }],
      ["a line's discount", { ...shown, lines: [{ ...shown.lines[0], discount: 1 }] }],
      ["a charge's total", { ...shown, charges: [{ ...shown.charges[0], total: shown.charges[0].total + 1 }] }],
      ["a charge's kind", { ...shown, charges: [{ ...shown.charges[0], kind: "period" }] }],
      ["a charge's due date", { ...shown, charges: [{ ...shown.charges[0], dueAt: now.toISOString() }] }],
      ["a charge's line", { ...shown, charges: [{ ...shown.charges[0], line: 0 }] }],
      ["a charge's month", { ...shown, charges: [{ ...shown.charges[0], month: 2 }] }],
      ["a charge more", { ...shown, charges: [...shown.charges, shown.charges[0]] }],
    ];
    for (const [what, figures] of changed) {
      const s = staffDb({});
      expect(await bookAsStaff(s.db, TENANT, { ...booking, shown: figures }), what).toEqual({
        ok: false,
        reason: "total_changed",
      });
      expect(s.called(), what).not.toContain("create_order");
    }
  });

  it("issue 245 item 4: one entry more in lines, vat or charges than it prices (a copy, or a ฿0 one): total_changed, create_order() never called", async () => {
    const booking = counter();
    const shown = await shownFor(booking);
    const longer: [string, PricedDraft][] = [
      ["a line more (a copy)", { ...shown, lines: [...shown.lines, shown.lines[0]] }],
      ["a line more (฿0)", { ...shown, lines: [...shown.lines, { amount: 0, listPrice: 0, discount: 0 }] }],
      ["a VAT rate more (฿0)", { ...shown, vat: [...shown.vat, { rateBp: 700, amount: 0 }] }],
      ["a VAT rate more (a copy)", { ...shown, vat: [...shown.vat, ...(shown.vat.length ? [shown.vat[0]] : [{ rateBp: 0, amount: 0 }])] }],
      ["a charge more (a copy)", { ...shown, charges: [...shown.charges, shown.charges[0]] }],
      ["a charge more (฿0)", { ...shown, charges: [...shown.charges, { ...shown.charges[0], total: 0 }] }],
    ];
    for (const [what, figures] of longer) {
      const s = staffDb({});
      expect(await bookAsStaff(s.db, TENANT, { ...booking, shown: figures }), what).toEqual({
        ok: false,
        reason: "total_changed",
      });
      expect(s.called(), what).not.toContain("create_order");
    }
  });

  it("a price changed after the preview (the scooter ฿300 a day to ฿350): total_changed, nothing sent", async () => {
    const booking = counter();
    const shown = await shownFor(booking);
    expect(shown.total).toBe(60000);
    const s = staffDb({ pricing: pricing({}, "35000") });
    expect(await bookAsStaff(s.db, TENANT, { ...booking, shown })).toEqual({
      ok: false,
      reason: "total_changed",
    });
    expect(s.called()).not.toContain("create_order");
  });

  it("without figures (the database tests' bookings): booked as before", async () => {
    const s = staffDb({});
    expect(await bookAsStaff(s.db, TENANT, counter())).toMatchObject({ ok: true });
    expect(s.called().at(-1)).toBe("create_order");
  });
});

// ------------------------------------------------------------- issue 278

/**
 * Issue 278, item 1 (Mark, 16 Dec 2026): New order compares the coupon and
 * the returning-customer discount (which can't be combined with it) on the
 * prices as they would be stored, after the staff price change, never on
 * list prices. A staff price on New order is the line's final price. On a
 * tie the returning discount wins, as at any booking (Mark, decision 1). A
 * typed price may be above what the line comes to, and above the list (Mark,
 * 25 Dec 2026, in place of decision 2). Scooter (A) and
 * helmet (B) at ฿300 a day each, 3 days (฿900 each), returning 10%.
 */
describe("issue 278: New order compares the coupon and the returning discount on the prices as stored", () => {
  const A = SCOOTER;
  const B = HELMET;
  const DAY_MS = 86_400_000;
  const threeDays = new Date(start.getTime() + 3 * DAY_MS);
  const twoMonths = new Date("2026-08-15T03:00:00Z");

  const priced = (period: "day" | "month", amount: string): PricingInputs => ({
    ...pricing({ returning_enabled: true, returning_percent_bp: 1000, returning_rentals_needed: 1 }),
    products: [
      { ...product(A, "vehicle", amount), price_period: period },
      { ...product(B, "gear", amount), price_period: period },
    ],
  });
  /** A coupon that can't be combined with the returning discount, on `on`'s product only. */
  const separate = (on: string, kind: { amount: string } | { percentBp: number }) =>
    row({
      ...("amount" in kind
        ? { kind: "fixed", amount: kind.amount, percent_bp: null }
        : { kind: "percent", amount: null, percent_bp: kind.percentBp }),
      product_ids: [on],
      min_spend: null,
      max_uses: null,
      max_uses_per_customer: null,
      with_returning_discount: false,
    });

  /** New order for a returning customer: A and B, A's price typed when `typedA` is given. */
  async function newOrder(o: {
    coupon?: CouponInputs;
    typedA?: number;
    period?: "day" | "month";
    amount?: string;
    end?: Date;
  }) {
    const s = staffDb({
      pricing: priced(o.period ?? "day", o.amount ?? "30000"),
      ...(o.coupon ? { coupon: o.coupon } : {}),
      completed: 1,
    });
    const until = o.end ?? threeDays;
    const planned = await planStaffBooking(s.db, TENANT, {
      ...counter({
        customerId: CUSTOMER,
        ...(o.coupon ? { couponCode: "SAVE200" } : {}),
        lines: [
          { productId: A, start, end: until, quantity: 1 },
          { productId: B, start, end: until, quantity: 1 },
        ],
      }),
      ...(o.typedA !== undefined ? { priceChanges: [{ line: 0, amount: BigInt(o.typedA), reason: "" }] } : {}),
    });
    if (!planned.ok) return planned.reason;
    return {
      total: planned.charges.reduce((sum, c) => sum + Number(c.total), 0),
      coupon: planned.couponUse ? Number(planned.couponUse.amount) : null,
    };
  }

  it("฿170 on B, A typed ฿450: ฿1,180 with the coupon (1,180 vs 1,260), not ฿1,260 decided on list prices", async () => {
    expect(await newOrder({ coupon: separate(B, { amount: "17000" }), typedA: 45000 })).toEqual({
      total: 118000,
      coupon: 17000,
    });
  });

  it("฿90 on B, A typed ฿450: a tie (1,260 vs 1,260), the returning discount wins: ฿1,260, the coupon not used (a pin that can't be red)", async () => {
    expect(await newOrder({ coupon: separate(B, { amount: "9000" }), typedA: 45000 })).toEqual({
      total: 126000,
      coupon: null,
    });
  });

  it("฿200 on A itself, A typed ฿450: the returning discount, ฿1,260 (1,350 vs 1,260), not ฿1,350 with the coupon", async () => {
    expect(await newOrder({ coupon: separate(A, { amount: "20000" }), typedA: 45000 })).toEqual({
      total: 126000,
      coupon: null,
    });
  });

  it("A typed ฿0, ฿170 on B: ฿730 with the coupon (730 vs 810), not ฿810", async () => {
    expect(await newOrder({ coupon: separate(B, { amount: "17000" }), typedA: 0 })).toEqual({
      total: 73000,
      coupon: 17000,
    });
  });

  it("A typed ฿880 (above A with the returning discount, ฿810), ฿170 on B: ฿1,610 with the coupon (1,610 vs 1,690)", async () => {
    expect(await newOrder({ coupon: separate(B, { amount: "17000" }), typedA: 88000 })).toEqual({
      total: 161000,
      coupon: 17000,
    });
  });

  it("A typed ฿950, above its list price: ฿1,680 with the coupon (1,680 vs 1,760)", async () => {
    expect(await newOrder({ coupon: separate(B, { amount: "17000" }), typedA: 95000 })).toEqual({
      total: 168000,
      coupon: 17000,
    });
  });

  it("A typed at eleven times its price is taken, a satang more is price_over_limit", async () => {
    expect(await newOrder({ typedA: 81000 * 11 })).toMatchObject({ total: 81000 * 12 });
    expect(await newOrder({ typedA: 81000 * 11 + 1 })).toBe("price_over_limit");
  });

  it("a 16% coupon on B, A typed ฿450: ฿1,206 with the coupon (1,206 vs 1,260), not ฿1,260", async () => {
    expect(await newOrder({ coupon: separate(B, { percentBp: 1600 }), typedA: 45000 })).toEqual({
      total: 120600,
      coupon: 14400,
    });
  });

  it("a monthly rate, 2 months at ฿6,000 each, A typed ฿6,000, ฿2,000 on B: ฿16,000 with the coupon, not ฿16,800", async () => {
    expect(
      await newOrder({
        coupon: separate(B, { amount: "200000" }),
        typedA: 600000,
        period: "month",
        amount: "600000",
        end: twoMonths,
      }),
    ).toEqual({ total: 1600000, coupon: 200000 });
  });

  it("no staff price change, ฿170 on B: decided as before, the returning discount, ฿1,620 (a pin that can't be red)", async () => {
    expect(await newOrder({ coupon: separate(B, { amount: "17000" }) })).toEqual({
      total: 162000,
      coupon: null,
    });
  });
});

// The pencil on New order (one-order-page.md, part F): staff type the price
// per day (or month) the line shows; the line's total is worked out here.
describe("a price typed per day or month", () => {
  const DAY_MS = 86_400_000;
  const until = (days: number) => new Date(start.getTime() + days * DAY_MS);
  async function typed(
    price: { each: number; per: "hour" | "day" | "week" | "month" | "rental" },
    o: { end?: Date; period?: "day" | "month"; amount?: string; completed?: number } = {},
  ) {
    const s = staffDb({
      pricing: {
        ...pricing({ returning_enabled: true, returning_percent_bp: 1000, returning_rentals_needed: 1 }),
        products: [{ ...product(SCOOTER, "vehicle", o.amount ?? "30000"), price_period: o.period ?? "day" }],
      },
      completed: o.completed ?? 0,
    });
    const planned = await planStaffBooking(s.db, TENANT, {
      ...counter({
        customerId: CUSTOMER,
        lines: [{ productId: SCOOTER, start, end: o.end ?? until(3), quantity: 1 }],
      }),
      priceChanges: [{ line: 0, each: BigInt(price.each), per: price.per, reason: "" }],
    });
    // Refused: what the line's price is for comes along, so that its pencil stays.
    if (!planned.ok) return { reason: planned.reason, line: planned.line, unit: planned.units?.[0] };
    return {
      total: planned.charges.reduce((sum, c) => sum + Number(c.total), 0),
      changed: planned.charges.some((c) => c.lines.some((l) => "price_changed" in l && l.price_changed)),
      unit: planned.units[0],
    };
  }

  it("฿250 instead of ฿300 a day, 3 days: ฿750; 5 days: ฿1,250", async () => {
    expect(await typed({ each: 25_000, per: "day" })).toMatchObject({ total: 75_000, changed: true });
    expect(await typed({ each: 25_000, per: "day" }, { end: until(5) })).toMatchObject({ total: 125_000 });
  });
  it("the unit says what the line came to before the change", async () => {
    expect((await typed({ each: 25_000, per: "day" })).unit).toMatchObject({ per: "day", count: 3, before: 90_000 });
  });
  it("the price it has now: no change", async () => {
    expect(await typed({ each: 30_000, per: "day" })).toMatchObject({ total: 90_000, changed: false });
    // With 10% off for a returning customer it is ฿270 now.
    expect(await typed({ each: 27_000, per: "day" }, { completed: 1 })).toMatchObject({ total: 81_000, changed: false });
  });
  it("higher: ฿350 instead of ฿300 a day is a change too; the list price for a returning customer as well", async () => {
    expect(await typed({ each: 35_000, per: "day" })).toMatchObject({ total: 105_000, changed: true });
    expect(await typed({ each: 30_000, per: "day" }, { completed: 1 })).toMatchObject({
      total: 90_000,
      changed: true,
      unit: { per: "day", before: 81_000 },
    });
  });
  it("more than eleven times the price: refused, naming the line", async () => {
    expect(await typed({ each: 330_000, per: "day" })).toMatchObject({ total: 990_000 });
    expect(await typed({ each: 330_001, per: "day" })).toMatchObject({ reason: "price_over_limit", line: 0 });
  });
  it("typed per day, and the line is per month now: asked again, never guessed", async () => {
    expect(
      await typed({ each: 25_000, per: "day" }, { period: "month", amount: "600000", end: new Date("2026-08-15T03:00:00Z") }),
    ).toMatchObject({ reason: "price_unit_changed", line: 0, unit: { per: "month" } });
  });
  it("2 months at ฿6,000, typed ฿5,000 a month: ฿10,000 over its months", async () => {
    expect(
      await typed({ each: 500_000, per: "month" }, { period: "month", amount: "600000", end: new Date("2026-08-15T03:00:00Z") }),
    ).toMatchObject({ total: 1_000_000, changed: true });
  });
  it("below 0: invalid", async () => {
    expect(await typed({ each: -1, per: "day" })).toMatchObject({ reason: "invalid_request" });
  });
});
