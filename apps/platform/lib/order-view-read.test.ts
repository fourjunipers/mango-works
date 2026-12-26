import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import { depositOwed, depositStatus } from "./order-view";
import {
  displayStatus,
  orderViewFrom,
  type OrderViewRead,
} from "./order-view-read";
import { dueOf } from "../tests/due-of";

const NOW = new Date("2026-11-26T03:00:00Z");

const units = (plate: string) => [
  { unit_id: `u-${plate}`, plate, label: null, status: "active" },
];

function rental(
  id: string,
  more: Partial<OrderViewRead["rentals"][number]> = {},
): OrderViewRead["rentals"][number] {
  return {
    id,
    parent_rental_id: null,
    product_id: "p-nmax",
    product_name: "Yamaha NMAX 155",
    product_type: "vehicle",
    status: "booked",
    stage: "reserved",
    starts_at: "2026-11-27T03:00:00Z",
    ends_at: "2026-11-30T03:00:00Z",
    picked_up_at: null,
    returned_at: null,
    units: units(`1กข ${id}`),
    shortage: false,
    overdue: false,
    at_risk: [],
    ...more,
  };
}

function line(
  id: string,
  chargeId: string,
  rentalId: string | null,
  more: Partial<OrderViewRead["lines"][number]> = {},
): OrderViewRead["lines"][number] {
  return {
    id,
    charge_id: chargeId,
    rental_id: rentalId,
    kind: "period",
    product_id: "p-nmax",
    product_name: "Yamaha NMAX 155",
    period_start: "2026-11-27T03:00:00Z",
    period_end: "2026-11-30T03:00:00Z",
    closed_at: null,
    quantity: 1,
    list_price: null,
    amount: 90000,
    tax_inclusive: true,
    override_reason: null,
    price_changed: false,
    note: null,
    periods: { unit: "day", count: 3 },
    void: false,
    ...more,
  };
}

function read(more: Partial<OrderViewRead> = {}): OrderViewRead {
  return {
    ok: true,
    order: {
      id: "ord-1",
      number: 1042,
      code: "K7PX2M",
      status: "booked",
      state: "reserved",
      channel: "walk_in",
      currency: "THB",
      time_zone: "Asia/Bangkok",
      location_name: "Old Town",
      created_at: "2026-11-25T03:00:00Z",
      created_by_name: "Nok",
      hold_expires_at: null,
      notes: null,
      coupon_amount: null,
      canceled_at: null,
      cancelled_by: null,
      cancel_reason: null,
      cancel_recorded_by_name: null,
    },
    customer: {
      id: "cus-1",
      name: "Lukas Weber",
      phone: "+49 151 2345 6789",
      email: null,
      nationality: "DE",
      notes: null,
      completed_rentals: 3,
    },
    rentals: [rental("r1")],
    lines: [line("l1", "c1", "r1")],
    charges: [
      {
        id: "c1",
        kind: "booking",
        status: "open",
        due_at: null,
        priced_at: "2026-11-25T03:00:00Z",
        created_at: "2026-11-25T03:00:00Z",
        total: 90000,
        rate_groups: [{ rate_bp: 700, vat: "5888" }],
      },
    ],
    money: {
      balance: 90000,
      open: 90000,
      credit: 0,
      paid: 0,
      charges: [
        {
          charge_id: "c1",
          status: "open",
          total: 90000,
          allocated: 0,
          open: 90000,
          settled: false,
          due: "2026-11-25T03:00:00Z",
          from_credit: 0,
        },
      ],
    },
    payments: [],
    deposits: { required: [], order_required: 0, required_total: 0, taken: [] },
    settings: { late_return_grace_minutes: 60, time_step_minutes: 15 },
    may: {
      change_price: true,
      waive_late_charge: true,
      edit_return_time: true,
      revert: false,
      refund: false,
      write_off_credit: false,
      archive: false,
    },
    ...more,
  };
}


describe("whose pickup a charge waits for", () => {
  const later = "2099-01-05T03:00:00Z";
  const sooner = "2099-01-02T03:00:00Z";
  const pickups = (more: Parameters<typeof read>[0]) =>
    orderViewFrom(read(more), NOW).payments.dues.map((d) => d.pickupAt);
  const added = {
    charges: [read().charges[0], { ...read().charges[0], id: "c2", kind: "addition" as const }],
    money: {
      ...read().money,
      balance: 180000,
      open: 180000,
      charges: [read().money.charges[0], { ...read().money.charges[0], charge_id: "c2" }],
    },
  };
  it("a bike added for a later day to an order that is out: its own, and the other's is due", () => {
    const view = orderViewFrom(
      read({
        ...added,
        rentals: [rental("r1", { stage: "out" }), rental("r2", { starts_at: later })],
        lines: [line("l1", "c1", "r1"), line("l2", "c2", "r2")],
      }),
      NOW,
    );
    expect(view.payments.dues.map((d) => d.pickupAt)).toEqual([null, later]);
    expect(dueOf(view, NOW)).toEqual({ dueNow: 90000, dueLater: 90000 });
  });
  it("an extra waits with its bike", () => {
    expect(
      pickups({
        ...added,
        rentals: [
          rental("r1", { stage: "out" }),
          rental("r2", { starts_at: later }),
          rental("x", { parent_rental_id: "r2", starts_at: later }),
        ],
        lines: [line("l1", "c1", "r1"), line("l2", "c2", "x")],
      }),
    ).toEqual([null, later]);
  });
  it("one charge for two bikes: the first pickup; none once one of them is out", () => {
    const two = (stage: "reserved" | "out") => ({
      rentals: [rental("r1", { starts_at: later }), rental("r2", { starts_at: sooner, stage })],
      lines: [line("l1", "c1", "r1"), line("l2", "c1", "r2")],
    });
    expect(pickups(two("reserved"))).toEqual([sooner]);
    expect(pickups(two("out"))).toEqual([null]);
  });
  it("a charge of no bike goes with the order: its first pickup, or none once something is out", () => {
    const none = (stage: "reserved" | "out") => ({
      rentals: [rental("r1", { starts_at: later, stage })],
      lines: [line("l1", "c1", "r1", { rental_id: null })],
    });
    expect(pickups(none("reserved"))).toEqual([later]);
    expect(pickups(none("out"))).toEqual([null]);
  });
});

describe("displayStatus", () => {
  it("new is held; a booked order shows its derived state; anything else as stored", () => {
    expect(displayStatus("new", "new")).toBe("held");
    expect(displayStatus("booked", "mixed")).toBe("mixed");
    expect(displayStatus("canceled", "canceled")).toBe("canceled");
  });
});

describe("orderViewFrom: charge rules CR4", () => {
  it("the order's own rules, from orders.charge_rules; the default rules without them", () => {
    const base = read();
    expect(orderViewFrom(base, NOW).chargeRules).toEqual({
      dayCounting: "periods_24h",
      graceMinutes: 0,
      lateHourly: false,
    });
    expect(
      orderViewFrom(
        {
          ...base,
          order: {
            ...base.order,
            charge_rules: { version: 1, day_counting: "calendar_days", grace_minutes: 60, late_hourly: true },
          },
          // The shop's grace today is not the order's.
          settings: { late_return_grace_minutes: 15, time_step_minutes: 15 },
        },
        NOW,
      ).chargeRules,
    ).toEqual({ dayCounting: "calendar_days", graceMinutes: 60, lateHourly: true });
  });

  it("a late line's hourly part-day, from its stored snapshot", () => {
    const view = orderViewFrom(
      read({
        lines: [
          line("l1", "c1", "r1"),
          line("l2", "c1", "r1", {
            late_hours: { hours: 3, hourly: 5000, capped: false, day_price: 30000 },
          }),
        ],
      }),
      NOW,
    );
    const lines = view.rentals[0].lines;
    expect(lines.find((l) => l.id === "l1")?.lateHours ?? null).toBeNull();
    expect(lines.find((l) => l.id === "l2")?.lateHours).toEqual({
      hours: 3,
      hourly: 5000,
      capped: false,
      dayPrice: 30000,
    });
  });
});

describe("orderViewFrom", () => {
  it("a reserved order: header, rental, VAT once, due today, Pick up first", () => {
    const view = orderViewFrom(read(), NOW);
    expect(view.status).toBe("reserved");
    expect(view.rentals[0]).toMatchObject({
      plate: "1กข r1",
      days: 3,
      total: 90000,
    });
    expect(view.totals).toMatchObject({
      total: 90000,
      net: 84112,
      vat: [{ rateBp: 700, amount: 5888 }],
    });
    expect(view.charges[0].status).toMatchObject({
      kind: "due",
      when: "past",
      left: null,
    });
    expect(view.payments.paid).toBe(0);
    // Its pickup is tomorrow: due then, whatever day the order was made.
    expect(dueOf(view, NOW)).toEqual({ dueNow: 0, dueLater: 90000 });
    expect(view.main).toEqual({
      action: "pick_up",
      rentalId: null,
      productName: null,
    });
    expect(view.customer).toMatchObject({
      countryCode: "DE",
      earlierOrders: 3,
      depositWaived: false,
    });
    expect(view.createdBy).toBe("Nok");
  });

  it("a ฿0 difference (issue 122: it only stores the returning-discount decision) is never shown: no charge, no total, nothing due", () => {
    const base = read();
    const flag: OrderViewRead["charges"][number] = {
      id: "c-flag",
      kind: "difference",
      status: "open",
      due_at: null,
      priced_at: "2026-11-26T03:00:00Z",
      created_at: "2026-11-26T03:00:00Z",
      total: 0,
      rate_groups: [],
    };
    const view = orderViewFrom(
      read({
        charges: [...base.charges, flag],
        money: {
          ...base.money,
          charges: [
            ...base.money.charges,
            {
              charge_id: "c-flag",
              status: "open" as const,
              total: 0,
              allocated: 0,
              open: 0,
              settled: true,
              due: "2026-11-26T03:00:00Z",
              from_credit: 0,
            },
          ],
        },
      }),
      NOW,
    );
    const plain = orderViewFrom(base, NOW);
    expect(view.charges.map((c) => c.id)).toEqual(["c1"]);
    expect(view.totals).toEqual(plain.totals);
    expect(view.payments).toEqual(plain.payments);
  });

  it("an extra's lines sit on its vehicle's row, not as a rental of their own", () => {
    const view = orderViewFrom(
      read({
        rentals: [
          rental("r1"),
          rental("r2", {
            parent_rental_id: "r1",
            product_type: "gear",
            product_name: "Helmet",
            units: [],
          }),
        ],
        lines: [
          line("l1", "c1", "r1"),
          line("l2", "c1", "r2", {
            kind: "extra",
            product_name: "Helmet",
            product_id: "p-helmet",
            amount: 6000,
          }),
        ],
      }),
      NOW,
    );
    expect(view.rentals.map((r) => r.id)).toEqual(["r1"]);
    expect(view.rentals[0].lines.map((l) => [l.kind, l.name])).toEqual([
      ["period", null],
      ["extra", "Helmet"],
    ]);
  });

  it("a long rental: the booking charge is Month 1, then Month 2 and 3; a future one is due later", () => {
    const charge = (id: string, kind: "booking" | "period", due: string) => ({
      id,
      kind,
      status: "open" as const,
      due_at: due,
      priced_at: "2026-10-26T03:00:00Z",
      created_at: "2026-10-26T03:00:00Z",
      total: 380000,
      rate_groups: [],
    });
    const money = (id: string, due: string, open: number) => ({
      charge_id: id,
      status: "open",
      total: 380000,
      allocated: 380000 - open,
      open,
      settled: open === 0,
      due,
      from_credit: 0,
    });
    const view = orderViewFrom(
      read({
        charges: [
          charge("c1", "booking", "2026-10-26T03:00:00Z"),
          charge("c2", "period", "2026-11-26T03:00:00Z"),
          charge("c3", "period", "2026-12-26T03:00:00Z"),
        ],
        rentals: [rental("r1", { starts_at: "2026-10-26T03:00:00Z", ends_at: "2027-01-20T03:00:00Z" })],
        money: {
          balance: 760000,
          open: 760000,
          credit: 0,
          paid: 380000,
          charges: [
            money("c1", "2026-10-26T03:00:00Z", 0),
            money("c2", "2026-11-26T03:00:00Z", 380000),
            money("c3", "2026-12-26T03:00:00Z", 380000),
          ],
        },
      }),
      NOW,
    );
    expect(view.charges.map((c) => c.name)).toEqual([
      { kind: "month", n: 1 },
      { kind: "month", n: 2 },
      { kind: "month", n: 3 },
    ]);
    expect(view.charges.map((c) => c.status.kind)).toEqual([
      "paid",
      "due",
      "due",
    ]);
    expect(view.charges[1].status).toMatchObject({ when: "today" });
    expect(view.charges[2].status).toMatchObject({ when: "future" });
    expect(dueOf(view, NOW)).toEqual({ dueNow: 380000, dueLater: 380000 });
  });

  it("a month voided and issued again keeps its number; period lines take their charge's month", () => {
    const charge = (
      id: string,
      kind: "booking" | "period",
      due: string,
      status: "open" | "void" = "open",
    ) => ({
      id,
      kind,
      status,
      due_at: due,
      priced_at: "2026-10-26T03:00:00Z",
      created_at: "2026-10-26T03:00:00Z",
      total: 380000,
      rate_groups: [],
    });
    const view = orderViewFrom(
      read({
        charges: [
          charge("c1", "booking", "2026-10-26T03:00:00Z"),
          charge("c2", "period", "2026-11-26T03:00:00Z", "void"),
          charge("c2b", "period", "2026-11-26T03:00:00Z"),
          charge("c3", "period", "2026-12-26T03:00:00Z"),
        ],
        rentals: [rental("r1", { starts_at: "2026-10-26T03:00:00Z", ends_at: "2027-01-20T03:00:00Z" })],
        lines: [
          line("l1", "c1", "r1"),
          line("l2", "c2", "r1", { void: true }),
          line("l2b", "c2b", "r1"),
          line("l3", "c3", "r1"),
        ],
        money: { ...read().money, charges: [] },
      }),
      NOW,
    );
    expect(
      view.charges.map((c) => (c.name.kind === "month" ? c.name.n : null)),
    ).toEqual([1, 2, 2, 3]);
    // Under Lines the month priced again is there once, with its number.
    expect(view.rentals[0].lines.map((l) => [l.id, l.period?.n])).toEqual([["l1", 1], ["l2b", 2], ["l3", 3]]);
  });

  it("two long rentals picked up on different days: each numbers its own months", () => {
    const charge = (id: string, kind: "booking" | "period", due: string) => ({
      id,
      kind,
      status: "open" as const,
      due_at: due,
      priced_at: "2026-10-01T03:00:00Z",
      created_at: "2026-10-01T03:00:00Z",
      total: 100000,
      rate_groups: [],
    });
    const view = orderViewFrom(
      read({
        rentals: [
          rental("r1", { starts_at: "2026-10-01T03:00:00Z", ends_at: "2026-12-20T03:00:00Z" }),
          rental("r2", { product_name: "Honda PCX", starts_at: "2026-10-15T03:00:00Z", ends_at: "2027-01-05T03:00:00Z" }),
        ],
        charges: [
          charge("c0", "booking", "2026-10-01T03:00:00Z"),
          charge("a2", "period", "2026-11-01T03:00:00Z"),
          charge("b2", "period", "2026-11-15T03:00:00Z"),
          charge("a3", "period", "2026-12-01T03:00:00Z"),
          charge("b3", "period", "2026-12-15T03:00:00Z"),
        ],
        lines: [
          line("l0a", "c0", "r1"),
          line("l0b", "c0", "r2"),
          line("la2", "a2", "r1"),
          line("lb2", "b2", "r2"),
          line("la3", "a3", "r1"),
          line("lb3", "b3", "r2"),
        ],
        money: { ...read().money, charges: [] },
      }),
      NOW,
    );
    expect(
      view.charges.map(
        (c) => `${c.id} ${c.name.kind === "month" ? c.name.n : "-"}`,
      ),
    ).toEqual(["c0 1", "a2 2", "b2 2", "a3 3", "b3 3"]);
  });

  it("the deposit: its own events, never owed once taken, never in due now or later", () => {
    const view = orderViewFrom(
      read({
        deposits: {
          required: [{ rental_id: "r1", amount: 500000 }],
          order_required: 0,
          required_total: 500000,
          taken: [
            {
              mode: "hold",
              left: 0,
              events: [
                { type: "held", at: "2026-11-27T03:00:00Z", amount: 500000 },
                { type: "expired", at: "2026-12-04T03:00:00Z", amount: 500000 },
              ],
            },
          ],
        },
      }),
      NOW,
    );
    expect(view.totals.deposit).toBe(500000);
    expect(view.totals.total).toBe(90000);
    expect(
      view.totals.net + view.totals.vat.reduce((s, g) => s + g.amount, 0),
    ).toBe(90000);
    expect(view.payments.balance).toBe(90000);
    expect(view.deposits).toHaveLength(1);
    expect(depositStatus(view.deposits[0])).toEqual({
      key: "expired",
      owed: false,
      at: "2026-12-04T03:00:00Z",
    });
    expect(depositOwed(view.deposits)).toBe(false);
  });

  // Deposit follow-ups (after the review of PR 103, item 2): a deposit taken
  // is never dropped from the page because no rental asks for one any more.
  it("a deposit taken, its rental then cancelled (no rental asks): one entry with its events and what is held to hand back", () => {
    const view = orderViewFrom(
      read({
        rentals: [
          rental("r1", { status: "canceled", stage: "canceled" }),
          rental("r2", { product_name: "Honda PCX" }),
        ],
        deposits: {
          required: [],
          order_required: 0,
          required_total: 0,
          taken: [
            {
              mode: "charge",
              left: 2000000,
              events: [
                {
                  type: "charged",
                  at: "2026-11-25T04:00:00Z",
                  amount: 2000000,
                },
              ],
            },
          ],
        },
      }),
      NOW,
    );
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0]).toMatchObject({
      // Listed with the rental still live (review of PR 110, S2): the
      // ledger's deposit rows name no rental, never a cancelled host.
      rentalId: "r2",
      amount: 2000000,
      mode: "charge",
      events: [
        { type: "charged", at: "2026-11-25T04:00:00Z", amount: 2000000 },
      ],
    });
    expect(depositStatus(view.deposits[0])).toMatchObject({ key: "charged" });
    // Shown, never owed, and never in the totals' deposit (nothing is asked).
    expect(depositOwed(view.deposits)).toBe(false);
    expect(view.totals.deposit).toBe(0);
  });

  it("a whole order cancelled with a deposit held on a card: one entry, the hold to release", () => {
    const view = orderViewFrom(
      read({
        order: { ...read().order, status: "canceled", state: "canceled" },
        rentals: [rental("r1", { status: "canceled", stage: "canceled" })],
        deposits: {
          required: [],
          order_required: 0,
          required_total: 0,
          taken: [
            {
              mode: "hold",
              left: 500000,
              events: [
                { type: "held", at: "2026-11-25T04:00:00Z", amount: 500000 },
              ],
            },
          ],
        },
      }),
      NOW,
    );
    expect(view.deposits.map((d) => [d.rentalId, d.amount, d.mode])).toEqual([
      ["r1", 500000, "hold"],
    ]);
    expect(depositStatus(view.deposits[0])).toMatchObject({ key: "held" });
    expect(depositOwed(view.deposits)).toBe(false);
  });

  it("a deposit taken and handed back in full, no rental asking: still shown (its history), at 0 left", () => {
    const view = orderViewFrom(
      read({
        rentals: [rental("r1", { status: "canceled", stage: "canceled" })],
        deposits: {
          required: [],
          order_required: 0,
          required_total: 0,
          taken: [
            {
              mode: "charge",
              left: 0,
              events: [
                { type: "charged", at: "2026-11-25T04:00:00Z", amount: 300000 },
                {
                  type: "refunded",
                  at: "2026-11-25T05:00:00Z",
                  amount: 300000,
                },
              ],
            },
          ],
        },
      }),
      NOW,
    );
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0].amount).toBe(0);
    expect(depositStatus(view.deposits[0])).toMatchObject({ key: "refunded" });
  });

  it("two rentals each asking for a deposit, with rows taken: shown as one deposit (the rows name no rental), never owed", () => {
    const view = orderViewFrom(
      read({
        rentals: [rental("r1"), rental("r2", { product_name: "Honda PCX" })],
        deposits: {
          required: [
            { rental_id: "r1", amount: 300000 },
            { rental_id: "r2", amount: 200000 },
          ],
          order_required: 0,
          required_total: 500000,
          taken: [
            {
              mode: "charge",
              left: 300000,
              events: [
                { type: "charged", at: "2026-11-27T03:00:00Z", amount: 300000 },
              ],
            },
          ],
        },
      }),
      NOW,
    );
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0]).toMatchObject({
      amount: 500000,
      productName: "Yamaha NMAX 155, Honda PCX",
    });
    expect(depositOwed(view.deposits)).toBe(false);
    // Nothing taken yet: one per rental, each required at pickup.
    const before = orderViewFrom(
      read({
        rentals: [rental("r1"), rental("r2", { product_name: "Honda PCX" })],
        deposits: {
          required: [
            { rental_id: "r1", amount: 300000 },
            { rental_id: "r2", amount: 200000 },
          ],
          order_required: 0,
          required_total: 500000,
          taken: [],
        },
      }),
      NOW,
    );
    expect(before.deposits.map((d) => d.amount)).toEqual([300000, 200000]);
    expect(depositOwed(before.deposits)).toBe(true);
  });

  it("actions follow the `may` flags and the state", () => {
    const out = read({
      order: { ...read().order, state: "mixed" },
      rentals: [
        rental("r1", { stage: "out", overdue: true }),
        rental("r2", { product_name: "Honda PCX" }),
      ],
      money: { ...read().money, paid: 1000, credit: 0 },
    });
    const staff = orderViewFrom(out, NOW);
    expect(staff.main).toEqual({
      action: "pick_up",
      rentalId: "r2",
      productName: "Honda PCX",
    });
    expect(staff.rentals[0].actions).toContainEqual({
      action: "swap",
      disabledReason: "overdue",
    });
    expect(staff.more).toContainEqual({
      action: "cancel_order",
      disabledReason: "vehicle_out",
    });
    expect(staff.more.map((m) => m.action)).not.toContain("refund");
    expect(staff.more.map((m) => m.action)).not.toContain("revert");
    const manager = orderViewFrom(
      {
        ...out,
        may: {
          ...out.may,
          refund: true,
          revert: true,
          write_off_credit: true,
          archive: true,
        },
      },
      NOW,
    );
    expect(manager.more.map((m) => m.action)).toEqual(
      expect.arrayContaining(["revert"]),
    );
    // Paid, and nothing too much: nothing to refund.
    expect(manager.more.map((m) => m.action)).not.toContain("refund");
    // Keep the money is no item of the menu: it stands beside "Paid too much".
    expect(manager.more.map((m) => m.action)).not.toContain("write_off");
  });

  it("a canceled order: the cancel facts and the credit; Restore", () => {
    const view = orderViewFrom(
      read({
        order: {
          ...read().order,
          status: "canceled",
          state: "canceled",
          canceled_at: "2026-11-26T02:00:00Z",
          cancelled_by: "customer",
          cancel_reason: "customer_request",
          cancel_recorded_by_name: "Nok",
        },
        money: { ...read().money, balance: -20000, credit: 20000, open: 0 },
      }),
      NOW,
    );
    expect(view.status).toBe("canceled");
    expect(view.cancel).toEqual({
      at: "2026-11-26T02:00:00Z",
      by: "customer",
      reason: "customer_request",
      note: null,
      recordedBy: "Nok",
      credit: 20000,
      kept: 0,
    });
    expect(view.main?.action).toBe("restore");
  });

  it("what a restore counts as paid again: staff's own keeps since the cancel, not taken back", () => {
    const row = (id: string, more: object) => ({
      id,
      kind: "credit_write_off" as const,
      method: null,
      amount: 100000,
      received_at: "2026-11-26T02:05:00Z",
      source: "staff" as const,
      recorded_by_name: "Nok",
      reversed: false,
      vat: null,
      ...more,
    });
    const kept = (...payments: ReturnType<typeof row>[]) =>
      orderViewFrom(
        read({
          order: {
            ...read().order,
            status: "canceled",
            state: "canceled",
            canceled_at: "2026-11-26T02:00:00.123456+00:00",
            cancelled_by: "shop",
            cancel_reason: "other",
          },
          payments,
        }),
        NOW,
      ).cancel?.kept;
    expect(kept(row("a", {}), row("b", { amount: 500 }))).toBe(100500);
    expect(kept(row("a", { reversed: true }))).toBe(0);
    expect(kept(row("a", { received_at: "2026-11-25T02:00:00Z" }))).toBe(0);
    // The cancel's own row, for what was kept before it.
    expect(kept(row("a", { source: "system" }))).toBe(0);
    expect(kept(row("a", { kind: "refund" }))).toBe(0);
  });
});

// "" is a person with no name, null is no person (lib/member-name.ts).
describe("the people an order names", () => {
  const order = (more: object) =>
    orderViewFrom(read({ order: { ...read().order, ...more } }), NOW);

  it("the maker: a name, a person with none, or no person", () => {
    expect(order({ created_by: "u-1" }).createdBy).toBe("Nok");
    const none = { created_by_name: null };
    expect(order({ ...none, created_by: "u-1" }).createdBy).toBe("");
    expect(order({ ...none, created_by: null }).createdBy).toBeNull();
    expect(
      order({ ...none, created_by: "u-1", channel: "marketplace" }).createdBy,
    ).toBeNull();
  });

  it("Restore is offered on what a person canceled, not on a hold that ran out", () => {
    const canceled = {
      status: "canceled",
      state: "canceled",
      channel: "booking_page" as const,
      canceled_at: "2026-11-26T02:00:00Z",
      cancel_recorded_by_name: null,
    };
    expect(
      order({ ...canceled, cancelled_by: "shop", cancel_reason: "other" }).main,
    ).toMatchObject({ action: "restore" });
    expect(
      order({ ...canceled, cancelled_by: "system", cancel_reason: "expired" }).main,
    ).toBeNull();
  });

  it("who recorded a cancellation: the system's own is no person's", () => {
    const canceled = {
      status: "canceled",
      state: "canceled",
      canceled_at: "2026-11-26T02:00:00Z",
      cancel_recorded_by_name: null,
    };
    expect(
      order({ ...canceled, cancelled_by: "shop", cancel_reason: "other" })
        .cancel?.recordedBy,
    ).toBe("");
    expect(
      order({ ...canceled, cancelled_by: "system", cancel_reason: "expired" })
        .cancel?.recordedBy,
    ).toBeNull();
  });

  it("who took a payment: staff are people, a provider and the system are not", () => {
    const taken = (source: string, recorded_by_name: string | null) =>
      orderViewFrom(
        read({
          payments: [
            {
              id: "p1",
              kind: "payment",
              method: "cash",
              amount: 100,
              received_at: "2026-11-25T03:00:00Z",
              source,
              recorded_by_name,
              vat: null,
            } as OrderViewRead["payments"][number],
          ],
        }),
        NOW,
      ).payments.entries[0].recordedBy;
    expect(taken("staff", "Nok")).toBe("Nok");
    expect(taken("staff", null)).toBe("");
    expect(taken("provider", null)).toBeNull();
    expect(taken("system", null)).toBeNull();
  });
});

describe("Refund stands in the menu only while there is something to refund", () => {
  const menu = (paid: number, credit: number) =>
    orderViewFrom(
      read({
        money: { ...read().money, paid, credit },
        may: { ...read().may, refund: true, write_off_credit: true },
      }),
      NOW,
    ).more.map((m) => m.action);

  it("paid and nothing too much: no Refund; ฿750 too much: Refund", () => {
    expect(menu(75000, 0)).not.toContain("refund");
    expect(menu(75000, 75000)).toContain("refund");
  });
});

describe("stage 9: the menu's coupon and unarchive entries", () => {
  it("offers Confirm on the team's own hold, never on a customer's unpaid online one (order_caller() refuses it)", () => {
    const held = (channel: string) =>
      orderViewFrom(
        read({
          order: { ...read().order, status: "new", display_status: "new", channel } as OrderViewRead["order"],
        }),
        NOW,
      ).main;
    expect(held("walk_in")).toMatchObject({ action: "confirm" });
    for (const channel of ["booking_page", "marketplace", "api"])
      expect(held(channel), channel).toBeNull();
  });

  it("a booking of the shop's own page that is still held offers the cancel and nothing else; confirmed, it is an order like any other", () => {
    const of = (status: "new" | "booked", channel: string) => {
      const view = orderViewFrom(
        read({
          order: { ...read().order, status, state: "reserved", channel } as OrderViewRead["order"],
          // Two bikes: the last one never has an X.
          rentals: ["1", "2"].map((n) => rental(n, { stage: status === "new" ? "held" : "reserved" })),
        }),
        NOW,
      );
      return {
        more: view.more.map((m) => m.action),
        rental: view.rentals[0].actions.map((a) => a.action),
        x: view.rentals.map((r) => r.remove !== undefined),
      };
    };
    expect(of("new", "booking_page")).toEqual({ more: ["cancel_order"], rental: [], x: [false, false] });
    // "Cancel rental" is the X at the end of the line.
    expect(of("new", "walk_in")).toMatchObject({ rental: ["assign_unit", "change_dates"], x: [true, true] });
    expect(of("booked", "booking_page")).toEqual(of("booked", "walk_in"));
  });

  it("offers the coupon only on a held or draft order", () => {
    const of = (status: string) =>
      orderViewFrom(read({ order: { ...read().order, status, state: "reserved" } }), NOW)
        .more.map((m) => m.action);
    expect(of("new")).toContain("coupon");
    expect(of("draft")).toContain("coupon");
    expect(of("booked")).not.toContain("coupon");
  });

  it("offers unarchive on an archived order to whoever may archive, and only them", () => {
    const archived = read({ order: { ...read().order, status: "archived" } });
    expect(orderViewFrom(archived, NOW).more.map((m) => m.action)).toEqual([]);
    expect(
      orderViewFrom({ ...archived, may: { ...archived.may, archive: true } }, NOW)
        .more.map((m) => m.action),
    ).toEqual(["unarchive"]);
  });

  it("an archived order offers no refund, with money paid too much and the permission; a booked one does", () => {
    const paid = read({ money: { ...read().money, paid: 90000, credit: 90000 } });
    const of = (status: string) =>
      orderViewFrom(
        { ...paid, order: { ...paid.order, status }, may: { ...paid.may, refund: true } },
        NOW,
      ).more.map((m) => m.action);
    expect(of("booked")).toContain("refund");
    expect(of("canceled")).toContain("refund");
    expect(of("archived")).not.toContain("refund");
  });

  it("carries when money came in after the hold; a read without it has none", () => {
    const at = "2026-11-27T03:00:00Z";
    expect(orderViewFrom(read(), NOW).moneyAfterHoldAt).toBeNull();
    expect(
      orderViewFrom(read({ order: { ...read().order, money_after_hold_at: at } }), NOW).moneyAfterHoldAt,
    ).toBe(at);
  });

  it("never offers revert or refund when the database would refuse them", () => {
    const paid = read({
      rentals: [rental("r1", { stage: "out", picked_up_at: "2026-11-27T03:00:00Z" })],
      money: { ...read().money, paid: 90000, credit: 500 },
    });
    const off = orderViewFrom(paid, NOW).more.map((m) => m.action);
    expect(off).not.toContain("revert");
    expect(off).not.toContain("refund");
    const on = orderViewFrom(
      { ...paid, may: { ...paid.may, revert: true, refund: true, write_off_credit: true } },
      NOW,
    ).more.map((m) => m.action);
    expect(on).toEqual(expect.arrayContaining(["revert", "refund"]));
  });
});

// Review of PR 107 (the deposit follow-ups): S2, M1, M2.
describe("deposits after the review of PR 107", () => {
  const charged = (amount: number, left = amount) => ({
    mode: "charge" as const,
    left,
    events: [{ type: "charged" as const, at: "2026-11-27T03:00:00Z", amount }],
  });

  it("S2 (probe B): two bikes at 20,000, 40,000 taken, one cancelled: the remaining entry shows 20,000 to hand back, never owed", () => {
    const view = orderViewFrom(
      read({
        rentals: [
          rental("r1", { stage: "out" }),
          rental("r2", { status: "canceled", stage: "canceled" }),
        ],
        deposits: {
          required: [{ rental_id: "r1", amount: 2000000 }],
          order_required: 0,
          required_total: 2000000,
          taken: [charged(4000000)],
        },
      }),
      NOW,
    );
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0]).toMatchObject({
      rentalId: "r1",
      amount: 2000000,
      toHandBack: 2000000,
    });
    expect(depositOwed(view.deposits)).toBe(false);
    expect(view.totals.deposit).toBe(2000000);
  });

  it("S2: held equal to what is asked, or less (part handed back): nothing to hand back beyond it", () => {
    for (const left of [2000000, 500000]) {
      const view = orderViewFrom(
        read({
          rentals: [rental("r1", { stage: "out" })],
          deposits: {
            required: [{ rental_id: "r1", amount: 2000000 }],
            order_required: 0,
            required_total: 2000000,
            taken: [charged(2000000, left)],
          },
        }),
        NOW,
      );
      expect(view.deposits[0].toHandBack, String(left)).toBe(0);
    }
  });

  it("S2: with nothing asked any more, all that is held is to hand back", () => {
    const view = orderViewFrom(
      read({
        rentals: [rental("r1", { status: "canceled", stage: "canceled" })],
        deposits: {
          required: [],
          order_required: 0,
          required_total: 0,
          taken: [charged(3000000, 2500000)],
        },
      }),
      NOW,
    );
    expect(view.deposits[0]).toMatchObject({ amount: 2500000, toHandBack: 2500000 });
  });

  it("M1 (probe C): a bike's 20,000 and the order's own 5,000, all 25,000 taken: one deposit, not owed", () => {
    const view = orderViewFrom(
      read({
        rentals: [rental("r1")],
        deposits: {
          required: [{ rental_id: "r1", amount: 2000000 }],
          order_required: 500000,
          required_total: 2500000,
          taken: [charged(2500000)],
        },
      }),
      NOW,
    );
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0]).toMatchObject({ amount: 2500000, toHandBack: 0 });
    expect(depositStatus(view.deposits[0])).toMatchObject({ key: "charged" });
    expect(depositOwed(view.deposits)).toBe(false);
    // Nothing taken yet: each asked at pickup, the order's own listed with
    // the first rental.
    const before = orderViewFrom(
      read({
        rentals: [rental("r1")],
        deposits: {
          required: [{ rental_id: "r1", amount: 2000000 }],
          order_required: 500000,
          required_total: 2500000,
          taken: [],
        },
      }),
      NOW,
    );
    expect(before.deposits.map((d) => [d.rentalId, d.amount])).toEqual([
      ["r1", 2000000],
      ["r1", 500000],
    ]);
    expect(before.deposits.every((d) => depositStatus(d).owed)).toBe(true);
  });

  it("M2 (probe D): an order with no rental shows its own deposit, as the order's: not taken, then taken", () => {
    const base = read();
    const asked = {
      required: [],
      order_required: 500000,
      required_total: 500000,
    };
    const before = orderViewFrom(
      read({ rentals: [], deposits: { ...asked, taken: [] } }),
      NOW,
    );
    expect(before.deposits).toHaveLength(1);
    expect(before.deposits[0]).toMatchObject({
      rentalId: base.order.id,
      productName: null,
      rentalStage: null,
      amount: 500000,
    });
    expect(depositStatus(before.deposits[0])).toMatchObject({ key: "notTaken" });
    expect(before.totals.deposit).toBe(500000);
    const after = orderViewFrom(
      read({ rentals: [], deposits: { ...asked, taken: [charged(500000)] } }),
      NOW,
    );
    expect(after.deposits).toHaveLength(1);
    expect(depositStatus(after.deposits[0])).toMatchObject({ key: "charged" });
    expect(depositOwed(after.deposits)).toBe(false);
  });
});

describe("Change bike before pickup (assign_order_units)", () => {
  const actionsOf = (more: Partial<OrderViewRead>) =>
    orderViewFrom(read(more), NOW).rentals.map((r) =>
      r.actions.some((a) => a.action === "assign_unit"),
    );

  it("offered on a held or reserved vehicle rental only", () => {
    expect(
      actionsOf({
        rentals: [
          rental("r1", { stage: "reserved" }),
          rental("r2", { stage: "held" }),
          rental("r3", { stage: "out" }),
          rental("r4", { stage: "draft" }),
          rental("r5", { stage: "returned" }),
          rental("r6", { stage: "reserved", product_type: "gear" }),
        ],
      }),
    ).toEqual([true, true, false, false, false, false]);
  });

  it("never on a cancelled or archived order", () => {
    for (const status of ["canceled", "archived"] as const)
      expect(
        actionsOf({
          order: { ...read().order, status, state: status },
          rentals: [rental("r1", { stage: "reserved" })],
        }),
        status,
      ).toEqual([false]);
  });
});

// CR3b (issue 151): a late return's late charge can be changed.
describe("Change late charge on a returned rental", () => {
  const offered = (more: Partial<OrderViewRead>) =>
    orderViewFrom(read(more), NOW).rentals.map((r) =>
      r.actions.some((a) => a.action === "change_late_charge"),
    );
  // The rental ends 30 Nov 03:00Z; the order was made with 60 minutes' grace.
  const late = { stage: "returned" as const, returned_at: "2026-11-30T05:00:00Z" };
  const noPermission = { ...read().may, change_price: false, waive_late_charge: false };

  it("offered on a late return only: not on time, inside the grace, early, or still out", () => {
    expect(
      offered({
        order: { ...read().order, charge_rules: rules(60) },
        rentals: [
          rental("r1", late),
          rental("r2", { stage: "returned", returned_at: "2026-11-30T03:00:00Z" }),
          rental("r3", { stage: "returned", returned_at: "2026-11-30T04:00:00Z" }),
          rental("r4", { stage: "returned", returned_at: "2026-11-29T03:00:00Z" }),
          rental("r5", { stage: "out" }),
        ],
      }),
    ).toEqual([true, false, false, false, false]);
  });

  // Review of PR 160: the order's own grace decides, not the shop's today.
  const rules = (grace: number) => ({
    version: 1 as const,
    day_counting: "periods_24h" as const,
    grace_minutes: grace,
    late_hourly: false,
  });
  const shopGrace = (minutes: number) => ({ ...read().settings, late_return_grace_minutes: minutes });
  // 90 minutes after the booked end.
  const ninety = { stage: "returned" as const, returned_at: "2026-11-30T04:30:00Z" };

  it("an order made with no grace, the shop's grace now 2 hours: 90 minutes late is late, offered", () => {
    expect(
      offered({
        order: { ...read().order, charge_rules: rules(0) },
        settings: shopGrace(120),
        rentals: [rental("r1", ninety)],
      }),
    ).toEqual([true]);
  });

  it("an order made with 2 hours' grace, the shop's grace now 0: 90 minutes late is inside the grace, not offered", () => {
    expect(
      offered({
        order: { ...read().order, charge_rules: rules(120) },
        settings: shopGrace(0),
        rentals: [rental("r1", ninety)],
      }),
    ).toEqual([false]);
  });

  it("needs the change-price or the waive permission; the edit-return-time permission is not needed", () => {
    expect(offered({ rentals: [rental("r1", late)], may: noPermission })).toEqual([false]);
    for (const one of ["change_price", "waive_late_charge"] as const)
      expect(
        offered({
          rentals: [rental("r1", late)],
          may: { ...noPermission, [one]: true, edit_return_time: false },
        }),
        one,
      ).toEqual([true]);
  });

  it("never on a cancelled or archived order", () => {
    for (const status of ["canceled", "archived"] as const)
      expect(
        offered({
          order: { ...read().order, status, state: status },
          rentals: [rental("r1", late)],
        }),
        status,
      ).toEqual([false]);
  });
});

// A staff price change's reason is optional (Mark, 4 Dec 2026): the page
// knows the change by price_changed (override_by), with or without one.
describe("a staff price change on the page", () => {
  it("counted in the totals' price changes with no reason, and with one", () => {
    for (const reason of [null, "Long stay"]) {
      const view = orderViewFrom(
        read({
          lines: [
            line("l1", "c1", "r1", {
              list_price: 100000,
              amount: 90000,
              price_changed: true,
              override_reason: reason,
            }),
          ],
        }),
        NOW,
      );
      expect(view.totals.priceChanges, String(reason)).toBe(-10000);
      expect(view.rentals[0].lines[0]).toMatchObject({ listPrice: 100000, overrideReason: reason });
    }
    // A line priced below its list by a coupon or a season is not a change.
    expect(
      orderViewFrom(read({ lines: [line("l1", "c1", "r1", { list_price: 100000 })] }), NOW).totals
        .priceChanges,
    ).toBeNull();
  });
});

// Review of PR 110: S2 and two survivors of the deposit mapper.
describe("the order's own deposit and the combined entry (review of PR 110)", () => {
  it("S2: the order's own deposit sits on the first live rental, never a cancelled one, and is asked at its pickup", () => {
    const view = orderViewFrom(
      read({
        rentals: [
          rental("r1", { status: "canceled", stage: "canceled" }),
          rental("r2", { product_name: "Honda PCX", stage: "reserved" }),
        ],
        deposits: { required: [], order_required: 500000, required_total: 500000, taken: [] },
      }),
      NOW,
    );
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0]).toMatchObject({
      rentalId: "r2",
      productName: "Honda PCX",
      rentalStage: "reserved",
      amount: 500000,
    });
    // The pickup dialog takes what is owed on the rentals it picks up.
    expect(depositStatus(view.deposits[0])).toMatchObject({ key: "requiredAtPickup", owed: true });
  });

  it("the combined entry names each product once, in order, and takes the first entry's stage", () => {
    const view = orderViewFrom(
      read({
        rentals: [
          rental("r1", { stage: "out" }),
          rental("r2", { stage: "reserved" }),
          rental("r3", { product_name: "Honda PCX", stage: "reserved" }),
        ],
        deposits: {
          required: [
            { rental_id: "r1", amount: 100000 },
            { rental_id: "r2", amount: 100000 },
            { rental_id: "r3", amount: 200000 },
          ],
          order_required: 0,
          required_total: 400000,
          taken: [
            {
              mode: "charge",
              left: 100000,
              events: [{ type: "charged", at: "2026-11-27T03:00:00Z", amount: 100000 }],
            },
          ],
        },
      }),
      NOW,
    );
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0]).toMatchObject({
      productName: "Yamaha NMAX 155, Honda PCX",
      rentalStage: "out",
      amount: 400000,
    });
  });
});

// Mark, 4 Dec 2026, decision 1: a staff price change on a long rental is
// shown as ONE line for the whole rental ("75 days, ฿5,000"); billing stays
// monthly (the charges keep their months).
function charge(
  id: string,
  more: { kind: string; total: number; due_at?: string },
): OrderViewRead["charges"][number] {
  return {
    id,
    kind: more.kind,
    status: "open",
    due_at: more.due_at ?? null,
    priced_at: "2026-11-25T03:00:00Z",
    created_at: "2026-11-25T03:00:00Z",
    total: more.total,
    rate_groups: [],
  } as OrderViewRead["charges"][number];
}

describe("a changed long rental shown as one line", () => {
  const month = (id: string, charge: string, start: string, end: string, amount: number, list: number) =>
    line(id, charge, "r1", {
      period_start: start,
      period_end: end,
      amount,
      list_price: list,
      price_changed: true,
      override_reason: "Long stay",
    });

  it("three month lines at ฿2,000 / ฿2,000 / ฿1,000 (list ฿22,500) are one line of ฿5,000 over the 75 days", () => {
    const view = orderViewFrom(
      read({
        rentals: [rental("r1", { starts_at: "2026-12-05T03:00:00Z", ends_at: "2027-02-18T03:00:00Z" })],
        lines: [
          month("l1", "c1", "2026-12-05T03:00:00Z", "2027-01-04T03:00:00Z", 200000, 900000),
          month("l2", "c2", "2027-01-04T03:00:00Z", "2027-02-03T03:00:00Z", 200000, 900000),
          month("l3", "c3", "2027-02-03T03:00:00Z", "2027-02-18T03:00:00Z", 100000, 450000),
        ],
        charges: [
          charge("c1", { kind: "booking", total: 200000 }),
          charge("c2", { kind: "period", total: 200000, due_at: "2027-01-04T03:00:00Z" }),
          charge("c3", { kind: "period", total: 100000, due_at: "2027-02-03T03:00:00Z" }),
        ],
      }),
      NOW,
    );
    const periods = view.rentals[0].lines.filter((l) => l.kind === "period");
    expect(periods).toHaveLength(1);
    expect(periods[0]).toMatchObject({
      amount: 500000,
      listPrice: 2250000,
      overrideReason: "Long stay",
      period: { n: null, startsAt: "2026-12-05T03:00:00Z", endsAt: "2027-02-18T03:00:00Z" },
    });
  });

  it("a long rental with no price change keeps its months", () => {
    const view = orderViewFrom(
      read({
        rentals: [rental("r1")],
        lines: [
          line("l1", "c1", "r1", { period_end: "2026-11-28T03:00:00Z" }),
          line("l2", "c2", "r1", { period_start: "2026-11-28T03:00:00Z" }),
        ],
      }),
      NOW,
    );
    expect(view.rentals[0].lines.filter((l) => l.kind === "period")).toHaveLength(2);
  });
});

/**
 * Issue 137 (Mark, 14 Dec 2026): after chained re-prices the Credits figure
 * nets in the take-backs, and the line that takes a credit back says
 * "Credit reversed". Such a line is a `manual` line above 0 on a charge of
 * kind `difference`: editCharges() (packages/booking/src/order-edits.ts)
 * and revert_return() are the only writers of one (pinned by
 * credit-reversal-writers.test.ts). Subtotal + Credits = Total, and what is
 * due is the read's money, untouched. No VAT here: a shop without VAT.
 */
describe("credits after chained re-prices (issue 137)", () => {
  const periodLine = (id: string, chargeId: string, amount: number) =>
    line(id, chargeId, "r1", { amount, periods: { unit: "day", count: 3 } });
  const creditLine = (id: string, chargeId: string, amount: number) =>
    line(id, chargeId, "r1", { kind: "credit", amount, periods: null, note: "Taken back from charge x" });
  const reversalLine = (id: string, chargeId: string, amount: number) =>
    line(id, chargeId, "r1", { kind: "manual", amount, periods: null, note: "Taken back from charge x" });
  /** Every charge settled: nothing is due. */
  const settled = (charges: OrderViewRead["charges"], paid: number): Partial<OrderViewRead> => ({
    charges,
    money: {
      balance: 0,
      open: 0,
      credit: 0,
      paid,
      charges: charges.map((c) => ({
        charge_id: c.id,
        status: "open",
        total: c.total,
        allocated: c.total,
        open: 0,
        settled: true,
        due: "2026-11-25T03:00:00Z",
        from_credit: 0,
      })),
    },
  });
  const sumOfShownLines = (view: ReturnType<typeof orderViewFrom>) =>
    view.rentals.flatMap((r) => r.lines).reduce((s, l) => s + l.amount, 0);

  it("guard: no re-price, one early-return credit: Credits as before, no reversal", () => {
    const view = orderViewFrom(
      read({
        lines: [periodLine("l1", "c-b", 90000), creditLine("l2", "c-e", -30000)],
        ...settled(
          [charge("c-b", { kind: "booking", total: 90000 }), charge("c-e", { kind: "early_return", total: -30000 })],
          60000,
        ),
      }),
      NOW,
    );
    expect(view.totals).toMatchObject({ listTotal: 90000, credits: -30000, total: 60000 });
    expect(view.rentals[0].lines.filter((l) => l.reversal)).toEqual([]);
    expect(dueOf(view, NOW).dueNow).toBe(0);
  });

  it("guard: one re-price (฿540 paid, then ฿500): Credits −฿540, Subtotal ฿1,040, Total ฿500, no reversal", () => {
    const view = orderViewFrom(
      read({
        lines: [periodLine("l1", "c-b", 54000), periodLine("l2", "c-d1", 50000), creditLine("l3", "c-d1", -54000)],
        ...settled(
          [charge("c-b", { kind: "booking", total: 54000 }), charge("c-d1", { kind: "difference", total: -4000 })],
          54000,
        ),
      }),
      NOW,
    );
    expect(view.totals).toMatchObject({ listTotal: 104000, credits: -54000, total: 50000 });
    expect(view.rentals[0].lines.filter((l) => l.reversal)).toEqual([]);
  });

  it("pin: two chained re-prices (฿540, ฿500, ฿540 again): Credits −฿1,040, Subtotal ฿1,580, Total ฿540, nothing due", () => {
    const view = orderViewFrom(
      read({
        lines: [
          periodLine("l1", "c-b", 54000),
          periodLine("l2", "c-d1", 50000),
          creditLine("l3", "c-d1", -54000),
          periodLine("l4", "c-d2", 54000),
          creditLine("l5", "c-d2", -54000),
          creditLine("l6", "c-d2", -50000),
          reversalLine("l7", "c-d2", 54000),
        ],
        ...settled(
          [
            charge("c-b", { kind: "booking", total: 54000 }),
            charge("c-d1", { kind: "difference", total: -4000 }),
            charge("c-d2", { kind: "difference", total: 4000 }),
          ],
          54000,
        ),
      }),
      NOW,
    );
    expect(view.totals).toMatchObject({ listTotal: 158000, credits: -104000, total: 54000 });
    expect(view.totals.listTotal! + view.totals.credits!).toBe(view.totals.total);
    expect(view.rentals[0].total).toBe(54000);
    expect(sumOfShownLines(view)).toBe(view.totals.total);
    expect(view.payments.paid).toBe(54000);
    expect(dueOf(view, NOW)).toEqual({ dueNow: 0, dueLater: 0 });
  });

  it("pin: the line that takes a credit back is flagged a reversal, and only that line", () => {
    const view = orderViewFrom(
      read({
        lines: [
          periodLine("l1", "c-b", 54000),
          periodLine("l2", "c-d1", 50000),
          creditLine("l3", "c-d1", -54000),
          periodLine("l4", "c-d2", 54000),
          creditLine("l5", "c-d2", -54000),
          creditLine("l6", "c-d2", -50000),
          reversalLine("l7", "c-d2", 54000),
        ],
        ...settled(
          [
            charge("c-b", { kind: "booking", total: 54000 }),
            charge("c-d1", { kind: "difference", total: -4000 }),
            charge("c-d2", { kind: "difference", total: 4000 }),
          ],
          54000,
        ),
      }),
      NOW,
    );
    expect(view.rentals[0].lines.map((l) => [l.id, l.reversal])).toEqual([
      ["l1", false],
      ["l2", false],
      ["l3", false],
      ["l4", false],
      ["l5", false],
      ["l6", false],
      ["l7", true],
    ]);
  });

  it("pin: revert_return() of an early return with money on its difference: Credits −฿300, Subtotal ฿840, Total ฿540", () => {
    // ฿540 paid; returned early, re-priced to ฿300 for the days used (a −฿240
    // difference, refunded); the return reverted: a +฿240 difference takes it
    // back line by line (the ฿300 period as a credit, the −฿540 credit as a
    // manual ฿540).
    const view = orderViewFrom(
      read({
        lines: [
          periodLine("l1", "c-b", 54000),
          periodLine("l2", "c-d1", 30000),
          creditLine("l3", "c-d1", -54000),
          creditLine("l4", "c-d2", -30000),
          reversalLine("l5", "c-d2", 54000),
        ],
        ...settled(
          [
            charge("c-b", { kind: "booking", total: 54000 }),
            charge("c-d1", { kind: "difference", total: -24000 }),
            charge("c-d2", { kind: "difference", total: 24000 }),
          ],
          54000,
        ),
      }),
      NOW,
    );
    expect(view.totals).toMatchObject({ listTotal: 84000, credits: -30000, total: 54000 });
    expect(view.rentals[0].lines.find((l) => l.id === "l5")?.reversal).toBe(true);
  });

  it("pin: nothing to take back: no reversal; a staff manual line above 0 on another charge stays a plain charge, out of Credits", () => {
    const view = orderViewFrom(
      read({
        lines: [
          periodLine("l1", "c-b", 54000),
          line("l2", "c-a", "r1", { kind: "manual", amount: 80000, product_name: null, note: "Scratched side panel", periods: null }),
          periodLine("l3", "c-d1", 50000),
          creditLine("l4", "c-d1", -54000),
        ],
        ...settled(
          [
            charge("c-b", { kind: "booking", total: 54000 }),
            charge("c-a", { kind: "addition", total: 80000 }),
            charge("c-d1", { kind: "difference", total: -4000 }),
          ],
          134000,
        ),
      }),
      NOW,
    );
    expect(view.totals).toMatchObject({ listTotal: 184000, credits: -54000, total: 130000 });
    const staff = view.rentals[0].lines.find((l) => l.id === "l2");
    expect(staff).toMatchObject({ name: "Scratched side panel", amount: 80000, reversal: false });
    expect(view.rentals[0].lines.filter((l) => l.reversal)).toEqual([]);
  });
});

// Issue 333, point 3 (Mark, 20 Dec 2026): after a swap the screen names the
// CURRENT model wherever it means the bike. order_view() gives it beside
// the booked one (current_product_id, current_product_name); charge history
// keeps the booked names, and the deposit asked stays the booking's.
describe("the rental's current model after a swap (issue 333, point 3)", () => {
  const swapped = (id: string, more: Partial<OrderViewRead["rentals"][number]> = {}) =>
    rental(id, {
      product_id: "p-click",
      product_name: "Click 160",
      current_product_id: "p-pcx",
      current_product_name: "PCX 160",
      ...more,
    });

  it("the line and 'Pick up {name}' name the current model", () => {
    const view = orderViewFrom(
      read({
        order: { ...read().order, state: "mixed" },
        rentals: [rental("r1", { stage: "out" }), swapped("r2")],
      }),
      NOW,
    );
    expect(view.rentals.map((r) => r.productName)).toEqual([
      "Yamaha NMAX 155",
      "PCX 160",
    ]);
    expect(view.main).toEqual({
      action: "pick_up",
      rentalId: "r2",
      productName: "PCX 160",
    });
  });

  it("a read without the two keys (an order view from before the migration) names the booked model", () => {
    const view = orderViewFrom(
      read({
        rentals: [
          rental("r1", { product_id: "p-click", product_name: "Click 160" }),
        ],
        lines: [line("l1", "c1", "r1", { product_id: "p-click", product_name: "Click 160" })],
        deposits: {
          required: [{ rental_id: "r1", amount: 300000 }],
          order_required: 0,
          required_total: 300000,
          taken: [],
        },
      }),
      NOW,
    );
    expect(view.rentals[0].productName).toBe("Click 160");
    expect(view.rentals[0].lines.map((l) => l.otherVehicle)).toEqual([null]);
    expect(view.deposits[0]).toMatchObject({ productName: "Click 160", amount: 300000 });
  });

  it("the 'other vehicle' mark is on the old bike's period line, never on the current bike's", () => {
    const view = orderViewFrom(
      read({
        rentals: [swapped("r1", { stage: "out" })],
        lines: [
          line("l1", "c1", "r1", { product_id: "p-click", product_name: "Click 160" }),
          line("l2", "c1", "r1", { product_id: "p-pcx", product_name: "PCX 160" }),
        ],
      }),
      NOW,
    );
    expect(view.rentals[0].productName).toBe("PCX 160");
    expect(
      view.rentals[0].lines.map((l) => [l.id, l.otherVehicle]),
    ).toEqual([
      ["l1", { productName: "Click 160", plate: null }],
      ["l2", null],
    ]);
  });

  // A pin (green before the review round): Mark's decision on the mark (Q1).
  // move_unit() moves a booked Click 160's unit to PCX 160 before pickup: the
  // charges keep the booked product, so every period line is the other
  // vehicle's under the heading "PCX 160".
  it("pin: a unit moved to another model (move_unit) is named in the heading, and each period line carries the mark '· Click 160'", () => {
    const view = orderViewFrom(
      read({
        rentals: [swapped("r1", { stage: "reserved" })],
        lines: [
          line("l1", "c1", "r1", { product_id: "p-click", product_name: "Click 160" }),
          line("l2", "c2", "r1", { product_id: "p-click", product_name: "Click 160" }),
        ],
      }),
      NOW,
    );
    expect(view.rentals[0].productName).toBe("PCX 160");
    expect(view.rentals[0].lines.map((l) => [l.id, l.otherVehicle])).toEqual([
      ["l1", { productName: "Click 160", plate: null }],
      ["l2", { productName: "Click 160", plate: null }],
    ]);
  });

  it("the deposit box names the current model; the amount asked stays the booking's", () => {
    const deposits = {
      required: [{ rental_id: "r1", amount: 300000 }],
      order_required: 0,
      required_total: 300000,
      taken: [],
    };
    const view = orderViewFrom(read({ rentals: [swapped("r1")], deposits }), NOW);
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0]).toMatchObject({
      rentalId: "r1",
      productName: "PCX 160",
      amount: 300000,
    });
    // The order's own deposit sits on its first live rental: named the same way.
    const own = orderViewFrom(
      read({
        rentals: [swapped("r1")],
        deposits: { required: [], order_required: 500000, required_total: 500000, taken: [] },
      }),
      NOW,
    );
    expect(own.deposits[0]).toMatchObject({ productName: "PCX 160", amount: 500000 });
  });
});

/**
 * Issue 333 point 2 (Mark, 20 Dec 2026): "Month n" only for a charge of a
 * long rental (over LONG_RENTAL_DAYS by pricing's own rule) that has a
 * period charge; a period charge of any other rental is a "Rental period".
 */
describe("issue 333: month names only on a long monthly rental", () => {
  const P = "2026-11-27T03:00:00Z";
  const day = (n: number) => new Date(Date.parse(P) + n * 86_400_000).toISOString();
  const named = (r: OrderViewRead) =>
    orderViewFrom(r, NOW).charges.map((c) => `${c.id} ${c.name.kind === "month" ? `month ${c.name.n}` : c.name.kind}`);
  const voided = (c: OrderViewRead["charges"][number]) => ({ ...c, status: "void" as const });
  /** A booking of `days`, extended to `to`, the extension then re-issued by a swap. */
  const extendedThenSwapped = (days: number, to: number) =>
    read({
      rentals: [rental("r1", { starts_at: P, ends_at: day(to) })],
      lines: [
        line("l1", "c1", "r1", { period_start: P, period_end: day(days), periods: { unit: "day", count: days } }),
        line("l2", "c2", "r1", { period_start: day(days), period_end: day(to), periods: { unit: "day", count: to - days }, void: true }),
        line("l3", "c3", "r1", { period_start: day(days), period_end: day(to), periods: { unit: "day", count: to - days } }),
      ],
      charges: [
        charge("c1", { kind: "booking", total: 50000, due_at: P }),
        voided(charge("c2", { kind: "extension", total: 50000, due_at: day(days) })),
        charge("c3", { kind: "period", total: 50000, due_at: day(days) }),
      ],
      money: { ...read().money, charges: [] },
    });

  it("pin: a 1-day rental extended, the extension re-issued by a swap: Booking, Extension, Rental period (not Month 1 / Month 2)", () => {
    expect(named(extendedThenSwapped(1, 2))).toEqual(["c1 booking", "c2 extension", "c3 period"]);
  });

  it("pin: the boundary, 30 days: no month names", () => {
    expect(named(extendedThenSwapped(29, 30))).toEqual(["c1 booking", "c2 extension", "c3 period"]);
  });

  it("pin: the boundary, 31 days: Month 1 and Month 2", () => {
    expect(
      named(
        read({
          rentals: [rental("r1", { starts_at: P, ends_at: day(31) })],
          lines: [
            line("l1", "c1", "r1", { period_start: P, period_end: day(30), periods: { unit: "day", count: 30 } }),
            line("l2", "c2", "r1", { period_start: day(30), period_end: day(31), periods: { unit: "day", count: 1 } }),
          ],
          charges: [
            charge("c1", { kind: "booking", total: 900000, due_at: P }),
            charge("c2", { kind: "period", total: 30000, due_at: day(30) }),
          ],
          money: { ...read().money, charges: [] },
        }),
      ),
    ).toEqual(["c1 month 1", "c2 month 2"]);
  });

  it("pin: a flat-priced 45-day rental, one booking charge and no period charge: Booking", () => {
    expect(
      named(
        read({
          rentals: [rental("r1", { starts_at: P, ends_at: day(45) })],
          lines: [line("l1", "c1", "r1", { period_start: P, period_end: day(45), periods: null })],
          charges: [charge("c1", { kind: "booking", total: 500000, due_at: P })],
          money: { ...read().money, charges: [] },
        }),
      ),
    ).toEqual(["c1 booking"]);
  });

  it("pin: a long monthly rental beside a short one with a re-issued period charge: only the long rental's months are numbered", () => {
    expect(
      named(
        read({
          rentals: [
            rental("r1", { starts_at: P, ends_at: day(45) }),
            rental("r2", { product_name: "Honda PCX", starts_at: P, ends_at: day(2) }),
          ],
          lines: [
            line("l1", "c1", "r1", { period_start: P, period_end: day(30), periods: { unit: "day", count: 30 } }),
            line("l2", "c1", "r2", { period_start: P, period_end: day(1), periods: { unit: "day", count: 1 } }),
            line("l3", "c2", "r1", { period_start: day(30), period_end: day(45), periods: { unit: "day", count: 15 } }),
            line("l4", "c3", "r2", { period_start: day(1), period_end: day(2), periods: { unit: "day", count: 1 }, void: true }),
            line("l5", "c4", "r2", { period_start: day(1), period_end: day(2), periods: { unit: "day", count: 1 } }),
          ],
          charges: [
            charge("c1", { kind: "booking", total: 950000, due_at: P }),
            charge("c2", { kind: "period", total: 450000, due_at: day(30) }),
            voided(charge("c3", { kind: "extension", total: 50000, due_at: day(1) })),
            charge("c4", { kind: "period", total: 50000, due_at: day(1) }),
          ],
          money: { ...read().money, charges: [] },
        }),
      ),
    ).toEqual(["c1 month 1", "c2 month 2", "c3 extension", "c4 period"]);
  });
});

/**
 * Issue 333 point 4 (Mark, 20 Dec 2026): a period line's count is the
 * rental's days only when that line spans the whole rental; otherwise the
 * rental's days by the order's charge rules.
 */
describe("issue 333: the line's day count", () => {
  const P = "2026-11-27T03:00:00Z";
  const at = (minutes: number) => new Date(Date.parse(P) + minutes * 60_000).toISOString();
  const DAY = 24 * 60;
  const daysOf = (r: OrderViewRead) => orderViewFrom(r, NOW).rentals[0].days;

  it("pin: a 1-day ฿500 rental plus a ฿500 extension line ending 2 days after pickup: 2 days (not 1)", () => {
    expect(
      daysOf(
        read({
          rentals: [rental("r1", { starts_at: P, ends_at: at(2 * DAY) })],
          lines: [
            line("l1", "c1", "r1", { period_start: P, period_end: at(DAY), amount: 50000, periods: { unit: "day", count: 1 } }),
            line("l2", "c2", "r1", { period_start: at(DAY), period_end: at(2 * DAY), amount: 50000, periods: { unit: "day", count: 1 } }),
          ],
          charges: [charge("c1", { kind: "booking", total: 50000 }), charge("c2", { kind: "extension", total: 50000 })],
          money: { ...read().money, charges: [] },
        }),
      ),
    ).toBe(2);
  });

  it("pin: a paid 3-day ฿1,200 line kept beside a new 2-day ฿900 line after shortening: 2 days (not 3)", () => {
    expect(
      daysOf(
        read({
          rentals: [rental("r1", { starts_at: P, ends_at: at(2 * DAY) })],
          lines: [
            line("l1", "c1", "r1", { period_start: P, period_end: at(3 * DAY), amount: 120000, periods: { unit: "day", count: 3 } }),
            line("l2", "c2", "r1", { period_start: P, period_end: at(2 * DAY), amount: 90000, periods: { unit: "day", count: 2 } }),
            line("l3", "c2", "r1", { kind: "credit", period_start: null, period_end: null, amount: -120000, periods: null }),
          ],
          charges: [charge("c1", { kind: "booking", total: 120000 }), charge("c2", { kind: "difference", total: -30000 })],
          money: { ...read().money, charges: [] },
        }),
      ),
    ).toBe(2);
  });

  // A price list of ฿500 for 1 day, ฿900 for 2 and ฿1,200 for 3. Booked
  // for a day (฿500), extended to end exactly 2 days after pickup (฿400
  // more) or one minute later (฿700 more): neither line spans the rental,
  // so its booked days count, as pricing counts them (no grace: the grace
  // is for a recorded return only, and a return never moves the booked end).
  const bookedFor = (end: number, extension: number) =>
    daysOf(
      read({
        rentals: [rental("r1", { starts_at: P, ends_at: at(end) })],
        lines: [
          line("l1", "c1", "r1", { period_start: P, period_end: at(DAY), amount: 50000, periods: { unit: "day", count: 1 } }),
          line("l2", "c2", "r1", { period_start: at(DAY), period_end: at(end), amount: extension, periods: { unit: "day", count: 1 } }),
        ],
        charges: [charge("c1", { kind: "booking", total: 50000 }), charge("c2", { kind: "extension", total: extension })],
        money: { ...read().money, charges: [] },
      }),
    );

  it("pin: the boundary: booked for exactly 2 days is 2 days", () => {
    expect(bookedFor(2 * DAY, 40000)).toBe(2);
  });

  it("pin: the boundary: booked one minute longer is 3 days", () => {
    expect(bookedFor(2 * DAY + 1, 70000)).toBe(3);
  });

  it("guard: an untouched booking line spanning the rental keeps its own count", () => {
    // On calendar days the rental's dates would count 4; the line says 3.
    expect(
      daysOf(
        read({
          order: {
            ...read().order,
            charge_rules: { version: 1, day_counting: "calendar_days", grace_minutes: 0, late_hourly: false },
          },
        }),
      ),
    ).toBe(3);
  });
});

/**
 * Issue 333 point 5 (Mark, 20 Dec 2026): the customer card's earlier orders
 * leave this order out. completed_rentals() counts it once it is not
 * canceled and has a returned booked vehicle rental.
 */
describe("issue 333: earlier orders leave this order out", () => {
  const earlier = (n: number, order: Partial<OrderViewRead["order"]>, r: Partial<OrderViewRead["rentals"][number]>) =>
    orderViewFrom(
      read({
        order: { ...read().order, ...order },
        customer: { ...read().customer!, completed_rentals: n },
        rentals: [rental("r1", r)],
      }),
      NOW,
    ).customer?.earlierOrders;
  const returned = { stage: "returned" as const, picked_up_at: "2026-11-20T03:00:00Z", returned_at: "2026-11-23T03:00:00Z" };

  it("pin: this order returned, completed_rentals 1: First order (not 1 earlier order)", () => {
    const count = earlier(1, { state: "returned" }, returned)!;
    expect(count).toBe(0);
    const t = createTranslator({ locale: "en", messages: en, namespace: "OrderPage" });
    expect(t("customer.earlierOrders", { count })).toBe("First order");
  });

  it("pin: this order returned, completed_rentals 2: 1", () => {
    expect(earlier(2, { state: "returned" }, returned)).toBe(1);
  });

  it("pin: this order out, completed_rentals 1: stays 1", () => {
    expect(earlier(1, { state: "out" }, { stage: "out", picked_up_at: "2026-11-25T03:00:00Z" })).toBe(1);
  });

  it("pin: this order reserved, completed_rentals 1: stays 1", () => {
    expect(earlier(1, {}, {})).toBe(1);
  });

  it("pin: this order canceled, completed_rentals 1: stays 1", () => {
    expect(earlier(1, { status: "canceled" }, returned)).toBe(1);
  });

  it("pin: never below 0", () => {
    expect(earlier(0, { state: "returned" }, returned)).toBe(0);
  });
});

/**
 * Issue 333 (Mark, 20 Dec 2026): the deposit card's "Taken once for this
 * rental" note follows the month names: a long monthly rental, never a
 * daily order with a swap's re-issued period charge.
 */
describe("issue 333: the deposit's taken-once note", () => {
  const P = "2026-11-27T03:00:00Z";
  const day = (n: number) => new Date(Date.parse(P) + n * 86_400_000).toISOString();
  const deposits: OrderViewRead["deposits"] = {
    required: [{ rental_id: "r1", amount: 500000 }],
    order_required: 0,
    required_total: 500000,
    taken: [{ mode: "charge", left: 500000, events: [{ type: "charged", at: P, amount: 500000 }] }],
  };
  const longRentalOf = (days: number, booked: number) =>
    orderViewFrom(
      read({
        rentals: [rental("r1", { starts_at: P, ends_at: day(days) })],
        lines: [
          line("l1", "c1", "r1", { period_start: P, period_end: day(booked), periods: { unit: "day", count: booked } }),
          line("l2", "c2", "r1", { period_start: day(booked), period_end: day(days), periods: { unit: "day", count: days - booked } }),
        ],
        charges: [
          charge("c1", { kind: "booking", total: 50000, due_at: P }),
          charge("c2", { kind: "period", total: 50000, due_at: day(booked) }),
        ],
        money: { ...read().money, charges: [] },
        deposits,
      }),
      NOW,
    ).deposits.map((d) => d.longRental);

  it("pin: a daily order with a swap's re-issued period charge: no taken-once note", () => {
    expect(longRentalOf(2, 1)).toEqual([false]);
  });

  it("pin: a long monthly rental keeps it", () => {
    expect(longRentalOf(45, 30)).toEqual([true]);
  });
});

describe("an extra charge: is an older charge still open", () => {
  const T = "2026-11-25T04:00:00Z";
  const money = (allocated: number, from_credit: number, rentOpen: number) =>
    orderViewFrom(
      read({
        charges: [
          ...read().charges,
          { ...read().charges[0], id: "c2", kind: "staff_charge", due_at: T, created_at: T, total: 80000, rate_groups: [] },
        ],
        money: {
          ...read().money,
          charges: [
            { ...read().money.charges[0], allocated: 90000 - rentOpen, open: rentOpen, settled: rentOpen === 0 },
            {
              charge_id: "c2",
              status: "open",
              total: 80000,
              allocated,
              open: 80000 - allocated,
              settled: allocated === 80000,
              due: T,
              from_credit,
            },
          ],
        },
      }),
      NOW,
    ).charges;

  it.each([
    ["nothing on it, the rent open", 0, 0, 90000, true],
    ["the rent paid", 0, 0, 0, false],
    ["credit alone, in part", 30000, 30000, 0, false],
    ["a payment", 80000, 0, 0, false],
  ])("%s", (_, allocated, credit, rentOpen, expected) => {
    const [rent, extra] = money(allocated, credit, rentOpen);
    expect(extra.olderOpen).toBe(expected);
    // Only an extra charge is kept from the deposit by itself: nothing is said of another.
    expect(rent).not.toHaveProperty("olderOpen");
  });
});

// The X at the end of a line (one-order-page.md, 19.2 to 19.4).
describe("the X that removes a line", () => {
  const helmet = (more: Partial<OrderViewRead["rentals"][number]> = {}) =>
    rental("h1", { parent_rental_id: "r1", product_name: "Helmet", product_type: "gear", units: [], ...more });
  const two = (more: Partial<OrderViewRead> = {}) =>
    read({
      rentals: [rental("r1"), helmet(), rental("r2", { product_name: "Honda CB500X" })],
      lines: [
        line("l1", "c1", "r1"),
        line("l2", "c1", "h1", { kind: "extra", product_name: "Helmet", amount: 15000 }),
        line("l3", "c1", "r2"),
      ],
      ...more,
    });
  const of = (r: OrderViewRead) => {
    const view = orderViewFrom(r, NOW);
    return {
      bikes: view.rentals.filter((x) => x.remove).map((x) => x.id),
      extras: view.rentals.flatMap((x) => x.lines.flatMap((l) => l.remove?.rentalId ?? [])),
    };
  };
  const order = (over: Partial<OrderViewRead["order"]>) => ({ ...read().order, ...over });

  it("each reserved, held or draft bike and each extra has one, with its name and plate", () => {
    expect(of(two())).toEqual({ bikes: ["r1", "r2"], extras: ["h1"] });
    for (const [status, stage] of [["new", "held"], ["draft", "draft"]] as const)
      expect(
        of(
          two({
            order: order({ status, state: status }),
            rentals: two().rentals.map((r) => ({ ...r, stage })),
          }),
        ),
        status,
      ).toEqual({ bikes: ["r1", "r2"], extras: ["h1"] });
    const [bike] = orderViewFrom(two(), NOW).rentals;
    expect(bike.remove).toEqual({ rentalId: "r1", name: bike.productName, plate: bike.plate });
    expect(bike.lines[1].remove).toEqual({ rentalId: "h1", name: "Helmet", plate: null });
  });

  it("a helmet that is free with the bike (฿0) has its X", () => {
    const [l1, l2, l3] = two().lines;
    expect(of(two({ lines: [l1, { ...l2, amount: 0 }, l3] })).extras).toEqual(["h1"]);
  });

  it("row 9: the only bike has none, whatever extras it has; the extra still has its own", () => {
    expect(of(two({ rentals: [rental("r1"), helmet()] }))).toEqual({ bikes: [], extras: ["h1"] });
    // A bike removed before doesn't count as another line.
    expect(
      of(two({ rentals: [rental("r1"), helmet(), rental("r2", { status: "canceled", stage: "canceled" })] })),
    ).toEqual({ bikes: [], extras: ["h1"] });
  });

  it("rows 10 and 11: a bike that is out or back has none, nor have its extras; one still reserved beside it has", () => {
    for (const stage of ["out", "returned"] as const) {
      const [r1, h1, r2] = two().rentals;
      expect(of(two({ rentals: [{ ...r1, stage }, h1, r2] })), stage).toEqual({ bikes: ["r2"], extras: [] });
      expect(of(two({ rentals: [{ ...r1, stage }, { ...h1, stage }, { ...r2, stage }] })), stage).toEqual({
        bikes: [],
        extras: [],
      });
    }
  });

  it("an order from the booking page has none while it is held, and has them once it is reserved", () => {
    const held = two().rentals.map((r) => ({ ...r, stage: "held" as const }));
    for (const channel of ["booking_page", "marketplace", "api"] as const) {
      expect(of(two({ order: order({ status: "new", state: "new", channel }), rentals: held })), channel).toEqual({
        bikes: [],
        extras: [],
      });
      expect(of(two({ order: order({ channel }) })), channel).toEqual({ bikes: ["r1", "r2"], extras: ["h1"] });
    }
  });

  it("a canceled or archived order has none", () => {
    for (const status of ["canceled", "archived"])
      expect(of(two({ order: order({ status, state: status }) })), status).toEqual({ bikes: [], extras: [] });
  });

  it("an extra billed by the month has one X, on its first line that counts", () => {
    const month = (id: string, isVoid: boolean) =>
      line(id, "c1", "h1", { kind: "extra", product_name: "Helmet", void: isVoid });
    const [bike] = orderViewFrom(
      two({ lines: [line("l1", "c1", "r1"), month("old", true), month("m1", false), month("m2", false)] }),
      NOW,
    ).rentals;
    expect(bike.lines.filter((l) => l.remove).map((l) => l.id)).toEqual(["m1"]);
  });

  it("what was removed is not listed, and the sums stay", () => {
    const gone = { status: "canceled", stage: "canceled" as const };
    const [r1, , r2] = two().rentals;
    const paid = [
      line("l1", "c1", "r1"),
      line("l2", "c1", "h1", { kind: "extra", amount: 15000 }),
      line("l4", "c2", "h1", { kind: "credit", amount: -14900 }),
      line("l3", "c1", "r2"),
    ];
    const all = orderViewFrom(two({ lines: paid }), NOW);
    const view = orderViewFrom(two({ rentals: [r1, helmet(gone), r2], lines: paid }), NOW);
    expect(view.rentals[0].lines.map((l) => l.id)).toEqual(["l1"]);
    // The helmet's own lines still count in the bike's sum: they are money.
    expect(view.rentals[0].total).toBe(90100);
    expect(view.totals).toEqual(all.totals);
    const bikeGone = orderViewFrom(two({ rentals: [{ ...r1, ...gone }, helmet(gone), r2], lines: paid }), NOW);
    expect(bikeGone.rentals.map((r) => r.id)).toEqual(["r2"]);
    expect(bikeGone.totals).toEqual(all.totals);
  });

  it("a canceled order lists every line, as before", () => {
    const view = orderViewFrom(
      two({
        order: order({ status: "canceled", state: "canceled" }),
        rentals: two().rentals.map((r) => ({ ...r, status: "canceled", stage: "canceled" as const })),
      }),
      NOW,
    );
    expect(view.rentals.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(view.rentals[0].lines).toHaveLength(2);
  });
});

describe("old lines, made void by a new price, are not listed under Lines (Mark, 25 Dec 2026)", () => {
  type Charge = OrderViewRead["charges"][number];
  const charge = (id: string, total: number, more: Partial<Charge> = {}): Charge => ({
    ...read().charges[0],
    id,
    total,
    ...more,
  });
  const old = (id: string, chargeId: string, rentalId: string | null, more: Partial<OrderViewRead["lines"][number]> = {}) =>
    line(id, chargeId, rentalId, { ...more, void: true });
  const helmet = rental("h1", { parent_rental_id: "r1", product_name: "Helmet", product_type: "gear", units: [] });
  const gone = { status: "canceled", stage: "canceled" as const };
  const canceled = { ...read().order, status: "canceled", state: "canceled" };
  const view = (more: Partial<OrderViewRead>) => orderViewFrom(read({ money: { ...read().money, charges: [] }, ...more }), NOW);
  const listed = (v: ReturnType<typeof view>) => Object.fromEntries(v.rentals.map((r) => [r.id, r.lines.map((l) => l.id)]));
  /** c0 was priced again as c1, at the same price or another. */
  const charges = [charge("c0", 195000, { status: "void" }), charge("c1", 100000)];
  const states = (v: ReturnType<typeof view>) => v.charges.map((c) => [c.id, c.status.kind === "void"]);

  it("after the X the bike that stays has one line; Charges keeps the old charge", () => {
    const v = view({
      charges,
      rentals: [rental("r1", gone), rental("r2")],
      lines: [old("a1", "c0", "r1"), old("a2", "c0", "r2", { amount: 100000 }), line("b2", "c1", "r2", { amount: 100000 })],
    });
    expect(listed(v)).toEqual({ r2: ["b2"] });
    expect(states(v)).toEqual([["c0", true], ["c1", false]]);
    expect(v.rentals[0].total).toBe(100000);
    expect(v.totals.total).toBe(100000);
  });

  it("other dates at another price: the bike's old line and its helmet's are gone; the sums and the days are the lines' in force", () => {
    const now = [line("b1", "c1", "r1", { amount: 80000 }), line("b2", "c1", "h1", { kind: "extra", amount: 20000 })];
    const before = [old("a1", "c0", "r1", { amount: 180000 }), old("a2", "c0", "h1", { kind: "extra", amount: 15000 })];
    const all = { charges, rentals: [rental("r1"), helmet] };
    const v = view({ ...all, lines: [...before, ...now] });
    const without = view({ ...all, lines: now });
    expect(listed(v)).toEqual({ r1: ["b1", "b2"] });
    expect(states(v)).toEqual([["c0", true], ["c1", false]]);
    expect(v.rentals[0].total).toBe(100000);
    expect(v.totals).toEqual(without.totals);
    expect(v.rentals[0].days).toBe(without.rentals[0].days);
  });

  it("every status of an order that goes on: held, draft, reserved, out, back and archived", () => {
    const lines = [old("a1", "c0", "r1"), line("b1", "c1", "r1")];
    for (const [status, stage] of [
      ["new", "held"],
      ["draft", "draft"],
      ["booked", "reserved"],
      ["booked", "out"],
      ["booked", "returned"],
      ["archived", "returned"],
    ] as const)
      expect(
        listed(view({ charges, order: { ...read().order, status, state: status }, rentals: [rental("r1", { stage })], lines })),
        `${status} ${stage}`,
      ).toEqual({ r1: ["b1"] });
  });

  it("a canceled order lists them all, and so does one archived after its cancel", () => {
    const lines = [old("a1", "c0", "r1"), line("b1", "c1", "r1"), old("a2", "c0", "h1", { kind: "extra" })];
    for (const order of [canceled, { ...canceled, status: "archived" }])
      expect(
        listed(view({ charges, order, rentals: [rental("r1", gone), { ...helmet, ...gone }], lines })),
        order.status,
      ).toEqual({ r1: ["a1", "b1", "a2"] });
  });

  it("judged bike by bike: one whose lines are all void keeps them; what a removed helmet still has is no line of the bike", () => {
    const v = view({
      charges,
      rentals: [rental("r1"), { ...helmet, ...gone }, rental("r2")],
      lines: [
        old("a1", "c0", "r1"),
        line("h", "c1", "h1", { kind: "extra" }),
        old("a2", "c0", "r2"),
        line("b2", "c1", "r2"),
      ],
    });
    expect(listed(v)).toEqual({ r1: ["a1"], r2: ["b2"] });
  });

  it("a bike removed with an extra charge typed for it: the charge stands under Other lines, so lines and total fit", () => {
    const all = [...charges, charge("s0", 200, { kind: "staff_charge", status: "void" }), charge("s1", 50000, { kind: "staff_charge" })];
    const typed = (id: string, chargeId: string, on: string, more = {}) =>
      line(id, chargeId, on, { kind: "manual", product_id: null, product_name: null, amount: 50000, ...more });
    const v = view({
      charges: all,
      rentals: [rental("r1", gone), rental("r2")],
      lines: [old("a1", "c0", "r1"), typed("t0", "s0", "r1", { void: true }), typed("t1", "s1", "r1"), line("b2", "c1", "r2", { amount: 100000 })],
    });
    expect(listed(v)).toEqual({ r2: ["b2"] });
    expect(v.looseLines.map((l) => l.id)).toEqual(["t1"]);
    const sum = (of: { amount: number }[]) => of.reduce((s, l) => s + l.amount, 0);
    expect(sum([...v.rentals.flatMap((r) => r.lines), ...v.looseLines])).toBe(v.totals.total);
    // Typed for the helmet that was removed: with its bike, which counts it.
    const h = view({
      charges: all,
      rentals: [rental("r1"), { ...helmet, ...gone }],
      lines: [line("b1", "c1", "r1", { amount: 100000 }), typed("t1", "s1", "h1")],
    });
    expect(listed(h)).toEqual({ r1: ["b1", "t1"] });
    expect(h.looseLines).toEqual([]);
    expect(h.rentals[0].total).toBe(150000);
    // A canceled order keeps it with its bike.
    const c = view({ charges: all, order: canceled, rentals: [rental("r1", gone)], lines: [typed("t1", "s1", "r1")] });
    expect([listed(c), c.looseLines]).toEqual([{ r1: ["t1"] }, []]);
  });

  it("extra charges typed by staff and lines on no bike stay as they are; a staff charge alone is no line in force", () => {
    const staff = [charge("s0", 500, { kind: "staff_charge", status: "void" }), charge("s1", 700, { kind: "staff_charge" })];
    const typed = [
      old("t0", "s0", "r1", { kind: "manual", amount: 500 }),
      line("t1", "s1", "r1", { kind: "manual", amount: 700 }),
    ];
    const loose = [old("x0", "c0", null, { kind: "fee" }), line("x1", "c1", null, { kind: "fee" })];
    const v = view({
      charges: [...charges, ...staff],
      lines: [old("a1", "c0", "r1"), line("b1", "c1", "r1"), ...typed, ...loose],
    });
    expect(listed(v)).toEqual({ r1: ["b1", "t0", "t1"] });
    expect(v.looseLines.map((l) => l.id)).toEqual(["x0", "x1"]);
    expect(listed(view({ charges: [...charges, ...staff], lines: [old("a1", "c0", "r1"), ...typed] }))).toEqual({
      r1: ["a1", "t0", "t1"],
    });
  });
});
