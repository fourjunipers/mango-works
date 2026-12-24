import { describe, expect, it } from "vitest";
import {
  cancelFigures,
  sameFigures,
  type CancelInput,
  type CancelLine,
  type CancelSentCharge,
} from "./cancel-figures";

/**
 * What the Cancel rental dialog shows before anything is stored: the whole
 * order's total before and after, what stays and costs something else and
 * why, what is owed or left as credit, and the deposit asked. Worked out
 * from the order as the order page reads it and from the very charges the
 * cancel would send. The examples are those of the plan (THB, minor units).
 */
const thb = (baht: number) => baht * 100;

const A = "rental-a";
const B = "rental-b";
const HELMET = "extra-of-b";
const RENTALS: CancelInput["rentals"] = [
  { id: A, parent_rental_id: null, status: "booked" },
  { id: B, parent_rental_id: null, status: "booked" },
];

const line = (rental: string | null, amount: number, more: Partial<CancelLine> = {}): CancelLine => ({
  id: `${rental}-${amount}-${Math.random()}`,
  charge_id: "booking",
  rental_id: rental,
  kind: "period",
  period_start: "2026-12-25T03:00:00+00:00",
  period_end: "2026-12-28T03:00:00+00:00",
  amount,
  discount_total: 0,
  deposit: 0,
  tax_rate_bp: 0,
  void: false,
  ...more,
});
const charge = (id: string, total: number, deposit = 0) => ({ id, status: "open" as const, total, deposit });
const sent = (
  total: number,
  lines: { rental: number; amount: number; discount?: number; kind?: string; deposit?: number; tax?: number }[],
  deposit = 0,
): CancelSentCharge => ({
  total: String(total),
  deposit: String(deposit),
  lines: lines.map((l) => ({
    rental: l.rental,
    kind: l.kind ?? "period",
    period_start: "2026-12-25T03:00:00.000Z",
    period_end: "2026-12-28T03:00:00.000Z",
    amount: String(l.amount),
    ...(l.discount === undefined ? {} : { discount_total: String(l.discount) }),
    deposit: String(l.deposit ?? 0),
    tax_rate_bp: l.tax ?? 0,
  })),
});

const input = (over: Partial<CancelInput>): CancelInput => ({
  rentals: RENTALS,
  lines: [line(A, thb(900)), line(B, thb(900))],
  charges: [charge("booking", thb(1800))],
  batchOf: () => 1,
  owed: thb(1800),
  credit: 0,
  cancel: [B],
  replace: [{ charge_id: "booking", allocated: "0" }],
  sent: [sent(thb(900), [{ rental: 0, amount: thb(900) }])],
  coupon: null,
  ...over,
});

describe("the whole order before and after", () => {
  it("example 1, nothing else changes: ฿1,800, then ฿900, ฿900 owed, no price of what stays is named", () => {
    expect(cancelFigures(input({}))).toEqual({
      before: thb(1800),
      total: thb(900),
      balance: thb(900),
      changed: [],
      couponOff: null,
      taxChanged: false,
      deposit: { before: 0, after: 0 },
    });
  });

  it("trap 1: an extension, a bike added later and an extra charge are in both totals, though the cancel prices none of them again", () => {
    const got = cancelFigures(
      input({
        rentals: [...RENTALS, { id: "added", parent_rental_id: null, status: "booked" }],
        lines: [
          line(A, thb(900)),
          line(B, thb(900)),
          line(A, thb(300), { charge_id: "extension" }),
          line("added", thb(600), { charge_id: "addition" }),
          line(A, 12345, { charge_id: "typed", kind: "manual" }),
        ],
        charges: [
          charge("booking", thb(1800)),
          charge("extension", thb(300)),
          charge("addition", thb(600)),
          charge("typed", 12345),
          { id: "gone", status: "void", total: thb(5000), deposit: 0 },
        ],
        owed: thb(2700) + 12345,
      }),
    );
    expect([got.before, got.total, got.balance]).toEqual([
      thb(2700) + 12345,
      thb(1800) + 12345,
      thb(1800) + 12345,
    ]);
    expect(got.changed).toEqual([]);
  });
});

describe("what stays and costs something else, with the reason", () => {
  it("example 2a, the coupon comes off: ฿800 becomes ฿900", () => {
    const got = cancelFigures(
      input({
        lines: [line(A, thb(800), { discount_total: thb(100) }), line(B, thb(800), { discount_total: thb(100) })],
        charges: [charge("booking", thb(1600))],
        owed: thb(1600),
        sent: [sent(thb(900), [{ rental: 0, amount: thb(900), discount: 0 }])],
        coupon: "off",
      }),
    );
    expect([got.before, got.total, got.couponOff]).toEqual([thb(1600), thb(900), "off"]);
    expect(got.changed).toEqual([{ rentalId: A, before: thb(800), after: thb(900), why: ["coupon_off"] }]);
  });

  it("example 2b, the shop's price went up: ฿3,000 becomes ฿3,500, and the order ฿3,300 becomes ฿3,500", () => {
    const got = cancelFigures(
      input({
        lines: [line(A, thb(3000)), line(B, thb(300))],
        charges: [charge("booking", thb(3300))],
        owed: thb(3300),
        sent: [sent(thb(3500), [{ rental: 0, amount: thb(3500), discount: 0 }])],
      }),
    );
    expect([got.before, got.total]).toEqual([thb(3300), thb(3500)]);
    expect(got.changed).toEqual([{ rentalId: A, before: thb(3000), after: thb(3500), why: ["price"] }]);
  });

  it("the coupon comes off on top of a changed price: both reasons", () => {
    const got = cancelFigures(
      input({
        lines: [line(A, thb(800), { discount_total: thb(100) }), line(B, thb(800), { discount_total: thb(100) })],
        charges: [charge("booking", thb(1600))],
        sent: [sent(thb(1050), [{ rental: 0, amount: thb(1050), discount: 0 }])],
        coupon: "off",
      }),
    );
    expect(got.changed[0].why).toEqual(["price", "coupon_off"]);
  });

  it("a coupon that stays and lands on one bike: the discount worked out again, ฿800 becomes ฿700", () => {
    const got = cancelFigures(
      input({
        lines: [line(A, thb(800), { discount_total: thb(100) }), line(B, thb(800), { discount_total: thb(100) })],
        charges: [charge("booking", thb(1600))],
        sent: [sent(thb(700), [{ rental: 0, amount: thb(700), discount: thb(200) }])],
        coupon: "on",
      }),
    );
    expect(got.couponOff).toBeNull();
    expect(got.changed).toEqual([{ rentalId: A, before: thb(800), after: thb(700), why: ["discount"] }]);
  });

  it("an extended bike that stays: its added day counted again beside its extension charge is named, never as the shop's price", () => {
    const got = cancelFigures(
      input({
        lines: [line(A, thb(900)), line(B, thb(900)), line(A, thb(300), { charge_id: "extension", period_start: "2026-12-28T03:00:00+00:00", period_end: "2026-12-29T03:00:00+00:00" })],
        charges: [charge("booking", thb(1800)), charge("extension", thb(300))],
        sent: [{ total: String(thb(1200)), lines: [{ rental: 0, kind: "period", amount: String(thb(1200)), period_start: "2026-12-25T03:00:00.000Z", period_end: "2026-12-29T03:00:00.000Z" }] }],
      }),
    );
    expect([got.before, got.total]).toEqual([thb(2100), thb(1500)]);
    expect(got.changed).toEqual([{ rentalId: A, before: thb(1200), after: thb(1500), why: ["extended"] }]);
  });

  it("a bike swapped or returned early since: no claim that the shop's price changed", () => {
    const got = cancelFigures(
      input({
        lines: [line(A, thb(900)), line(B, thb(900)), line(A, thb(100), { charge_id: "swap" })],
        charges: [charge("booking", thb(1800)), charge("swap", thb(100))],
        sent: [sent(thb(1000), [{ rental: 0, amount: thb(1000) }])],
      }),
    );
    expect(got.changed[0].why).toEqual(["other"]);
  });

  it("an extra of a bike that stays counts with its bike, as its card on the page does", () => {
    const got = cancelFigures(
      input({
        rentals: [...RENTALS, { id: HELMET, parent_rental_id: A, status: "booked" }],
        lines: [line(A, thb(900)), line(B, thb(900)), line(HELMET, thb(90), { kind: "extra" })],
        charges: [charge("booking", thb(1890))],
        sent: [sent(thb(1020), [{ rental: 0, amount: thb(900) }, { rental: 2, amount: thb(120), kind: "extra" }])],
      }),
    );
    expect(got.changed).toEqual([{ rentalId: A, before: thb(990), after: thb(1020), why: ["price"] }]);
  });

  it("an extra of the canceled bike goes with it", () => {
    const got = cancelFigures(
      input({
        rentals: [...RENTALS, { id: HELMET, parent_rental_id: B, status: "booked" }],
        lines: [line(A, thb(900)), line(B, thb(900)), line(HELMET, thb(90), { kind: "extra" })],
        charges: [charge("booking", thb(1890))],
        cancel: [B, HELMET],
      }),
    );
    expect([got.before, got.total, got.changed]).toEqual([thb(1890), thb(900), []]);
  });

  it("the shop's VAT changed: said, though no price of a bike moved", () => {
    const got = cancelFigures(
      input({
        lines: [line(A, thb(900), { tax_rate_bp: 700 }), line(B, thb(900), { tax_rate_bp: 700 })],
        sent: [sent(thb(990), [{ rental: 0, amount: thb(900), tax: 1000 }])],
      }),
    );
    expect([got.taxChanged, got.changed]).toEqual([true, []]);
  });
});

describe("example 3, part of it is paid", () => {
  const paid = (baht: number) =>
    cancelFigures(
      input({
        lines: [line(A, thb(800), { discount_total: thb(100) }), line(B, thb(800), { discount_total: thb(100) })],
        charges: [charge("booking", thb(1600))],
        owed: thb(1600 - baht),
        replace: [{ charge_id: "booking", allocated: String(thb(baht)) }],
        // The paid charge stays; both old prices are taken back, one is charged.
        sent: [
          sent(-thb(700), [
            { rental: 0, amount: -thb(800), kind: "credit" },
            { rental: 1, amount: -thb(800), kind: "credit" },
            { rental: 0, amount: thb(900), discount: 0 },
          ]),
        ],
        coupon: "off",
      }),
    );

  it("฿1,000 of ฿1,600: the new total is ฿900 and ฿100 is credit", () => {
    const got = paid(1000);
    expect([got.before, got.total, got.balance]).toEqual([thb(1600), thb(900), -thb(100)]);
    expect(got.changed).toEqual([{ rentalId: A, before: thb(800), after: thb(900), why: ["coupon_off"] }]);
  });

  it("฿500 of ฿1,600: ฿400 is still owed", () => {
    expect(paid(500).balance).toBe(thb(400));
  });

  it("a second cancel on a paid order: a price taken back earlier is no reason to say the price changed", () => {
    // Three bikes of ฿900 at ฿100 off each; C went first: its coupon came
    // off, so ฿800 was taken back and ฿900 charged on a later call.
    const C = "rental-c";
    const later = { charge_id: "difference" };
    const got = cancelFigures(
      input({
        rentals: [...RENTALS, { id: C, parent_rental_id: null, status: "canceled" }],
        lines: [
          line(A, thb(800), { discount_total: thb(100) }),
          line(B, thb(800), { discount_total: thb(100) }),
          line(C, thb(800), { discount_total: thb(100) }),
          line(A, -thb(800), { ...later, kind: "credit" }),
          line(B, -thb(800), { ...later, kind: "credit" }),
          line(C, -thb(800), { ...later, kind: "credit" }),
          line(A, thb(900), later),
          line(B, thb(900), later),
        ],
        charges: [charge("booking", thb(2400)), charge("difference", -thb(600))],
        batchOf: (id) => (id === "booking" ? 1 : 2),
        owed: 0,
        credit: thb(600),
        replace: [
          { charge_id: "booking", allocated: String(thb(2400)) },
          { charge_id: "difference", allocated: String(-thb(600)) },
        ],
        sent: [
          sent(-thb(900), [{ rental: 1, amount: -thb(900), kind: "credit" }]),
        ],
      }),
    );
    expect([got.before, got.total, got.balance, got.changed]).toEqual([thb(1800), thb(900), -thb(1500), []]);
  });
});

describe("the deposit asked, by the database's own rule (deposits_required())", () => {
  it("฿2,000 for each bike: ฿4,000, then ฿2,000", () => {
    const got = cancelFigures(
      input({
        lines: [line(A, thb(900), { deposit: thb(2000) }), line(B, thb(900), { deposit: thb(2000) })],
        charges: [charge("booking", thb(1800), thb(4000))],
        sent: [sent(thb(900), [{ rental: 0, amount: thb(900), deposit: thb(2000) }], thb(2000))],
      }),
    );
    expect(got.deposit).toEqual({ before: thb(4000), after: thb(2000) });
  });

  it("the same on a paid order, whose charge stays: the canceled bike's ฿2,000 is not asked any more", () => {
    const got = cancelFigures(
      input({
        lines: [line(A, thb(900), { deposit: thb(2000) }), line(B, thb(900), { deposit: thb(2000) })],
        charges: [charge("booking", thb(1800), thb(4000))],
        replace: [{ charge_id: "booking", allocated: String(thb(1800)) }],
        sent: [sent(-thb(900), [{ rental: 1, amount: -thb(900), kind: "credit" }])],
      }),
    );
    expect(got.deposit).toEqual({ before: thb(4000), after: thb(2000) });
  });

  it("one ฿3,000 for the order: it stays ฿3,000", () => {
    const got = cancelFigures(
      input({
        charges: [charge("booking", thb(1800), thb(3000))],
        sent: [sent(thb(900), [{ rental: 0, amount: thb(900) }], thb(3000))],
      }),
    );
    expect(got.deposit).toEqual({ before: thb(3000), after: thb(3000) });
  });
});

describe("sameFigures(): what was shown against what Confirm works out", () => {
  const shown = { pricedAs: "booked" as const, ...cancelFigures(input({})) };

  it("the same figures, whatever the order of the bikes", () => {
    const two = [
      { rentalId: A, before: 1, after: 2, why: ["price" as const] },
      { rentalId: "added", before: 3, after: 4, why: ["price" as const] },
    ];
    expect(sameFigures(shown, { ...shown })).toBe(true);
    expect(sameFigures({ ...shown, changed: two }, { ...shown, changed: [...two].reverse() })).toBe(true);
  });

  it.each([
    ["trap 2: a payment landed, so what is owed moved", { balance: thb(400) }],
    ["the total", { total: thb(901) }],
    ["the total before", { before: thb(1900) }],
    ["the coupon", { couponOff: "off" as const }],
    ["the deposit", { deposit: { before: 0, after: 1 } }],
    ["a bike's price", { changed: [{ rentalId: A, before: 1, after: 2, why: ["price" as const] }] }],
  ])("%s: not the same", (_name, other) => {
    expect(sameFigures(shown, { ...shown, ...other })).toBe(false);
  });
});
