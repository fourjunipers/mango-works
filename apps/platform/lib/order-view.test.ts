/**
 * The order page's display rules (lib/order-view.ts): a deposit's status
 * (decision 37: never owed once a hold ends or the vehicle has gone out),
 * the cancel dialog's choices per channel (§9.2 answer 9; the Moto Mangos
 * no-show rule, 3m-open-points point 3) and the pickers' time steps (§9.1).
 */
import { describe, expect, it } from "vitest";
import {
  cancelReasonOptions,
  datesEditable,
  depositOwed,
  depositStatus,
  noShowFrom,
  staffCancelledBy,
  staffCancelReasons,
  timeOptions,
  type DepositView,
} from "./order-view";
import {
  FIXTURE_NOW,
  canceledOrder,
  longRentalOrder,
  motoMangosOrder,
  orderFixtures,
  reservedOrder,
  returnedOrder,
} from "./order-view-fixtures";

const deposit = (change: Partial<DepositView>): DepositView => ({
  rentalId: "r",
  productName: "Bike",
  plate: null,
  rentalStage: "reserved",
  amount: 300000,
  mode: null,
  events: [],
  topUp: null,
  longRental: false,
  toHandBack: 0,
  ...change,
});
const at = "2026-11-20T03:00:00.000Z";

describe("a deposit's status", () => {
  it("before pickup, a deposit not yet taken is the only thing shown as owed", () => {
    for (const stage of ["held", "draft", "reserved"] as const) {
      expect(depositStatus(deposit({ rentalStage: stage }))).toEqual({
        key: "requiredAtPickup",
        owed: true,
      });
    }
  });

  it("after pickup, one never taken is flagged but not owed", () => {
    for (const stage of ["out", "returned", "canceled"] as const) {
      expect(depositStatus(deposit({ rentalStage: stage }))).toEqual({
        key: "notTaken",
        owed: false,
      });
    }
  });

  it("a released or expired hold is never owed", () => {
    for (const end of ["released", "expired"] as const) {
      const s = depositStatus(
        deposit({
          rentalStage: "returned",
          mode: "hold",
          events: [
            { type: "held", at, amount: 300000 },
            { type: end, at, amount: 300000 },
          ],
        }),
      );
      expect(s).toEqual({ key: end, owed: false, at });
    }
  });

  it("a hold that ends is never shown as a charge (no conversion, decision 37)", () => {
    const s = depositStatus(
      deposit({
        rentalStage: "out",
        events: [
          { type: "held", at, amount: 300000 },
          { type: "expired", at, amount: 300000 },
        ],
      }),
    );
    expect(s.key).toBe("expired");
  });

  it("charged, then refunded or kept; kept in part names both amounts", () => {
    const charged = { type: "charged" as const, at, amount: 200000 };
    expect(
      depositStatus(deposit({ rentalStage: "out", events: [charged] })),
    ).toEqual({ key: "charged", owed: false, at });
    expect(
      depositStatus(
        deposit({
          rentalStage: "returned",
          events: [charged, { type: "refunded", at, amount: 200000 }],
        }),
      ).key,
    ).toBe("refunded");
    expect(
      depositStatus(
        deposit({
          rentalStage: "returned",
          events: [charged, { type: "kept", at, amount: 200000 }],
        }),
      ).key,
    ).toBe("kept");
    expect(
      depositStatus(
        deposit({
          rentalStage: "returned",
          events: [
            charged,
            { type: "kept", at, amount: 80000 },
            { type: "refunded", at, amount: 120000 },
          ],
        }),
      ),
    ).toEqual({
      key: "keptPart",
      owed: false,
      at,
      kept: 80000,
      refunded: 120000,
    });
  });

  it("no deposit asked: not needed", () => {
    expect(depositStatus(deposit({ amount: 0 }))).toEqual({
      key: "notNeeded",
      owed: false,
    });
  });

  it("across the fixtures, only the two orders before pickup show a deposit as owed", () => {
    expect(depositOwed(reservedOrder.deposits)).toBe(true);
    expect(depositOwed(motoMangosOrder.deposits)).toBe(true);
    expect(depositOwed(longRentalOrder.deposits)).toBe(false);
    expect(depositOwed(returnedOrder.deposits)).toBe(false);
    expect(depositOwed(canceledOrder.deposits)).toBe(false);
    expect(returnedOrder.deposits.map((d) => depositStatus(d).key)).toEqual([
      "released",
      "keptPart",
      "expired",
    ]);
  });

  it("the three-month rental asks for its deposit once: one deposit, taken once, on none of its charges", () => {
    expect(longRentalOrder.charges).toHaveLength(3);
    expect(longRentalOrder.deposits).toHaveLength(1);
    const [d] = longRentalOrder.deposits;
    expect(d.events.filter((e) => e.type === "charged")).toHaveLength(1);
    expect(depositStatus(d)).toMatchObject({ key: "charged", owed: false });
    expect(longRentalOrder.totals.deposit).toBe(d.amount);
    // Deposits are never in what is owed.
    expect(
      longRentalOrder.payments.dueNow + longRentalOrder.payments.dueLater,
    ).toBe(
      longRentalOrder.charges
        .filter((c) => c.status.kind === "due")
        .reduce((sum, c) => sum + c.total, 0),
    );
  });
});

describe("the cancel dialog's choices", () => {
  it("staff pick customer or shop, never the system; never the expired reason", () => {
    expect(staffCancelledBy).toEqual(["customer", "shop"]);
    expect(staffCancelReasons).toEqual([
      "customer_request",
      "shop_request",
      "no_show",
      "other",
    ]);
  });

  it("on the shop's own orders a no-show can be marked at any time, also long before pickup", () => {
    for (const channel of [
      "walk_in",
      "phone",
      "booking_page",
      "api",
    ] as const) {
      expect(noShowFrom(channel, reservedOrder.firstPickupAt, 60)).toBeNull();
      const options = cancelReasonOptions({
        channel,
        pickupAt: reservedOrder.firstPickupAt, // two days after FIXTURE_NOW
        noShowWaitMinutes: 60,
        now: FIXTURE_NOW,
      });
      expect(options.every((o) => o.available)).toBe(true);
    }
  });

  it("on a Moto Mangos order, a no-show only from the pickup time plus the shop's no-show wait (charge rules CR2: no longer the grace)", () => {
    const pickupAt = motoMangosOrder.firstPickupAt; // 09:30 Bangkok
    const opens = new Date("2026-11-26T03:30:00Z"); // 10:30 Bangkok
    expect(noShowFrom("marketplace", pickupAt, 60)).toEqual(opens);
    const noShow = (now: Date) =>
      cancelReasonOptions({
        channel: "marketplace",
        pickupAt,
        noShowWaitMinutes: 60,
        now,
      }).find((o) => o.reason === "no_show")!;
    expect(noShow(new Date(opens.getTime() - 60_000))).toEqual({
      reason: "no_show",
      available: false,
      from: opens,
    });
    expect(noShow(opens)).toEqual({
      reason: "no_show",
      available: true,
      from: null,
    });
    // The other reasons are always open.
    expect(
      cancelReasonOptions({
        channel: "marketplace",
        pickupAt,
        noShowWaitMinutes: 60,
        now: FIXTURE_NOW,
      })
        .filter((o) => o.reason !== "no_show")
        .every((o) => o.available),
    ).toBe(true);
    // A wait of 90 minutes opens it at 11:00 Bangkok.
    expect(
      cancelReasonOptions({
        channel: "marketplace",
        pickupAt,
        noShowWaitMinutes: 90,
        now: opens,
      }).find((o) => o.reason === "no_show"),
    ).toEqual({
      reason: "no_show",
      available: false,
      from: new Date("2026-11-26T04:00:00Z"),
    });
  });
});

describe("dates on a line and the time step", () => {
  it("can be changed while nothing has gone out", () => {
    expect(datesEditable("reserved")).toBe(true);
    expect(datesEditable("held")).toBe(true);
    expect(datesEditable("draft")).toBe(true);
    expect(datesEditable("out")).toBe(false);
    expect(datesEditable("returned")).toBe(false);
    expect(datesEditable("canceled")).toBe(false);
  });

  it("steps the times by the shop's setting, default 15 minutes", () => {
    expect(timeOptions(15)).toHaveLength(96);
    expect(timeOptions(15).slice(0, 3)).toEqual(["00:00", "00:15", "00:30"]);
    expect(timeOptions(30)).toHaveLength(48);
    expect(timeOptions(60).at(-1)).toBe("23:00");
    expect(timeOptions(5)).toHaveLength(288);
    expect(timeOptions(1)).toHaveLength(1440);
    expect(timeOptions(7)).toEqual(timeOptions(15)); // not a listed step
  });
});

describe("the fixtures", () => {
  it("cover each asked case", () => {
    expect(Object.keys(orderFixtures)).toEqual([
      "reserved",
      "longRental",
      "returned",
      "canceled",
      "motoMangos",
    ]);
    expect(canceledOrder.cancel?.credit).toBeGreaterThan(0);
    expect(motoMangosOrder.channel).toBe("marketplace");
    expect(motoMangosOrder.createdBy).toBeNull();
  });
});
