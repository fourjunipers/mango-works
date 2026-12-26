/**
 * One invented order for each state of the new order page (one-order-page.md,
 * section 2), for its tests and its pictures. No real customer, bike or plate.
 * The figures are filled in by hand, as the database would give them.
 */
import { vatOfGross } from "@mango/core/payment-vat";
import { DEFAULT_RULES } from "@mango/core/rental-days";
import { depositToGiveBack, depositWord, type DepositMode } from "@/lib/deposit-rule";
import type { SheetInput, SheetMay } from "@/lib/order-sheet";
import { duesFrom } from "@/lib/order-view-fixtures";
import type {
  ChargeView, DepositSumView, LineView, OrderView, PaymentEntry, RentalAction, RentalView,
} from "@/lib/order-view";

/** 20 Dec 2026, 10:00 in Bangkok. */
export const SAMPLE_NOW = new Date("2026-12-20T03:00:00Z");
const at = (local: string) => new Date(`${local.replace(" ", "T")}:00+07:00`).toISOString();
const baht = (n: number) => n * 100;

const may: SheetMay = { refund: true, revert: true, archive: true, change_price: true, write_off_credit: true, keep_deposit: true };

export function sampleDeposit(
  asked: number, covered: number, inHand: number, due: number,
  over: { mode?: DepositMode; hold?: boolean; kept?: number; refunded?: number; moreFor?: string; at?: string } = {},
): DepositSumView {
  const n = {
    mode: over.mode ?? ("bikes" as const),
    asked: baht(asked), covered: baht(covered), inHand: baht(inHand), due: baht(due),
  };
  return {
    ...n,
    word: depositWord({
      ...n,
      held: over.hold ? 0 : n.inHand,
      holdsOpen: over.hold ? n.inHand : 0,
      taken: covered > 0 || inHand > 0 || Boolean(over.kept || over.refunded),
      kept: baht(over.kept ?? 0),
      refunded: baht(over.refunded ?? 0),
      moreFor: over.moreFor ?? null,
    }),
    toGiveBack: depositToGiveBack(n),
    takenAt: covered > 0 || inHand > 0 ? at(over.at ?? "2026-12-19 10:00") : null,
  };
}

const line = (over: Partial<LineView> & Pick<LineView, "id">): LineView => ({
  chargeId: "c1", kind: "extra", name: null, period: null, otherVehicle: null, quantity: 1, amount: 0,
  listPrice: null, overrideReason: null, void: false, closedAt: null, reversal: false, ...over,
});
const period = (id: string, from: string, to: string, amount: number, over: Partial<LineView> = {}) =>
  line({ id, kind: "period", period: { n: null, startsAt: at(from), endsAt: at(to) }, amount: baht(amount), ...over });
const steps = (...actions: RentalAction["action"][]): RentalAction[] => actions.map((action) => ({ action }));

const FROM = "2026-12-20 10:00";
const TO = "2026-12-23 10:00";
const before = steps("pick_up", "assign_unit", "change_dates");
const isOut = steps("return", "extend", "swap", "return_early");

function rental(over: Partial<RentalView> = {}): RentalView {
  const lines = over.lines ?? [period("l1", FROM, TO, 750)];
  return {
    id: "r1", productId: "p1", productName: "Honda Click 125i", plate: "1กข 4821", stage: "reserved",
    overdue: false, atRisk: false, shortage: false, pickupAt: at(FROM), returnAt: at(TO),
    pickedUpAt: null, returnedAt: null, days: 3, actions: before, ...over,
    lines, total: lines.reduce((sum, l) => sum + (l.void ? 0 : l.amount), 0),
  };
}
const dear = (over: Partial<RentalView> = {}) =>
  rental({
    id: "r2", productId: "p2", productName: "Honda CB500X", plate: "9กก 108",
    lines: [period("l2", FROM, TO, 3300, { chargeId: "c2" })], ...over,
  });

const charge = (over: Partial<ChargeView> = {}): ChargeView => ({
  id: "c1", kind: "booking", name: { kind: "booking" }, dueAt: at("2026-12-19 09:40"), total: baht(750),
  status: { kind: "due", dueAt: at("2026-12-19 09:40"), when: "past", left: null }, ...over,
});
const paid = { kind: "paid", at: null, fromCredit: false } as const;
const entry = (id: string, amount: number, when: string, over: Partial<PaymentEntry> = {}): PaymentEntry => ({
  id, kind: "payment", method: "cash", amount: baht(amount), receivedAt: at(when), recordedBy: "Ploy", vat: null, ...over,
});

function order(over: Partial<Omit<OrderView, "payments">> & { payments?: Partial<OrderView["payments"]> }): OrderView {
  const { payments, ...rest } = over;
  const charges = rest.charges ?? [charge()];
  const total = charges.reduce((sum, c) => sum + (c.status.kind === "void" ? 0 : c.total), 0);
  const rentals = rest.rentals ?? [rental()];
  const dues = duesFrom({ charges, rentals });
  const open = dues.reduce((sum, d) => sum + d.open, 0);
  const vat = Number(vatOfGross(BigInt(total), 700));
  return {
    id: "o1", number: 1042, code: "K7QX4M", status: "reserved", stageCounts: { out: 0, reserved: 1, returned: 0 },
    channel: "walk_in", currency: "THB", timeZone: "Asia/Bangkok", locationName: "Old Town", returnLocationName: null,
    createdAt: at("2026-12-19 09:40"), createdBy: "Ploy", firstPickupAt: at(FROM), lastReturnAt: at(TO),
    holdExpiresAt: null, moneyAfterHoldAt: null, looseLines: [], deposits: [], cancel: null, chargeRules: DEFAULT_RULES,
    main: null, more: [], notes: null, depositSum: sampleDeposit(2000, 0, 0, 2000),
    customer: {
      id: "k1", name: "Anna Example", phone: "+49 151 0000 0000", email: "anna@example.com", countryCode: "DE",
      earlierOrders: 2, note: null, depositWaived: false,
    },
    totals: {
      listTotal: null, priceChanges: null, coupon: null, credits: null, total, net: total - vat,
      vat: total ? [{ rateBp: 700, amount: vat }] : [], taxInclusive: true, deposit: baht(2000),
    },
    ...rest,
    charges,
    rentals,
    payments: { paid: 0, credit: 0, entries: [], dues, balance: open - (payments?.credit ?? 0), ...payments },
  };
}

const paid750 = { paid: baht(750), entries: [entry("pay1", 750, "2026-12-20 10:05")] };
const paidCharge = charge({ status: paid });
const out = (over: Partial<RentalView> = {}) =>
  rental({ stage: "out", actions: isOut, pickedUpAt: at("2026-12-20 09:55"), ...over });
const back = (over: Partial<RentalView> = {}) =>
  rental({ stage: "returned", actions: steps("edit_return_time"), pickedUpAt: at(FROM), returnedAt: at("2026-12-23 09:40"), ...over });

const canceled = order({
  status: "canceled",
  charges: [charge({ status: { kind: "void" } })],
  rentals: [rental({ stage: "canceled", actions: [], lines: [period("l1", FROM, TO, 750, { void: true })] })],
  depositSum: sampleDeposit(0, 0, 0, 0),
  payments: { ...paid750, credit: baht(750) },
  cancel: {
    at: at("2026-12-20 11:00"), by: "customer", reason: "customer_request", note: "Flight moved", recordedBy: "Ploy", credit: baht(750),
  },
});

const month = (n: number, from: string, to: string) => [
  period(`m${n}`, from, to, 6000, { chargeId: `c${n}`, period: { n, startsAt: at(from), endsAt: at(to) } }),
];
const monthCharge = (n: number, day: string, status: ChargeView["status"]) =>
  charge({ id: `c${n}`, kind: n === 1 ? "booking" : "period", name: { kind: "month", n }, dueAt: at(day), total: baht(6000), status });

/** Three months in, the third one's day past; the card hold let go long ago. */
const monthly = order({
  number: 987, status: "picked_up", stageCounts: { out: 1, reserved: 0, returned: 0 },
  createdAt: at("2026-10-12 09:40"), firstPickupAt: at("2026-10-12 10:00"), lastReturnAt: at("2027-02-12 10:00"),
  rentals: [
    out({
      days: 123, pickupAt: at("2026-10-12 10:00"), returnAt: at("2027-02-12 10:00"),
      lines: [
        ...month(1, "2026-10-12 10:00", "2026-11-12 10:00"), ...month(2, "2026-11-12 10:00", "2026-12-12 10:00"),
        ...month(3, "2026-12-12 10:00", "2027-01-12 10:00"), ...month(4, "2027-01-12 10:00", "2027-02-12 10:00"),
      ],
    }),
  ],
  charges: [
    monthCharge(1, "2026-10-12 10:00", paid), monthCharge(2, "2026-11-12 10:00", paid),
    monthCharge(3, "2026-12-12 10:00", { kind: "due", dueAt: at("2026-12-12 10:00"), when: "past", left: null }),
    monthCharge(4, "2027-01-12 10:00", { kind: "due", dueAt: at("2027-01-12 10:00"), when: "future", left: null }),
  ],
  depositSum: sampleDeposit(5000, 5000, 0, 0, { hold: true, at: "2026-10-12 10:05" }),
  payments: {
    paid: baht(12000),
    entries: [entry("pay1", 6000, "2026-10-12 10:05"), entry("pay2", 6000, "2026-11-12 11:20", { method: "transfer" })],
  },
});

const helmet = line({
  id: "l1b", name: "Second helmet", quantity: 2, amount: baht(100),
  remove: { rentalId: "x1", name: "Second helmet", plate: null },
});
const remove = (r: RentalView) => ({ ...r, remove: { rentalId: r.id, name: r.productName, plate: r.plate } });

const sample = (o: OrderView, depositHeld = 0, now = SAMPLE_NOW): SheetInput => ({ order: o, may, depositHeld: baht(depositHeld), now });
/** 2,750 of rental ordered on the 24th for the 27th at 10:00; nothing is paid. */
const ahead = order({
  createdAt: at("2026-12-24 10:00"), firstPickupAt: at("2026-12-27 10:00"), lastReturnAt: at("2026-12-30 10:00"),
  charges: [charge({ total: baht(2750), dueAt: at("2026-12-24 10:00") })],
  rentals: [
    rental({
      pickupAt: at("2026-12-27 10:00"), returnAt: at("2026-12-30 10:00"),
      lines: [period("l1", "2026-12-27 10:00", "2026-12-30 10:00", 2750)],
    }),
  ],
});
const monthDays = ["2026-09-15", "2026-10-15", "2026-11-15", "2026-12-15", "2027-01-15", "2027-02-15"].map((d) => `${d} 10:00`);
/** Four months paid, the fifth starts on 15 January. */
const monthsPaid = order({
  number: 986, status: "picked_up", stageCounts: { out: 1, reserved: 0, returned: 0 },
  createdAt: at("2026-09-14 09:40"), firstPickupAt: at(monthDays[0]), lastReturnAt: at(monthDays[5]),
  rentals: [
    out({
      days: 153, pickupAt: at(monthDays[0]), returnAt: at(monthDays[5]), pickedUpAt: at(monthDays[0]),
      lines: [1, 2, 3, 4, 5].flatMap((n) => month(n, monthDays[n - 1], monthDays[n])),
    }),
  ],
  charges: [1, 2, 3, 4, 5].map((n) =>
    monthCharge(n, monthDays[n - 1], n < 5 ? paid : { kind: "due", dueAt: at(monthDays[4]), when: "future", left: null }),
  ),
  depositSum: sampleDeposit(5000, 5000, 5000, 0, { at: monthDays[0] }),
  payments: { paid: baht(24000), entries: [1, 2, 3, 4].map((n) => entry(`pay${n}`, 6000, monthDays[n - 1])) },
});
const later = new Date("2026-12-23T03:00:00Z");

/** Each state by a short name: the pictures' file names too. */
export const sheetSamples = {
  draft: sample(order({
    number: null, status: "draft", stageCounts: { out: 0, reserved: 0, returned: 0 },
    rentals: [rental({ stage: "draft", plate: null, actions: steps("change_dates") })],
  })),
  held: sample(order({
    status: "held", holdExpiresAt: at("2026-12-20 10:40"),
    rentals: [rental({ stage: "held", actions: steps("assign_unit", "change_dates") })],
  })),
  reserved: sample(order({})),
  reserved_later: sample(ahead, 0, new Date(at("2026-12-24 10:20"))),
  /** An hour before the pickup: the rental counts as now. */
  reserved_soon: sample(ahead, 0, new Date(at("2026-12-27 09:00"))),
  reserved_several: sample(order({
    charges: [charge({ total: baht(850) }), charge({ id: "c2", kind: "addition", name: { kind: "addition" }, total: baht(3300) })],
    rentals: [remove(rental({ lines: [period("l1", FROM, TO, 750), helmet] })), remove(dear({ plate: null, shortage: true }))],
    stageCounts: { out: 0, reserved: 2, returned: 0 },
    depositSum: sampleDeposit(7000, 0, 0, 7000), notes: "Wants the blue one if it is there.",
  })),
  reserved_paid: sample(order({
    charges: [paidCharge], depositSum: sampleDeposit(2000, 2000, 2000, 0), payments: paid750,
  }), 2000),
  out: sample(order({
    status: "picked_up", stageCounts: { out: 1, reserved: 0, returned: 0 }, rentals: [out()], charges: [paidCharge],
    depositSum: sampleDeposit(2000, 2000, 2000, 0), payments: paid750,
  }), 2000),
  out_due_back: sample(order({
    status: "picked_up", stageCounts: { out: 1, reserved: 0, returned: 0 },
    rentals: [out({ overdue: true, actions: steps("return", "extend") })], charges: [paidCharge],
    depositSum: sampleDeposit(2000, 2000, 2000, 0), payments: paid750,
  }), 2000, new Date("2026-12-23T05:00:00Z")),
  out_monthly: sample(monthly),
  out_months_paid: sample(monthsPaid, 5000),
  /** The Click changed for the CB500X (picture 14). */
  out_dearer_bike: sample(order({
    status: "picked_up", stageCounts: { out: 1, reserved: 0, returned: 0 },
    rentals: [{ ...dear({ id: "r1", stage: "out", actions: isOut }) }],
    charges: [
      charge({ id: "c2", total: baht(3300), status: { kind: "due", dueAt: at("2026-12-20 12:00"), when: "past", left: baht(2550) } }),
    ],
    depositSum: sampleDeposit(5000, 2000, 2000, 3000, { moreFor: "Honda CB500X", at: "2026-12-20 10:05" }),
    payments: { ...paid750 },
  }), 2000),
  /** One out, one more added (picture 15). */
  mixed: sample(order({
    status: "mixed", stageCounts: { out: 1, reserved: 1, returned: 0 },
    rentals: [out(), remove(dear({ pickupAt: at("2026-12-21 10:00"), days: 2 }))],
    charges: [paidCharge, charge({ id: "c2", kind: "addition", name: { kind: "addition" }, total: baht(3300) })],
    depositSum: sampleDeposit(7000, 2000, 2000, 5000, { moreFor: "Honda CB500X", at: "2026-12-20 10:05" }),
    payments: { ...paid750 },
  }), 2000),
  returned_deposit: sample(order({
    status: "returned", stageCounts: { out: 0, reserved: 0, returned: 1 }, rentals: [back()],
    charges: [
      paidCharge,
      charge({
        id: "s1", kind: "staff_charge", name: { kind: "staff_charge" }, total: baht(500), dueAt: at("2026-12-23 09:50"),
        status: { kind: "due", dueAt: at("2026-12-23 09:50"), when: "today", left: null },
        staff: { reason: "damage", note: "Left mirror", plate: null, by: "Ploy", at: at("2026-12-23 09:50"), hasMoney: false, removed: null },
      }),
    ],
    depositSum: sampleDeposit(0, 0, 2000, 0), payments: { ...paid750 },
  }), 2000, later),
  returned_done: sample(order({
    status: "returned", stageCounts: { out: 0, reserved: 0, returned: 1 }, rentals: [back()], charges: [paidCharge],
    depositSum: sampleDeposit(0, 0, 0, 0, { refunded: 2000 }), payments: paid750,
  }), 0, later),
  returned_paid_too_much: sample(order({
    status: "returned", stageCounts: { out: 0, reserved: 0, returned: 1 }, rentals: [back()], charges: [paidCharge],
    depositSum: sampleDeposit(0, 0, 0, 0, { refunded: 2000 }),
    payments: { paid: baht(1000), credit: baht(250), entries: [entry("pay1", 1000, "2026-12-20 10:05")] },
  }), 0, later),
  canceled_paid: sample(canceled),
  canceled_done: sample({
    ...canceled, cancel: { ...canceled.cancel!, credit: 0 },
    payments: { ...canceled.payments, balance: 0, paid: 0, credit: 0, entries: [...canceled.payments.entries, entry("ref1", 750, "2026-12-20 11:05", { kind: "refund" })] },
  }),
  archived: sample(order({
    status: "archived", stageCounts: { out: 0, reserved: 0, returned: 1 }, rentals: [back({ actions: [] })], charges: [paidCharge],
    depositSum: sampleDeposit(0, 0, 0, 0, { refunded: 2000 }), payments: paid750,
  }), 0, later),
} satisfies Record<string, SheetInput>;
export type SampleName = keyof typeof sheetSamples;
