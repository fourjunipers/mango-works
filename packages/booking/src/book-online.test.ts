/**
 * bookOnline(), the one server entry point for online bookings
 * (docs/phase-2-plan.md §2.3, §9.1; the owner's addition to Q5).
 *
 * Two things are held here.
 *
 * 1. On a spy: asked for a closed day, too little notice or too short a
 *    rental (or anything else offer() refuses), bookOnline() answers the
 *    reason and reserve() is never called. tests/db/booking-rules.test.ts
 *    holds the same against a real database that is left unchanged.
 * 2. A static test over both apps: no file but lib/book-online.ts, in either app
 *    or in packages/, can be a path to reserve() for an online channel. The detector is tried on
 *    made-up files first, so it is known to catch what it is there to catch.
 *
 * The third leg is in the database: reserve() refuses an online channel
 * from anyone but the service role, and a signed-out visitor or a Moto
 * Mangos customer can't execute it at all (tests/db/reservations.test.ts
 * and booking-rules.test.ts).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join, matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";
import { TEST_FILES } from "@mango/config/eslint/entries";
import { describe, expect, it } from "vitest";
import {
  bookOnline,
  overMostPerVehicle,
  type OnlineBookingRequest,
  type OnlineDb,
} from "./book-online";
import type { AvailabilityRow, BookingInputs } from "./booking-inputs";
import type { CouponInputs } from "./coupons";
import type { PricingInputs } from "./pricing-inputs";

const TENANT = "11111111-1111-4111-8111-111111111111";
const PLACE = "22222222-2222-4222-8222-222222222222";
const CUSTOMER = "c0c0c0c0-0000-4000-8000-00000000c0c0";
const SCOOTER = "33333333-3333-4333-8333-333333333333";

// New York, June 2026 (UTC-4). Monday 15 June, 10:00 at the shop.
const utc = (iso: string) => new Date(`${iso}:00Z`);
const monday10 = utc("2026-06-15T14:00");
const wednesday10 = utc("2026-06-17T14:00");
const now = utc("2026-06-01T14:00");

const inputs = (
  location: Partial<BookingInputs["location"]> = {},
  listing: BookingInputs["products"][number]["listing"] = null,
): BookingInputs => ({
  shop: {
    currency: "USD",
    allow_overbooking: false,
    hold_minutes: 15,
    buffer_before_minutes: null,
    buffer_after_minutes: null,
  },
  location: {
    id: PLACE,
    timezone: "America/New_York",
    min_notice_hours: null,
    booking_cutoff_minutes: null,
    min_days_advance: null,
    min_days_walkin: null,
    hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      open: "09:00:00",
      close: "18:00:00",
    })),
    closures: [],
    ...location,
  },
  products: [
    {
      product_id: SCOOTER,
      type: "vehicle",
      buffer_before_minutes: null,
      buffer_after_minutes: null,
      min_days_advance: null,
      min_days_walkin: null,
      listing,
    },
  ],
});

const stock = (
  available: number,
  marketplace: AvailabilityRow["marketplace"] = null,
): AvailabilityRow[] => [
  {
    product_id: SCOOTER,
    location_id: PLACE,
    type: "vehicle",
    stock: 3,
    free: available,
    shortage_demand: 0,
    available,
    unlimited: false,
    marketplace,
  },
];

/** 45.00 a day, no tax, no deposit. */
const priced: PricingInputs = {
  settings: null,
  seasons: [],
  products: [
    {
      product_id: SCOOTER,
      product_name: "Scooter",
      product_type: "vehicle",
      currency: "USD",
      pricing_method: "per_period",
      price_amount: "4500",
      price_period: "day",
      base_amount: null,
      long_stay_day: null,
      deposit: null,
      replacement_price: null,
      taxable: false,
      tax_rate_bp: null,
      tax_profile_id: null,
      tax_profile_name: null,
      template: null,
    },
  ],
  extras: [],
};
const unpriced: PricingInputs = {
  settings: null,
  seasons: [],
  products: [],
  extras: [],
};

type Reply = {
  data: unknown;
  error: { code?: string; message: string } | null;
};

/** A database that answers what it is told to, and remembers what it was asked. */
function spy(
  scene: {
    inputs?: BookingInputs;
    availability?: AvailabilityRow[];
    pricing?: PricingInputs;
    coupon?: CouponInputs;
    reserve?: Reply;
    /** customer_completed_rentals()'s answer: a count, or a refusal. */
    completed?: number | { ok: false; reason: string };
    /** The shop's charge rules, as its tenants and pricing_settings rows hold them. */
    rules?: { day_counting: string; late_hourly: boolean; grace: number };
  } = {},
) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const db: OnlineDb = {
    // The shop's charge rules (CR3): its pricing_settings and tenants rows.
    from(table) {
      const row =
        table === "pricing_settings"
          ? scene.rules
            ? {
                day_counting: scene.rules.day_counting,
                late_hourly: scene.rules.late_hourly,
              }
            : null
          : { late_return_grace_minutes: scene.rules?.grace ?? 0 };
      return {
        select: () => ({
          eq: () => Promise.resolve({ data: row ? [row] : [], error: null }),
        }),
      };
    },
    rpc(fn, args) {
      calls.push({ fn, args });
      const answers: Record<string, Reply> = {
        booking_inputs: { data: scene.inputs ?? inputs(), error: null },
        availability: { data: scene.availability ?? stock(3), error: null },
        pricing_inputs: { data: scene.pricing ?? priced, error: null },
        coupon_inputs: {
          data: scene.coupon ?? { coupon: null, uses: null },
          error: null,
        },
        customer_completed_rentals: {
          data:
            typeof scene.completed === "object"
              ? scene.completed
              : { ok: true, completed_rentals: scene.completed ?? 0 },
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
  return {
    db,
    calls,
    called,
    reserved: () => called().includes("create_order"),
  };
}

const asked = (
  over: Partial<OnlineBookingRequest> = {},
): OnlineBookingRequest => ({
  tenantId: TENANT,
  locationId: PLACE,
  channel: "booking_page",
  mode: "instant",
  lines: [
    { productId: SCOOTER, start: monday10, end: wednesday10, quantity: 1 },
  ],
  ...over,
});

const READS = ["availability", "booking_inputs", "pricing_inputs"];

describe("bookOnline(): offer() first, reserve() only when it passes", () => {
  it("a closed day: the reason, and reserve() is never called", async () => {
    // 06:00 at the shop: three hours before it opens.
    const early = spy();
    expect(
      await bookOnline(
        asked({
          lines: [
            {
              productId: SCOOTER,
              start: utc("2026-06-15T10:00"),
              end: wednesday10,
              quantity: 1,
            },
          ],
        }),
        { db: early.db, now: () => now },
      ),
    ).toEqual({ ok: false, reason: "outside_hours", line: 0 });
    expect(early.reserved()).toBe(false);
    expect(early.called().sort()).toEqual(READS);

    // A closure on the return date.
    const holiday = spy({
      inputs: inputs({
        closures: [
          {
            start_date: "2026-06-17",
            end_date: "2026-06-17",
            repeats_yearly: false,
          },
        ],
      }),
    });
    expect(
      await bookOnline(asked(), { db: holiday.db, now: () => now }),
    ).toEqual({ ok: false, reason: "outside_hours", line: 0 });
    expect(holiday.reserved()).toBe(false);
  });

  it("too little notice: too_soon, and reserve() is never called", async () => {
    const s = spy({ inputs: inputs({ min_notice_hours: 48 }) });
    const dayBefore = new Date(monday10.getTime() - 24 * 3_600_000);
    expect(
      await bookOnline(asked(), { db: s.db, now: () => dayBefore }),
    ).toEqual({ ok: false, reason: "too_soon", line: 0 });
    expect(s.reserved()).toBe(false);
    // With the notice met, the same request goes through.
    const fine = spy({ inputs: inputs({ min_notice_hours: 48 }) });
    expect(
      (await bookOnline(asked(), { db: fine.db, now: () => now })).ok,
    ).toBe(true);
    expect(fine.reserved()).toBe(true);
  });

  it("too short a rental: too_short, and reserve() is never called", async () => {
    const s = spy({ inputs: inputs({ min_days_advance: 3 }) });
    expect(await bookOnline(asked(), { db: s.db, now: () => now })).toEqual({
      ok: false,
      reason: "too_short",
      line: 0,
    });
    expect(s.reserved()).toBe(false);
  });

  it("the second line refused: the answer names it, and nothing is reserved for the first", async () => {
    const s = spy({ availability: [...stock(3), ...stock(3)] });
    expect(
      await bookOnline(
        asked({
          lines: [
            {
              productId: SCOOTER,
              start: monday10,
              end: wednesday10,
              quantity: 1,
            },
            {
              productId: SCOOTER,
              start: utc("2026-06-20T14:00"),
              end: utc("2026-06-22T23:00"),
              quantity: 1,
            },
          ],
        }),
        { db: s.db, now: () => now },
      ),
    ).toEqual({ ok: false, reason: "outside_hours", line: 1 });
    expect(s.reserved()).toBe(false);
  });

  it("nothing free, as the read has it: unavailable, and reserve() is never called", async () => {
    const s = spy({ availability: stock(0) });
    expect(await bookOnline(asked(), { db: s.db, now: () => now })).toEqual({
      ok: false,
      reason: "unavailable",
      line: 0,
    });
    expect(s.reserved()).toBe(false);
  });

  it("a product with no price: cant_be_priced, never booked at zero", async () => {
    const s = spy({ pricing: unpriced });
    expect(await bookOnline(asked(), { db: s.db, now: () => now })).toEqual({
      ok: false,
      reason: "cant_be_priced",
      line: 0,
    });
    expect(s.reserved()).toBe(false);
  });

  it("Moto Mangos: not listed, the cap reached, or only by request: reserve() is never called", async () => {
    const listing = {
      enabled: true,
      instant_units: 1,
      request_units: 1,
      lead_time_hours: null,
      ready_now: 0,
    };
    const counts = (held: number, instant: number, request: number) => ({
      enabled: true,
      instant_units: 1,
      request_units: 1,
      mm_held: held,
      mm_instant: instant,
      mm_request: request,
    });
    const mm = asked({ channel: "marketplace" });

    const unlisted = spy();
    expect(await bookOnline(mm, { db: unlisted.db, now: () => now })).toEqual({
      ok: false,
      reason: "not_listed",
      line: 0,
    });
    expect(unlisted.reserved()).toBe(false);

    const full = spy({
      inputs: inputs({}, listing),
      availability: stock(3, counts(2, 1, 1)),
    });
    expect(await bookOnline(mm, { db: full.db, now: () => now })).toEqual({
      ok: false,
      reason: "cap_reached",
      line: 0,
    });
    expect(full.reserved()).toBe(false);

    // The Instant unit is out; the listing would take this one by request,
    // which reserve() does not do until 3M.
    const byRequest = spy({
      inputs: inputs({}, listing),
      availability: stock(3, counts(1, 1, 0)),
    });
    expect(await bookOnline(mm, { db: byRequest.db, now: () => now })).toEqual({
      ok: false,
      reason: "request_only",
      line: 0,
    });
    expect(byRequest.reserved()).toBe(false);

    const open = spy({
      inputs: inputs({}, listing),
      availability: stock(3, counts(0, 0, 0)),
    });
    expect((await bookOnline(mm, { db: open.db, now: () => now })).ok).toBe(
      true,
    );
    expect(open.reserved()).toBe(true);
  });

  it("everything passes: reserve() is called once, last, with what was asked; the answer carries the booking and its price", async () => {
    const s = spy();
    const answer = await bookOnline(asked({ hold: true }), {
      db: s.db,
      now: () => now,
    });
    expect(s.called().slice(0, 3).sort()).toEqual(READS);
    expect(s.called().slice(3)).toEqual(["create_order"]);
    expect(s.calls[3].args).toEqual({
      p_tenant_id: TENANT,
      p_order: {
        channel: "booking_page",
        mode: "instant",
        action: "hold",
        lines: [
          {
            product_id: SCOOTER,
            location_id: PLACE,
            starts_at: "2026-06-15T14:00:00.000Z",
            ends_at: "2026-06-17T14:00:00.000Z",
            quantity: 1,
          },
        ],
        // The booking charge: the quote's snapshot, figures as strings.
        charges: [
          expect.objectContaining({
            kind: "booking",
            priced_at: now.toISOString(),
            total: "9000",
            tax_total: "0",
            deposit: "0",
            lines: [
              expect.objectContaining({
                rental: 0,
                kind: "period",
                product_id: SCOOTER,
                product_type: "vehicle",
                quantity: 1,
                amount: "9000",
                tax_amount: "0",
              }),
            ],
          }),
        ],
      },
    });
    expect(answer).toMatchObject({
      ok: true,
      bookingId: "b-1",
      orderNumber: 7,
      orderCode: "ABCDEF",
      mode: "instant",
      lines: [
        {
          reservationId: "r-1",
          rentalIds: ["n-1"],
          unitIds: ["u-1"],
          shortage: 0,
        },
      ],
      holdExpiresAt: null,
    });
    // Two days at 45.00.
    expect(answer.ok && answer.quote.totals.total).toBe(BigInt(9000));
  });

  it("the shop's charge rules (CR3): Mon 10:00 → Wed 10:00 on calendar days is 3 days, and the charge carries the rules", async () => {
    const s = spy({
      rules: { day_counting: "calendar_days", late_hourly: true, grace: 30 },
    });
    const answer = await bookOnline(asked(), { db: s.db, now: () => now });
    expect(answer.ok && answer.quote.totals.total).toBe(BigInt(13500));
    const order = s.calls.find((c) => c.fn === "create_order")!.args
      .p_order as {
      charges: { total: string; snapshot: { charge_rules: unknown } }[];
    };
    expect(order.charges[0].total).toBe("13500");
    expect(order.charges[0].snapshot.charge_rules).toEqual({
      version: 1,
      day_counting: "calendar_days",
      grace_minutes: 30,
      late_hourly: true,
    });
  });

  it("helmets booked with the scooter are priced as its extra: the ones that come free with it (product_extras) are not charged", async () => {
    const HELMET = "44444444-4444-4444-8444-444444444444";
    const scene = inputs();
    const withHelmets = spy({
      inputs: {
        ...scene,
        products: [
          ...scene.products,
          { ...scene.products[0], product_id: HELMET, type: "gear" },
        ],
      },
      availability: [
        ...stock(3),
        { ...stock(10)[0], product_id: HELMET, type: "gear", stock: 10 },
      ],
      pricing: {
        ...priced,
        products: [
          ...priced.products,
          {
            ...priced.products[0],
            product_id: HELMET,
            product_name: "Helmet",
            product_type: "gear",
            price_amount: "500",
          },
        ],
        extras: [
          {
            product_id: SCOOTER,
            extra_product_id: HELMET,
            extra_product_type: "gear",
            included_quantity: 2,
            max_quantity: null,
            sort_position: 0,
            every_vehicle: false,
          },
        ],
      },
    });
    const answer = await bookOnline(
      asked({
        lines: [
          {
            productId: SCOOTER,
            start: monday10,
            end: wednesday10,
            quantity: 1,
          },
          {
            productId: HELMET,
            start: monday10,
            end: wednesday10,
            quantity: 3,
            parent: 0,
          },
        ],
      }),
      { db: withHelmets.db, now: () => now },
    );
    if (!answer.ok) throw new Error(`refused: ${answer.reason}`);
    // Two days: the scooter 90.00; 3 helmets, 2 of them free, 1 × 2 × 5.00.
    expect(
      answer.quote.lines.map((line) => [
        line.includedQuantity,
        line.chargedQuantity,
        line.listPrice,
      ]),
    ).toEqual([
      [0, 1, BigInt(9000)],
      [2, 1, BigInt(1000)],
    ]);
    expect(answer.quote.totals.total).toBe(BigInt(10_000));
    // reserve() is still sent all three helmets: the free ones hold stock too.
    const sent = withHelmets.calls.find((call) => call.fn === "create_order")!
      .args.p_order as { lines: { quantity: number; parent?: number }[] };
    expect(sent.lines.map((line) => [line.quantity, line.parent])).toEqual([
      [1, undefined],
      [3, 0],
    ]);
  });

  it("the most per vehicle: an extra line above max_quantity × its vehicle line's quantity is refused and nothing is reserved; at the most it goes through", async () => {
    const HELMET = "44444444-4444-4444-8444-444444444444";
    const scene = inputs();
    const helmets = (
      maxQuantity: number | null,
      offered = true,
    ): Parameters<typeof spy>[0] => ({
      inputs: {
        ...scene,
        products: [
          ...scene.products,
          { ...scene.products[0], product_id: HELMET, type: "gear" },
        ],
      },
      availability: [
        { ...stock(3)[0], stock: 3, free: 3, available: 3 },
        { ...stock(20)[0], product_id: HELMET, type: "gear", stock: 20 },
      ],
      pricing: {
        ...priced,
        products: [
          ...priced.products,
          {
            ...priced.products[0],
            product_id: HELMET,
            product_name: "Helmet",
            product_type: "gear",
            price_amount: "500",
          },
        ],
        // An opted-out extra is not in pricing_inputs()'s answer at all.
        extras: offered
          ? [
              {
                product_id: SCOOTER,
                extra_product_id: HELMET,
                extra_product_type: "gear",
                included_quantity: 1,
                max_quantity: maxQuantity,
                sort_position: 0,
                every_vehicle: false,
              },
            ]
          : [],
      },
    });
    const booking = (scooters: number, helmetCount: number) =>
      asked({
        lines: [
          {
            productId: SCOOTER,
            start: monday10,
            end: wednesday10,
            quantity: scooters,
          },
          {
            productId: HELMET,
            start: monday10,
            end: wednesday10,
            quantity: helmetCount,
            parent: 0,
          },
        ],
      });

    // A most of 2: one scooter takes up to 2 helmets, two take up to 4.
    for (const channel of ["booking_page", "marketplace", "api"] as const) {
      const over = spy(helmets(2));
      const request = { ...booking(1, 3), channel };
      // Moto Mangos also needs its listing; the refusal comes before it.
      expect(
        await bookOnline(request, { db: over.db, now: () => now }),
        channel,
      ).toEqual({ ok: false, reason: "over_most_per_vehicle", line: 1 });
      expect(over.reserved(), channel).toBe(false);
    }
    const twoOver = spy(helmets(2));
    expect(
      await bookOnline(booking(2, 5), { db: twoOver.db, now: () => now }),
    ).toEqual({ ok: false, reason: "over_most_per_vehicle", line: 1 });
    expect(twoOver.reserved()).toBe(false);

    for (const [scooters, count] of [
      [1, 2],
      [2, 4],
    ]) {
      const atMost = spy(helmets(2));
      const answer = await bookOnline(booking(scooters, count), {
        db: atMost.db,
        now: () => now,
      });
      expect(answer.ok, `${scooters} scooters, ${count} helmets`).toBe(true);
      expect(atMost.reserved()).toBe(true);
    }

    // No limit, or not offered with this scooter: not bound.
    for (const scene of [helmets(null), helmets(2, false)]) {
      const free = spy(scene);
      expect(
        (await bookOnline(booking(1, 9), { db: free.db, now: () => now })).ok,
      ).toBe(true);
    }

    // The same helmets on a line of their own, with no parent (review of
    // PR 45): counted with the ones attached to the scooter.
    const helmetLine = (quantity: number) => ({
      productId: HELMET,
      start: monday10,
      end: wednesday10,
      quantity,
    });
    const scooterLine = (quantity: number) => ({
      productId: SCOOTER,
      start: monday10,
      end: wednesday10,
      quantity,
    });
    const asks: [string, OnlineBookingRequest["lines"], number | null][] = [
      // The bypass: 3 helmets on their own line, 1 scooter, a most of 2.
      ["3 on their own line", [scooterLine(1), helmetLine(3)], 1],
      // 2 attached and 1 on its own: 3 in all.
      [
        "2 attached and 1 on its own",
        [scooterLine(1), { ...helmetLine(2), parent: 0 }, helmetLine(1)],
        2,
      ],
      // A parentless line before the scooter's: the same count.
      ["before the scooter", [helmetLine(3), scooterLine(1)], 0],
      // Within the limit: 2 on their own, or 1 and 1, or 4 with two scooters.
      ["2 on their own line", [scooterLine(1), helmetLine(2)], null],
      [
        "1 attached and 1 on its own",
        [scooterLine(1), { ...helmetLine(1), parent: 0 }, helmetLine(1)],
        null,
      ],
      ["4 with two scooters", [scooterLine(2), helmetLine(4)], null],
    ];
    // One availability answer per line, as the database gives.
    const perLine = (
      scene: Parameters<typeof spy>[0],
      lines: OnlineBookingRequest["lines"],
    ): Parameters<typeof spy>[0] => ({
      ...scene,
      availability: lines.map((line) =>
        scene!.availability!.find((row) => row.product_id === line.productId)!,
      ),
    });
    for (const [what, lines, refused] of asks) {
      const s = spy(perLine(helmets(2), lines));
      const answer = await bookOnline(asked({ lines }), {
        db: s.db,
        now: () => now,
      });
      if (refused === null) {
        expect(answer.ok, what).toBe(true);
        expect(s.reserved(), what).toBe(true);
      } else {
        expect(answer, what).toEqual({
          ok: false,
          reason: "over_most_per_vehicle",
          line: refused,
        });
        expect(s.reserved(), what).toBe(false);
      }
    }
    // Opted out of (not in pricing_inputs()' answer) or no limit: not bound.
    for (const [what, scene] of [
      ["opted out", helmets(2, false)],
      ["no limit", helmets(null)],
    ] as const) {
      const lines = [scooterLine(1), helmetLine(9)];
      const s = spy(perLine(scene, lines));
      expect(
        (
          await bookOnline(asked({ lines }), {
            db: s.db,
            now: () => now,
          })
        ).ok,
        what,
      ).toBe(true);
    }
  });

  it("overMostPerVehicle(): a parentless extra is counted against every vehicle line that offers it with a limit; one with no limit frees it; one that doesn't offer it adds nothing", () => {
    const BIKE = "55555555-5555-4555-8555-555555555555";
    const CAR = "66666666-6666-4666-8666-666666666666";
    const HELMET = "44444444-4444-4444-8444-444444444444";
    const row = (vehicle: string, most: number | null) => ({
      product_id: vehicle,
      extra_product_id: HELMET,
      extra_product_type: "gear" as const,
      included_quantity: 0,
      max_quantity: most,
      sort_position: 0,
      every_vehicle: false,
    });
    const line = (productId: string, quantity: number, parent?: number) => ({
      productId,
      start: monday10,
      end: wednesday10,
      quantity,
      ...(parent === undefined ? {} : { parent }),
    });
    // Scooter most 2 (×1), bike most 1 (×2): 4 in all; the car offers none.
    const pricing = { extras: [row(SCOOTER, 2), row(BIKE, 1)] };
    const base = [line(SCOOTER, 1), line(BIKE, 2), line(CAR, 1)];
    expect(overMostPerVehicle([...base, line(HELMET, 4)], pricing)).toBeNull();
    expect(overMostPerVehicle([...base, line(HELMET, 5)], pricing)).toBe(3);
    // Attached to the car (not offered there): not counted, not bound.
    expect(
      overMostPerVehicle(
        [...base, line(HELMET, 9, 2), line(HELMET, 4)],
        pricing,
      ),
    ).toBeNull();
    // Attached to the bike: counted with the parentless ones.
    expect(
      overMostPerVehicle(
        [...base, line(HELMET, 2, 1), line(HELMET, 3)],
        pricing,
      ),
    ).toBe(4);
    // A vehicle line offering it with no limit frees the parentless line.
    expect(
      overMostPerVehicle([...base, line(HELMET, 50)], {
        extras: [...pricing.extras, row(CAR, null)],
      }),
    ).toBeNull();
    // No vehicle line offers it: not bound.
    expect(
      overMostPerVehicle([line(CAR, 1), line(HELMET, 50)], pricing),
    ).toBeNull();
  });

  it("an extra goes with an earlier line, as reserve() requires: a later line, itself, a negative or a fractional index is refused before anything is read", async () => {
    const HELMET = "44444444-4444-4444-8444-444444444444";
    const line = (productId: string, parent?: number) => ({
      productId,
      start: monday10,
      end: wednesday10,
      quantity: 1,
      ...(parent === undefined ? {} : { parent }),
    });
    const cases: [string, ReturnType<typeof line>[]][] = [
      ["a later line", [line(HELMET, 1), line(SCOOTER)]],
      ["itself", [line(SCOOTER), line(HELMET, 1)]],
      ["a line that isn't there", [line(SCOOTER), line(HELMET, 5)]],
      ["a negative index", [line(SCOOTER), line(HELMET, -1)]],
      ["a fractional index", [line(SCOOTER), line(SCOOTER), line(HELMET, 0.5)]],
    ];
    for (const [what, lines] of cases) {
      const nothing = spy();
      await expect(
        bookOnline(asked({ lines }), { db: nothing.db, now: () => now }),
        what,
      ).rejects.toThrow(RangeError);
      expect(nothing.called(), what).toEqual([]);
    }
  });

  it("it is for online channels only: a counter or phone booking is refused before anything is read", async () => {
    for (const channel of ["walk_in", "phone", "anything"]) {
      const s = spy();
      await expect(
        bookOnline(asked({ channel: channel as never }), { db: s.db }),
      ).rejects.toThrow(RangeError);
      expect(s.calls).toEqual([]);
    }
    const s = spy();
    // "Ride today" is Moto Mangos' alone: the shop's page and the API can't
    // use it to skip their notice.
    for (const channel of ["booking_page", "api"] as const) {
      await expect(
        bookOnline(asked({ channel, mode: "now" }), { db: s.db }),
      ).rejects.toThrow(RangeError);
    }
    await expect(
      bookOnline(asked({ mode: "staff" as never }), { db: s.db }),
    ).rejects.toThrow(RangeError);
    await expect(
      bookOnline(asked({ mode: "request" as never }), { db: s.db }),
    ).rejects.toThrow(RangeError);
    expect(s.calls).toEqual([]);
  });
});

describe("bookOnline(): what reserve() answers", () => {
  const book = (reserve: Reply) =>
    bookOnline(asked(), { db: spy({ reserve }).db, now: () => now });

  it("a statement the API ended while reserve() waited (57014) is try_again too; from a read it is an error", async () => {
    expect(
      await book({
        data: null,
        error: {
          code: "57014",
          message: "canceling statement due to statement timeout",
        },
      }),
    ).toEqual({ ok: false, reason: "try_again", line: null });
    // Only from reserve(): a read that timed out says nothing about a booking.
    const s = spy();
    const slowRead: OnlineDb = {
      from: (table) => s.db.from(table),
      rpc: (fn, args) =>
        fn === "pricing_inputs"
          ? Promise.resolve({
              data: null,
              error: { code: "57014", message: "statement timeout" },
            })
          : s.db.rpc(fn, args),
    };
    await expect(
      bookOnline(asked(), { db: slowRead, now: () => now }),
    ).rejects.toMatchObject({ code: "57014" });
    expect(s.reserved()).toBe(false);
  });

  it("a lock that could not be had in time (55P03, lock_timeout) is try_again, the same as a broken deadlock", async () => {
    expect(
      await book({
        data: null,
        error: {
          code: "55P03",
          message: "canceling statement due to lock timeout",
        },
      }),
    ).toEqual({ ok: false, reason: "try_again", line: null });
    expect(
      await book({
        data: { ok: false, reason: "try_again", line: null },
        error: null,
      }),
    ).toEqual({ ok: false, reason: "try_again", line: null });
  });

  it("a refusal under the locks is passed on: someone else took the last one, or the cap's last place", async () => {
    for (const reason of [
      "unavailable",
      "cap_reached",
      "not_listed",
      "not_allowed",
    ]) {
      expect(
        await book({ data: { ok: false, reason, line: 0 }, error: null }),
      ).toEqual({ ok: false, reason, line: 0 });
    }
  });

  it("any other error is not an answer: it is thrown, with its code", async () => {
    await expect(
      book({
        data: null,
        error: { code: "P0001", message: "product_not_found" },
      }),
    ).rejects.toMatchObject({ message: "product_not_found", code: "P0001" });
    // A read that fails is thrown too, and reserve() is not reached.
    const s = spy();
    const failing: OnlineDb = {
      from: (table) => s.db.from(table),
      rpc: (fn, args) =>
        fn === "availability"
          ? Promise.resolve({
              data: null,
              error: { code: "42501", message: "not_allowed" },
            })
          : s.db.rpc(fn, args),
    };
    await expect(
      bookOnline(asked(), { db: failing, now: () => now }),
    ).rejects.toMatchObject({ code: "42501" });
    expect(s.reserved()).toBe(false);
  });
});

// ------------------------------------------------------------------ coupons

const COUPON = "44444444-4444-4444-8444-444444444444";

/** The same scooter in a shop that accepts coupons. */
const withCoupons = (
  settings: Partial<NonNullable<PricingInputs["settings"]>> = {},
): PricingInputs => ({
  ...priced,
  settings: {
    currency: "USD",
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
});

/** 10% off everything, on the booking page, used 0 times of 5. */
const tenPercent = (
  over: Partial<NonNullable<CouponInputs["coupon"]>> = {},
  uses = { total: 0, customer: 0 },
): CouponInputs => ({
  coupon: {
    id: COUPON,
    code: "SUMMER10",
    name: "",
    currency: "USD",
    kind: "percent",
    percent_bp: 1000,
    amount: null,
    all_products: true,
    product_ids: [],
    valid_from: null,
    valid_to: null,
    pickup_from: null,
    pickup_to: null,
    min_days: null,
    min_spend: null,
    max_uses: 5,
    max_uses_per_customer: null,
    channels: ["booking_page"],
    with_returning_discount: false,
    with_season_discount: true,
    active: true,
    archived: false,
    ...over,
  },
  uses,
});

describe("bookOnline(): the coupon goes through decideDiscounts(), quote() and reserve()", () => {
  it("no code: the coupon is never read, and reserve() is sent none", async () => {
    const s = spy({ pricing: withCoupons() });
    const answer = await bookOnline(asked(), { db: s.db, now: () => now });
    expect(answer).toMatchObject({ ok: true, coupon: null });
    expect(s.called()).not.toContain("coupon_inputs");
    const sent = s.calls.at(-1)!.args.p_order as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual([
      "action",
      "channel",
      "charges",
      "lines",
      "mode",
    ]);
    // A box with only spaces in it is no code either.
    const blank = spy({ pricing: withCoupons() });
    await bookOnline(asked({ couponCode: " \u00a0 " }), {
      db: blank.db,
      now: () => now,
    });
    expect(blank.called()).not.toContain("coupon_inputs");
  });

  it("a good code: read as typed, priced by quote() with the coupon, and reserve() is handed the coupon and what the quote says it took", async () => {
    const s = spy({ pricing: withCoupons(), coupon: tenPercent() });
    const answer = await bookOnline(asked({ couponCode: " summer 10 " }), {
      db: s.db,
      now: () => now,
    });
    // The read is last of the reads, reserve() last of all.
    expect(s.called().slice(0, -1).sort()).toEqual([
      "availability",
      "booking_inputs",
      "coupon_inputs",
      "pricing_inputs",
    ]);
    expect(s.called().at(-1)).toBe("create_order");
    expect(s.calls.find((call) => call.fn === "coupon_inputs")!.args).toEqual({
      p_tenant_id: TENANT,
      p_code: " summer 10 ",
      p_booking_id: null,
      p_customer_id: null,
    });
    // Two days at 45.00: 90.00, less 10%.
    if (!answer.ok) throw new Error(answer.reason);
    expect(answer.quote.totals.total).toBe(BigInt(8100));
    expect(answer.quote.totals.discount).toBe(BigInt(900));
    expect(answer.coupon).toMatchObject({
      applied: true,
      couponId: COUPON,
      code: "SUMMER10",
    });
    const sent = s.calls.at(-1)!.args.p_order as { coupon: unknown };
    expect(sent.coupon).toEqual({ coupon_id: COUPON, amount: "900" });
  });

  it("a fixed coupon larger than its lines: reserve() is handed what it took, not its face value; a customer's id goes with it", async () => {
    const s = spy({
      pricing: withCoupons(),
      coupon: tenPercent({
        kind: "fixed",
        percent_bp: null,
        amount: "20000",
      }),
    });
    const customerId = "55555555-5555-4555-8555-555555555555";
    const answer = await bookOnline(
      asked({ couponCode: "SUMMER10", customerId }),
      { db: s.db, now: () => now },
    );
    if (!answer.ok) throw new Error(answer.reason);
    expect(answer.quote.totals.total).toBe(BigInt(0));
    // Whose use it is, is the order's customer: not sent with the coupon.
    const sent = s.calls.at(-1)!.args.p_order as {
      coupon: unknown;
      customer_id: unknown;
    };
    expect(sent.coupon).toEqual({ coupon_id: COUPON, amount: "9000" });
    expect(sent.customer_id).toBe(customerId);
    expect(
      s.calls.find((call) => call.fn === "coupon_inputs")!.args.p_customer_id,
    ).toBe(customerId);
  });

  it("a refused code refuses the booking, with why, and reserve() is never called", async () => {
    const cases: [string, Parameters<typeof spy>[0], string][] = [
      ["no such code", { pricing: withCoupons() }, "unknown"],
      [
        "switched off",
        { pricing: withCoupons(), coupon: tenPercent({ active: false }) },
        "not_active",
      ],
      [
        "archived",
        { pricing: withCoupons(), coupon: tenPercent({ archived: true }) },
        "not_active",
      ],
      [
        "its last use is gone",
        {
          pricing: withCoupons(),
          coupon: tenPercent({}, { total: 5, customer: 0 }),
        },
        "used_up",
      ],
      [
        "not for this channel",
        { pricing: withCoupons(), coupon: tenPercent({ channels: ["staff"] }) },
        "wrong_channel",
      ],
      [
        "the shop accepts no coupons",
        {
          pricing: withCoupons({ coupons_enabled: false }),
          coupon: tenPercent(),
        },
        "coupons_off",
      ],
    ];
    for (const [what, scene, reason] of cases) {
      const s = spy(scene);
      expect(
        await bookOnline(asked({ couponCode: "summer10" }), {
          db: s.db,
          now: () => now,
        }),
        what,
      ).toEqual({
        ok: false,
        reason: "coupon_refused",
        line: null,
        coupon: reason,
      });
      expect(s.reserved(), what).toBe(false);
    }
  });

  it("a code Postgres can't hold (a NUL, a lone surrogate) answers coupon_refused, unknown, instead of throwing: the code is never sent to the database", async () => {
    for (const typed of [
      `SAVE${String.fromCharCode(0)}10`,
      `SAVE${String.fromCharCode(0xd83c)}10`,
    ]) {
      const s = spy({ pricing: withCoupons(), coupon: tenPercent() });
      expect(
        await bookOnline(asked({ couponCode: typed }), {
          db: s.db,
          now: () => now,
        }),
      ).toEqual({
        ok: false,
        reason: "coupon_refused",
        line: null,
        coupon: "unknown",
      });
      expect(s.called()).not.toContain("coupon_inputs");
      expect(s.reserved()).toBe(false);
    }
  });

  it("a coupon that is good but not applied writes no use: reserve() is sent no coupon", async () => {
    // The returning-customer discount (20%) leaves less to pay than the
    // coupon (10%), and the coupon does not combine with it.
    const s = spy({
      pricing: withCoupons({
        returning_enabled: true,
        returning_percent_bp: 2000,
        returning_rentals_needed: 1,
      }),
      coupon: tenPercent(),
      completed: 1,
    });
    const answer = await bookOnline(
      asked({ couponCode: "SUMMER10", customerId: CUSTOMER }),
      { db: s.db, now: () => now },
    );
    if (!answer.ok) throw new Error(answer.reason);
    expect(answer.coupon).toMatchObject({
      applied: false,
      because: "returning_discount_is_better",
    });
    expect(answer.quote.totals.total).toBe(BigInt(7200));
    expect(s.calls.at(-1)!.args.p_order).not.toHaveProperty("coupon");
  });

  it("the returning-customer discount is given with no code at all, from the shop's settings", async () => {
    const pricing = withCoupons({
      returning_enabled: true,
      returning_percent_bp: 2000,
      returning_rentals_needed: 2,
    });
    const first = await bookOnline(asked({ customerId: CUSTOMER }), {
      db: spy({ pricing, completed: 1 }).db,
      now: () => now,
    });
    const second = await bookOnline(asked({ customerId: CUSTOMER }), {
      db: spy({ pricing, completed: 2 }).db,
      now: () => now,
    });
    if (!first.ok || !second.ok) throw new Error("not booked");
    expect(first.quote.totals.total).toBe(BigInt(9000));
    expect(second.quote.totals.total).toBe(BigInt(7200));
  });

  it("the count is read from the database for the customer given (stage 12), never taken from the caller", async () => {
    const pricing = withCoupons({
      returning_enabled: true,
      returning_percent_bp: 2000,
      returning_rentals_needed: 1,
    });
    const s = spy({ pricing, completed: 3 });
    const answer = await bookOnline(asked({ customerId: CUSTOMER }), {
      db: s.db,
      now: () => now,
    });
    if (!answer.ok) throw new Error(answer.reason);
    expect(answer.quote.totals.total).toBe(BigInt(7200));
    expect(
      s.calls.find((c) => c.fn === "customer_completed_rentals")?.args,
    ).toEqual({
      p_tenant_id: TENANT,
      p_customer_id: CUSTOMER,
    });

    // A count sent by the caller is not read: the database said 0.
    const told = spy({ pricing, completed: 0 });
    const ignored = await bookOnline(
      {
        ...asked({ customerId: CUSTOMER }),
        completedRentals: 5,
      } as OnlineBookingRequest,
      { db: told.db, now: () => now },
    );
    if (!ignored.ok) throw new Error(ignored.reason);
    expect(ignored.quote.totals.total).toBe(BigInt(9000));
  });

  it("with no customer there is nothing to count: no read, no returning-customer discount", async () => {
    const s = spy({
      pricing: withCoupons({
        returning_enabled: true,
        returning_percent_bp: 2000,
        returning_rentals_needed: 1,
      }),
      completed: 9,
    });
    const answer = await bookOnline(
      { ...asked(), completedRentals: 9 } as OnlineBookingRequest,
      { db: s.db, now: () => now },
    );
    if (!answer.ok) throw new Error(answer.reason);
    expect(answer.quote.totals.total).toBe(BigInt(9000));
    expect(s.called()).not.toContain("customer_completed_rentals");
  });

  it("a customer the shop doesn't have books nothing", async () => {
    const s = spy({ completed: { ok: false, reason: "not_found" } });
    await expect(
      bookOnline(asked({ customerId: CUSTOMER }), { db: s.db, now: () => now }),
    ).rejects.toThrow(/not_found/);
    expect(s.reserved()).toBe(false);
  });

  it("what reserve() refuses under the coupon's row is passed on", async () => {
    for (const reason of ["coupon_used_up", "coupon_not_valid"]) {
      const s = spy({
        pricing: withCoupons(),
        coupon: tenPercent(),
        reserve: { data: { ok: false, reason, line: null }, error: null },
      });
      expect(
        await bookOnline(asked({ couponCode: "SUMMER10" }), {
          db: s.db,
          now: () => now,
        }),
      ).toEqual({ ok: false, reason, line: null });
    }
  });
});

// ------------------------------------------------------------ the static test

/** The one file that may reach reserve() for an online channel. */
const ENTRY = "packages/booking/src/book-online.ts";

/** A call of the booking function through the API client. */
const RPC_RESERVE = /\.rpc\s*(?:<[^>]*>)?\s*\(\s*["'`]create_order["'`]/;
/**
 * The function's name handed to anything as a string, so that a call through
 * a wrapper is seen too: `call(db, "create_order", …)` in the platform's
 * lib/staff-booking.ts reaches the same function as `db.rpc("create_order")`.
 * Comments are taken out first (they talk about create_order()); a type that
 * only lists the name counts as a caller too, which errs on the safe side.
 */
const NAMES_RESERVE = /["'`]create_order["'`]/;
const withoutComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const CALLS_RESERVE = {
  test: (source: string) =>
    RPC_RESERVE.test(source) || NAMES_RESERVE.test(withoutComments(source)),
};
/**
 * The generated database types name every function of the schema. They are
 * types only (`supabase gen types`), so that one file is not a caller.
 */
const GENERATED_TYPES = "packages/db/src/database.types.ts";
/**
 * The one list of the 14 price-writing functions (Neon step 5.3,
 * @mango/db/price-writers): a frozen list of names, create_order among them,
 * and a lookup. It calls nothing, so it is not a caller, on one condition
 * that keeps the exception to data: the file has no ".rpc(", no "import" and
 * no "require(" (isDataOnly(), pinned below). A call or an import there makes
 * it a caller like any other.
 */
const PRICE_WRITER_LIST = "packages/db/src/price-writers.ts";
const isDataOnly = (source: string) =>
  !source.includes(".rpc(") &&
  !source.includes("import") &&
  !source.includes("require(");
/** Anything that makes or names a client with the service role. */
const SERVICE_ROLE =
  /@mango\/db\/admin|createAdminClient|SUPABASE_SERVICE_ROLE_KEY|service_role/;
/** An online channel named in the file. */
const ONLINE_CHANNEL =
  /["'`](?:booking_page|marketplace)["'`]|channel["'`]?\s*[:=]\s*["'`]api["'`]/;

/**
 * Every way a file other than the entry point could book for an online
 * channel. `files` maps a path from the repo root to its source.
 */
function pathsRoundBookOnline(files: Map<string, string>): string[] {
  const found: string[] = [];
  const callers = [...files].filter(
    ([path, source]) =>
      path !== ENTRY &&
      path !== GENERATED_TYPES &&
      !(path === PRICE_WRITER_LIST && isDataOnly(source)) &&
      CALLS_RESERVE.test(source),
  );
  for (const [path, source] of callers) {
    if (path.startsWith("apps/marketplace/")) {
      found.push(`${path}: the marketplace calls create_order()`);
    }
    // Shared code is imported by both apps: a call there is a path for each.
    if (path.startsWith("packages/")) {
      found.push(`${path}: a shared package calls create_order()`);
    }
    if (SERVICE_ROLE.test(source)) {
      found.push(`${path}: calls create_order() with the service role`);
    }
    if (ONLINE_CHANNEL.test(source)) {
      found.push(`${path}: calls create_order() and names an online channel`);
    }
  }
  // A file with the service role's client that imports a file that calls
  // reserve() could hand it that client.
  for (const [path, source] of files) {
    if (path === ENTRY || !SERVICE_ROLE.test(source)) continue;
    for (const [caller] of callers) {
      const moduleName = basename(caller).replace(/\.[a-z]+$/, "");
      const imported = new RegExp(
        `from\\s+["'][^"']*/${moduleName}["']|import\\(\\s*["'][^"']*/${moduleName}["']`,
      );
      if (imported.test(source)) {
        found.push(
          `${path}: has the service role and imports ${caller}, which calls create_order()`,
        );
      }
    }
  }
  // The entry point's code, without its comments (which talk about offer()).
  const entry = files
    .get(ENTRY)
    ?.replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  if (!entry) {
    found.push(`${ENTRY}: missing`);
  } else {
    const offerAt = entry.search(/\boffer\(/);
    const reserveAt = entry.search(/\.rpc\(\s*["'`]create_order["'`]/);
    if (!/from "@mango\/core\/booking-rules"/.test(entry) || offerAt < 0) {
      found.push(`${ENTRY}: does not call offer()`);
    } else if (reserveAt < 0 || reserveAt < offerAt) {
      found.push(`${ENTRY}: create_order() is not after offer()`);
    }
    if ((entry.match(new RegExp(RPC_RESERVE.source, "g")) ?? []).length !== 1) {
      found.push(`${ENTRY}: more than one call of create_order()`);
    }
  }
  return found;
}

const root = fileURLToPath(new URL("../../..", import.meta.url));
// Not paths a customer's booking can take: tests, the scripts run by hand
// with the service role (the seed), and the database tests' own helpers
// (packages/db/testing, `@mango/db/testing`: the new stack's harness, which
// names the 14 price writers and signs the tests' service_role token). That
// folder is skipped only because nothing but test code imports it, which the
// last test below holds.
const SKIPPED = new Set([
  "node_modules",
  ".next",
  ".netlify",
  "e2e",
  "tests",
  "testing",
  "scripts",
  "public",
  "test-results",
  "playwright-report",
  "messages",
]);

/**
 * The source files of both apps and every package, as Git sees them: what is
 * tracked plus what is new and not ignored, so a scratch file that breaks the
 * rule is caught before it is added. Asking Git, not walking the disk, makes
 * the list the same on every run: sorted, and blind to whatever the disk holds
 * that is not source (build output, node_modules, tool temp files, sync
 * placeholders). A file listed but gone by the time it is read (a delete in
 * the middle of a run) is not a source file any more and is left out.
 */
function sourceFiles(): Map<string, string> {
  const listed = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "apps",
      "packages",
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter(Boolean);
  const files = new Map<string, string>();
  for (const path of [...new Set(listed)].sort()) {
    if (path.split("/").some((part) => SKIPPED.has(part))) continue;
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (
      !/\.(ts|tsx|mts|mjs|js|jsx)$/.test(name) ||
      /\.test\.|\.d\.ts$/.test(name)
    ) {
      continue;
    }
    try {
      files.set(path, readFileSync(join(root, path), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return files;
}

describe("no booking-page or marketplace path reaches reserve() without passing bookable()", () => {
  const entry = readFileSync(join(root, ENTRY), "utf8");
  const withFile = (path: string, source: string) =>
    new Map([
      [ENTRY, entry],
      [path, source],
    ]);

  it("the detector catches each way round, on made-up files", () => {
    // A booking page that books straight with the service role.
    expect(
      pathsRoundBookOnline(
        withFile(
          "apps/platform/app/book/[slug]/actions.ts",
          `import { createAdminClient } from "@mango/db/admin";
           export const book = (r) => createAdminClient().schema("platform").rpc("create_order", r);`,
        ),
      ),
    ).toEqual([
      "apps/platform/app/book/[slug]/actions.ts: calls create_order() with the service role",
    ]);
    // A file that names an online channel beside the call.
    expect(
      pathsRoundBookOnline(
        withFile(
          "apps/platform/lib/quick-book.ts",
          `export const book = (db, lines) =>
             db.rpc<Answer>('create_order', { p_order: { channel: "booking_page", lines } });`,
        ),
      ),
    ).toEqual([
      "apps/platform/lib/quick-book.ts: calls create_order() and names an online channel",
    ]);
    expect(
      pathsRoundBookOnline(
        withFile(
          "apps/platform/lib/api-book.ts",
          "export const book = (db, lines) => db.rpc(`create_order`, { p_order: { channel: 'api', lines } });",
        ),
      ),
    ).toHaveLength(1);
    // The marketplace, by any client.
    expect(
      pathsRoundBookOnline(
        withFile(
          "apps/marketplace/app/api/checkout/route.ts",
          `export const book = (db, r) => db.schema("platform").rpc("create_order", r);`,
        ),
      ),
    ).toEqual([
      "apps/marketplace/app/api/checkout/route.ts: the marketplace calls create_order()",
    ]);
    // A shared package, by any client.
    expect(
      pathsRoundBookOnline(
        withFile(
          "packages/db/src/booking.ts",
          `export const book = (db, r) => db.rpc("create_order", r);`,
        ),
      ),
    ).toEqual([
      "packages/db/src/booking.ts: a shared package calls create_order()",
    ]);
    // The service role's client handed to a file that calls create_order().
    const handed = withFile(
      "apps/platform/lib/staff-book.ts",
      `export const book = (db, request) => db.rpc("create_order", request);`,
    );
    handed.set(
      "apps/platform/app/api/hook/route.ts",
      `import { createAdminClient } from "@mango/db/admin";
       import { book } from "@/lib/staff-book";
       export const POST = (r) => book(createAdminClient(), r);`,
    );
    expect(pathsRoundBookOnline(handed)).toEqual([
      "apps/platform/app/api/hook/route.ts: has the service role and imports apps/platform/lib/staff-book.ts, which calls create_order()",
    ]);
    // A call through a wrapper, where the name is handed on as a string
    // (the shape of the platform's lib/staff-booking.ts), is seen too.
    expect(
      pathsRoundBookOnline(
        withFile(
          "apps/platform/lib/wrapped.ts",
          `import { createAdminClient } from "@mango/db/admin";
           const call = (db, fn, args) => db.rpc(fn, args);
           export const book = (r) => call(createAdminClient(), "create_order", r);`,
        ),
      ),
    ).toEqual([
      "apps/platform/lib/wrapped.ts: calls create_order() with the service role",
    ]);
    // A comment that talks about it is not a call.
    expect(
      pathsRoundBookOnline(
        withFile(
          "apps/platform/lib/notes.ts",
          `// "create_order" is called by bookOnline(), with the service_role.
           export const nothing = 1;`,
        ),
      ),
    ).toEqual([]);
    // The entry point itself, if it stopped asking offer() first.
    expect(
      pathsRoundBookOnline(
        new Map([[ENTRY, entry.replace(/= offer\(/, "= skipped(")]]),
      ),
    ).toEqual([`${ENTRY}: does not call offer()`]);
    expect(pathsRoundBookOnline(new Map())).toEqual([`${ENTRY}: missing`]);
  });

  it("the staff path is not one: a signed-in member booking at the counter passes", () => {
    expect(
      pathsRoundBookOnline(
        withFile(
          "apps/platform/app/[tenant]/new-order/actions.ts",
          `import { createClient } from "@mango/db/platform-server";
           export async function book(tenantId, lines) {
             const db = await createClient();
             return db.rpc("create_order", {
               p_tenant_id: tenantId,
               p_order: { channel: "walk_in", mode: "staff", lines },
             });
           }`,
        ),
      ),
    ).toEqual([]);
  });

  it("the list of the 14 (packages/db/src/price-writers.ts) is data: no .rpc(, no import, no require(, so it is no caller", () => {
    const source = readFileSync(join(root, PRICE_WRITER_LIST), "utf8");
    expect(source).toMatch(/["']create_order["']/);
    expect(isDataOnly(source)).toBe(true);
    // With the entry point beside it, as the walk finds them.
    const entry = readFileSync(join(root, ENTRY), "utf8");
    expect(
      pathsRoundBookOnline(
        new Map([
          [ENTRY, entry],
          [PRICE_WRITER_LIST, source],
        ]),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "an .rpc( call",
      `export const PRICE_WRITERS = ["create_order"];\nexport const go = (db) => db.rpc("create_order", {});`,
    ],
    [
      "an import",
      `import { createAdminClient } from "./admin";\nexport const PRICE_WRITERS = ["create_order"];`,
    ],
    [
      "a dynamic import",
      `export const PRICE_WRITERS = ["create_order"];\nexport const go = () => import("./admin");`,
    ],
    [
      "a require(",
      `const admin = require("./admin");\nexport const PRICE_WRITERS = ["create_order"];`,
    ],
  ])(
    "the exception covers data only: that path with %s is a caller again",
    (_why, text) => {
      expect(isDataOnly(text)).toBe(false);
      expect(
        pathsRoundBookOnline(new Map([[PRICE_WRITER_LIST, text]])),
      ).toContain(
        `${PRICE_WRITER_LIST}: a shared package calls create_order()`,
      );
    },
  );

  it(
    "in both apps today: nothing but lib/book-online.ts",
    { timeout: 30_000 },
    () => {
      const files = sourceFiles();
      // The walk found the apps: hundreds of files, the entry point among them.
      expect(files.size).toBeGreaterThan(200);
      expect(files.has(ENTRY)).toBe(true);
      for (const part of [
        "apps/marketplace/",
        "apps/platform/",
        "packages/booking/",
        "packages/core/",
        "packages/db/",
        "packages/config/",
      ]) {
        expect(
          [...files.keys()].some((path) => path.startsWith(part)),
          part,
        ).toBe(true);
      }
      // The service role's client is made in a shared package, which is why
      // the walk goes there.
      expect(files.has("packages/db/src/admin.ts")).toBe(true);
      expect(pathsRoundBookOnline(files)).toEqual([]);
      // And today two files call create_order() at all: the entry point, and
      // the staff path, which calls it through a wrapper (`call(db,
      // "create_order", …)`) as the signed-in member, on a counter or phone
      // channel only. Anything else that starts to must be looked at here.
      expect(
        [...files]
          .filter(
            ([path, source]) =>
              path !== GENERATED_TYPES &&
              !(path === PRICE_WRITER_LIST && isDataOnly(source)) &&
              CALLS_RESERVE.test(source),
          )
          .map(([p]) => p)
          .sort(),
      ).toEqual(["apps/platform/lib/staff-booking.ts", ENTRY]);
      // The staff path has no service role and names no online channel.
      const staffPath = files.get("apps/platform/lib/staff-booking.ts")!;
      expect(SERVICE_ROLE.test(staffPath)).toBe(false);
      expect(ONLINE_CHANNEL.test(staffPath)).toBe(false);
    },
  );

  it("the booking page's doors are named in one file, which asks the decision before it books; the page's channel never uses the master key", async () => {
    const PAGE = "packages/booking/src/booking-page.ts";
    const names = /["'`](?:show_booking_page|book_from_page)["'`]/;
    const files = sourceFiles();
    expect(
      [...files]
        .filter(([path, source]) => path !== GENERATED_TYPES && names.test(withoutComments(source)))
        .map(([path]) => path),
    ).toEqual([PAGE]);
    const page = withoutComments(files.get(PAGE)!);
    expect(SERVICE_ROLE.test(page)).toBe(false);
    const books = page.slice(page.indexOf("async function bookOnce("));
    expect(books.indexOf("decide(")).toBeGreaterThan(0);
    expect(books.indexOf('"book_from_page"')).toBeGreaterThan(books.indexOf("decide("));
    await expect(
      bookOnline({
        tenantId: TENANT,
        locationId: PLACE,
        channel: "booking_page",
        mode: "instant",
        lines: [{ productId: SCOOTER, start: monday10, end: wednesday10, quantity: 1 }],
      }),
    ).rejects.toThrow("bookFromPage()");
  });

  it("the models' photos are read and written in one file, so that their store can be changed later", () => {
    const names = /["'`](?:product_photos|save_product_photo|booking_page_photo)["'`]/;
    expect(
      [...sourceFiles()]
        .filter(([path, source]) => path !== GENERATED_TYPES && names.test(withoutComments(source)))
        .map(([path]) => path),
    ).toEqual(["packages/db/src/product-photos.ts"]);
  });

  it("the database tests' helpers (packages/db/testing), which the walk skips, are imported by test code only", () => {
    const listed = execFileSync(
      "git",
      [
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        "apps",
        "packages",
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    )
      .split("\0")
      .filter(Boolean);
    // The one folder named "testing" is the helpers' own.
    expect([
      ...new Set(
        listed
          .filter((p) => p.split("/").includes("testing"))
          .map((p) => p.slice(0, p.indexOf("/testing/") + 8)),
      ),
    ]).toEqual(["packages/db/testing"]);
    const IMPORTS_TESTING =
      /["'`]@mango\/db\/testing(?:\/[^"'`]*)?["'`]|["'`](?:\.\.?\/)+(?:[^"'`]*\/)?testing\/[^"'`]*["'`]/;
    // Test code is exactly what ESLint's `mango-entries/testing-only`
    // allows (TEST_FILES, from the rule's own module, so the two can't
    // drift): tests/, e2e/ and e2e-built/ folders, *.test.* and *.spec.*
    // files, and the Vitest and Playwright configs, each from its workspace's
    // folder. Besides: the helpers' own folder, which the walk skips, and
    // the rule's module and its test, which name the entry as data.
    const NAMES_THE_ENTRY_AS_DATA = [
      "packages/config/eslint/entries.mjs",
      "packages/db/src/entries-eslint.test.ts",
    ];
    const isTestCode = (path: string) => {
      if (path.startsWith("packages/db/testing/")) return true;
      if (NAMES_THE_ENTRY_AS_DATA.includes(path)) return true;
      // apps/<app>/… or packages/<name>/…: the path from the workspace.
      const inWorkspace = path.split("/").slice(2).join("/");
      return TEST_FILES.some((glob) => matchesGlob(inWorkspace, glob));
    };
    const outside: string[] = [];
    for (const path of new Set(listed)) {
      if (path.split("/").includes("node_modules")) continue;
      if (!/\.(ts|tsx|mts|mjs|js|jsx)$/.test(path) || isTestCode(path))
        continue;
      let source: string;
      try {
        source = readFileSync(join(root, path), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (IMPORTS_TESTING.test(source)) outside.push(path);
    }
    expect(outside).toEqual([]);
    // The check itself catches an import, both ways it can be written.
    expect(
      IMPORTS_TESTING.test(`import { sql } from "@mango/db/testing";`),
    ).toBe(true);
    expect(
      IMPORTS_TESTING.test(`import { x } from "@mango/db/testing/sql-caller";`),
    ).toBe(true);
    expect(
      IMPORTS_TESTING.test(
        `import { x } from "../../packages/db/testing/stack.mts";`,
      ),
    ).toBe(true);
    expect(IMPORTS_TESTING.test(`import { x } from "@mango/db/admin";`)).toBe(
      false,
    );
    // And the line between test code and the rest is the rule's.
    for (const path of [
      "apps/platform/tests/db/helpers.ts",
      "apps/platform/e2e/shop-settings.ts",
      "apps/platform/e2e-built/steps.ts",
      "apps/platform/lib/x.test.ts",
      "apps/platform/e2e/x.spec.ts",
      "apps/platform/vitest.db.config.mts",
      "apps/platform/playwright.built.config.ts",
      "packages/booking/vitest.config.mts",
    ])
      expect(isTestCode(path), path).toBe(true);
    for (const path of [
      "apps/platform/lib/x.ts",
      "apps/platform/next.config.ts",
      "apps/platform/eslint.config.mjs",
      "apps/platform/proxy.ts",
      "apps/marketplace/app/x/page.tsx",
      "packages/booking/src/book-online.ts",
      "packages/config/eslint/next.mjs",
      "packages/config/eslint/boundaries.mjs",
    ])
      expect(isTestCode(path), path).toBe(false);
  });
});
