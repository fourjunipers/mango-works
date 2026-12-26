/**
 * Phase 3 stage 9's pure rules: a refusal in words (lib/order-refusals.ts),
 * the booking in the way of an overlap, New order's draft
 * (lib/new-order-draft.ts) and the order page's dialogs (lib/order-page.ts).
 */
import { describe, expect, it } from "vitest";
import {
  applyToAll,
  defaultDates,
  draftProblem,
  newLineDates,
  pricedDraftOf,
  stepOf,
  type DraftLine,
  type NewOrderDraft,
} from "./new-order-draft";
import {
  depositSourcesOf,
  holdRanOut,
  moneyAfterHold,
  revertChoices,
} from "./order-page";
import {
  isKnownRefusal,
  overlapOf,
  refusalReasons,
  isOnlineChannel,
  refusalMessageKey,
  refusalWords,
} from "./order-refusals";
import * as refusals from "./order-refusals";
import { refusalOfError } from "./order-calls";
import type { RentalView } from "./order-view";
import en from "../messages/en.json";
import th from "../messages/th.json";

const fmt = { time: (iso: string) => `T(${iso})`, money: (m: number) => `M(${m})` };
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("restore of an online booking (20270101004030)", () => {
  const f = { time: (s: string) => s, money: (n: number) => String(n) };
  it("names the bike that is missing", () => {
    const words = refusalWords(
      { ok: false, reason: "unavailable", rental_id: "r1", product_name: "Honda Click" },
      f,
    );
    expect(words).toEqual({ key: "unavailable", values: { name: "Honda Click" } });
    expect(refusalMessageKey("unavailable", { action: "restore" })).toBe("unavailable_restore");
    expect(refusalMessageKey("unavailable")).toBe("unavailable");
  });
  it("its other refusals are known by name", () => {
    for (const reason of ["not_restorable", "never_confirmed", "not_canceled", "busy_before_start"])
      expect(isKnownRefusal(reason), reason).toBe(true);
  });
});

describe("refusals in words", () => {
  it("has English and Thai words for every reason the functions answer", () => {
    for (const reason of refusalReasons) {
      expect(en.OrderActions.refusal, reason).toHaveProperty(reason);
      expect(th.OrderActions.refusal, reason).toHaveProperty(reason);
    }
    for (const key of ["overlap", "overlapHeld", "unknown"])
      expect(th.OrderActions.refusal).toHaveProperty(key);
  });

  it("customer profiles: customer_merged and customer_anonymised, raised when an order or a save names a customer who was merged away or deleted, are known and have their English and Thai words", () => {
    for (const reason of ["customer_merged", "customer_anonymised"]) {
      expect(isKnownRefusal(reason), reason).toBe(true);
      expect(refusalWords({ ok: false, reason }, fmt)).toEqual({ key: reason, values: {} });
      // A raised P0001 passes to the screen only when its message is a known refusal.
      expect(refusalOfError({ code: "P0001", message: reason })).toEqual({ ok: false, reason });
    }
    const words = (messages: typeof en) => messages.OrderActions.refusal as Record<string, string>;
    expect(words(en).customer_merged).toBe(
      "This customer was merged into another customer. Reload and pick the customer again.",
    );
    expect(words(en).customer_anonymised).toBe(
      "This customer was deleted and can't be used on an order.",
    );
    expect(words(th).customer_merged).toBe(
      "ลูกค้ารายนี้ถูกรวมเข้ากับลูกค้ารายอื่นแล้ว โปรดโหลดหน้าใหม่แล้วเลือกลูกค้าอีกครั้ง",
    );
    expect(words(th).customer_anonymised).toBe(
      "ลูกค้ารายนี้ถูกลบแล้ว จึงใช้กับคำสั่งซื้อไม่ได้",
    );
  });

  it("issue 133: status_changed, the order priced under another status, is known and has its English and Thai words", () => {
    expect(isKnownRefusal("status_changed")).toBe(true);
    expect(refusalWords({ ok: false, reason: "status_changed" }, fmt)).toEqual({
      key: "status_changed",
      values: {},
    });
    expect((en.OrderActions.refusal as Record<string, string>).status_changed).toBe(
      "This order was reserved, held or put back to a draft since it was priced, so its price is worked out differently now. Nothing was saved: check the new price and confirm again.",
    );
    expect((th.OrderActions.refusal as Record<string, string>).status_changed).toBe(
      "คำสั่งซื้อนี้ถูกจอง กันรถ หรือกลับเป็นแบบร่างหลังจากคำนวณราคา จึงคิดราคาต่างไปจากเดิม ยังไม่มีการบันทึก โปรดตรวจสอบราคาใหม่แล้วยืนยันอีกครั้ง",
    );
  });

  it("issue 130: credit_changed, a refund that would make more owed again than the dialog said, is known and says the figure in English and Thai", () => {
    expect(isKnownRefusal("credit_changed")).toBe(true);
    expect(
      refusalWords({ ok: false, reason: "credit_changed", owed: 10000 }, fmt),
    ).toEqual({ key: "credit_changed", values: { owed: "M(10000)" } });
    expect((en.OrderActions.refusal as Record<string, string>).credit_changed).toBe(
      "What is paid too much changed after the refund window was opened: this refund would now make {owed} owed again. Nothing was refunded: open Refund again and check the amount.",
    );
    expect((th.OrderActions.refusal as Record<string, string>).credit_changed).toBe(
      "ยอดชำระเกินเปลี่ยนไปหลังจากเปิดหน้าต่างคืนเงิน การคืนเงินนี้จะทำให้มียอดค้างชำระอีก {owed} ยังไม่มีการคืนเงิน โปรดเปิดการคืนเงินอีกครั้งและตรวจสอบจำนวนเงิน",
    );
  });

  it("issue 230: total_changed, the figures shown no longer what Confirm prices, is known and has its English and Thai words", () => {
    expect(isKnownRefusal("total_changed")).toBe(true);
    expect(refusalWords({ ok: false, reason: "total_changed" }, fmt)).toEqual({
      key: "total_changed",
      values: {},
    });
    expect((en.OrderActions.refusal as Record<string, string>).total_changed).toBe(
      "The price changed after it was shown: a price, season, coupon or setting changed meanwhile. Nothing was saved: check the new price and confirm again.",
    );
    expect((th.OrderActions.refusal as Record<string, string>).total_changed).toBe(
      "ราคาเปลี่ยนไปหลังจากที่แสดง เนื่องจากมีการเปลี่ยนราคา ฤดูกาล คูปอง หรือการตั้งค่าในระหว่างนั้น ยังไม่มีการบันทึก โปรดตรวจสอบราคาใหม่แล้วยืนยันอีกครั้ง",
    );
  });

  it("issue 234, R-B: stale_price is known, has its English and Thai words (the button named as it is), and offers Price again rather than previewing by itself", () => {
    expect(isKnownRefusal("stale_price")).toBe(true);
    expect(refusalWords({ ok: false, reason: "stale_price" }, fmt)).toEqual({ key: "stale_price", values: {} });
    expect((en.OrderActions.refusal as Record<string, string>).stale_price).toBe(
      "This price was worked out more than 30 minutes ago, so it may be out of date. Nothing was saved: press Price again to work it out for now, then confirm.",
    );
    expect((th.OrderActions.refusal as Record<string, string>).stale_price).toBe(
      'ราคานี้คำนวณไว้นานกว่า 30 นาทีแล้ว จึงอาจไม่เป็นปัจจุบัน ยังไม่มีการบันทึก โปรดกด "คำนวณราคาอีกครั้ง" เพื่อคำนวณราคา ณ เวลานี้ แล้วยืนยันอีกครั้ง',
    );
    // The button is named with the words it has (NewOrderForm.priceAgain).
    expect(en.NewOrderForm.priceAgain).toBe("Price again");
    expect(th.NewOrderForm.priceAgain).toBe("คำนวณราคาอีกครั้ง");
    expect((th.OrderActions.refusal as Record<string, string>).stale_price).toContain(`"${th.NewOrderForm.priceAgain}"`);
    expect((en.OrderActions.refusal as Record<string, string>).stale_price).toContain(en.NewOrderForm.priceAgain);
    expect(refusals.previewsAgain("stale_price")).toBe(false);
    expect(refusals.offersPriceAgain("stale_price")).toBe(true);
    for (const reason of ["total_changed", "status_changed", "invalid_request"])
      expect(refusals.offersPriceAgain(reason), reason).toBe(false);
  });

  it("Cancel rental: what changed is not only a price, a second press is safe, and canceled already is said", () => {
    const cancel = { action: "cancel_rental" as const };
    expect(refusalMessageKey("total_changed", cancel)).toBe("total_changed_cancel");
    expect(refusalMessageKey("total_changed")).toBe("total_changed");
    // The words of money sent again fit: canceled already stores nothing.
    expect(refusalMessageKey("no_answer", cancel)).toBe("no_answer_money");
    // On the page, its dialog closed: look first, there is nothing to press.
    expect(refusalMessageKey("no_answer", { ...cancel, closed: true })).toBe("no_answer_cancel_closed");
    for (const m of [en, th])
      for (const key of ["total_changed_cancel", "rental_canceled", "no_answer_cancel_closed"])
        expect(m.OrderActions.refusal, key).toHaveProperty(key);
    expect(refusals.isKnownRefusal("rental_canceled")).toBe(true);
  });

  it("a refund or a deposit whose key was saved with another amount: said so, in its own words", () => {
    expect(refusalMessageKey("key_reused", { action: "money" })).toBe("key_reused_money");
    // The payment window has read the order again: look at the new numbers.
    expect(refusalMessageKey("key_reused", { action: "take_money" })).toBe("figures_changed");
    expect(refusalMessageKey("figures_changed", { action: "take_money" })).toBe("figures_changed");
    // An extra charge keeps its own.
    expect(refusalMessageKey("key_reused", { action: "add_charge" })).toBe("key_reused");
    expect((en.OrderActions.refusal as Record<string, string>).key_reused_money).toBe(
      "This was saved already with another amount. Look at the list below.",
    );
    expect(th.OrderActions.refusal).toHaveProperty("key_reused_money");
  });

  it("money for a run-out hold: not recorded, and what to do first, for an order of the counter and one made online", () => {
    expect(refusalMessageKey("hold_expired", { action: "take_money" })).toBe("hold_expired_money");
    expect(refusalMessageKey("hold_expired", { action: "take_money", online: true })).toBe(
      "hold_expired_money_online",
    );
    expect(refusalMessageKey("order_archived", { action: "take_money" })).toBe("order_archived");
    for (const messages of [en, th]) {
      const words = messages.OrderActions.refusal as Record<string, string>;
      expect(words.hold_expired_money).toBeTruthy();
      expect(words.hold_expired_money_online).toBeTruthy();
    }
  });

  it("after the X the words say removed, not canceled; Cancel order keeps its own", () => {
    const x = { action: "cancel_rental" as const };
    const reasons = ["not_cancellable", "rental_canceled", "total_changed", "status_changed", "hold_expired"] as const;
    for (const reason of reasons) {
      const key = refusalMessageKey(reason, x);
      const words = (m: typeof en) => (m.OrderActions.refusal as Record<string, string>)[key];
      expect(words(en), reason).toContain("remove");
      expect(words(en), reason).not.toMatch(/cancel/i);
      expect(words(th as unknown as typeof en), reason).toContain("ลบ");
      expect(words(th as unknown as typeof en), reason).not.toContain("ยกเลิก");
    }
    // Cancel order answers it too.
    expect(refusalMessageKey("not_cancellable")).toBe("not_cancellable");
    expect(en.OrderActions.refusal.not_cancellable).toBe(
      "This rental can't be canceled: it is out or returned, or the order is closed.",
    );
    expect(en.OrderActions.history.event).toMatchObject({ cancel_rental: "Removed from the order", cancel: "Order canceled" });
    expect(th.OrderActions.history.event.cancel_rental).toBe("ลบออกจากคำสั่งซื้อ");
  });

  it("issue 233: a run-out hold and a changed status say what happened to this order after this action", () => {
    expect(refusalMessageKey("hold_expired")).toBe("hold_expired");
    expect(refusalMessageKey("hold_expired", { online: true })).toBe("hold_expired_online");
    expect(refusalMessageKey("hold_expired", { action: "cancel_rental" })).toBe("hold_expired_cancel");
    expect(refusalMessageKey("hold_expired", { action: "cancel_rental", online: true })).toBe(
      "hold_expired_cancel_online",
    );
    expect(refusalMessageKey("hold_expired", { action: "swap_coupon" })).toBe("hold_expired_coupon");
    expect(refusalMessageKey("hold_expired", { action: "swap_coupon", online: true })).toBe(
      "hold_expired_online",
    );
    expect(refusalMessageKey("status_changed", { action: "cancel_rental" })).toBe("status_changed_cancel");
    // The dialogs with a preview keep the words that ask for the new price.
    expect(refusalMessageKey("status_changed", { action: "swap_coupon" })).toBe("status_changed");
    expect(refusalMessageKey("status_changed")).toBe("status_changed");
    expect(refusalMessageKey("not_booked", { action: "cancel_rental" })).toBe("not_booked");
    for (const key of [
      "hold_expired_online",
      "hold_expired_cancel",
      "hold_expired_cancel_online",
      "hold_expired_coupon",
      "status_changed_cancel",
    ]) {
      expect(en.OrderActions.refusal, key).toHaveProperty(key);
      expect(th.OrderActions.refusal, key).toHaveProperty(key);
    }
    expect(["booking_page", "marketplace", "api"].every(isOnlineChannel)).toBe(true);
    expect(["walk_in", "phone"].some(isOnlineChannel)).toBe(false);
  });

  it("shows an unknown reason by its code, never silently", () => {
    expect(isKnownRefusal("something_new")).toBe(false);
    expect(refusalWords({ ok: false, reason: "something_new" }, fmt)).toEqual({
      key: "unknown",
      values: { reason: "something_new" },
    });
  });

  it("carries the details a message uses, formatted", () => {
    expect(
      refusalWords(
        { ok: false, reason: "late_charge_needed", late_from: "2026-12-02T05:00:00Z" },
        fmt,
      ),
    ).toEqual({ key: "late_charge_needed", values: { time: "T(2026-12-02T05:00:00Z)" } });
    expect(refusalWords({ ok: false, reason: "overpayment", open: 50000 }, fmt).values).toEqual({
      open: "M(50000)",
    });
    expect(refusalWords({ ok: false, reason: "deposit_exceeded", left: "2000" }, fmt).values).toEqual({
      left: "M(2000)",
    });
  });
});

describe("the booking in the way", () => {
  const rows = [
    {
      order_id: "b",
      number: 12,
      pickup_at: "2026-12-05T03:00:00Z",
      return_at: "2026-12-07T03:00:00Z",
      units: [{ unit_id: "u2", plate: "2กข" }],
    },
    {
      order_id: "a",
      number: 11,
      pickup_at: "2026-12-04T03:00:00Z",
      return_at: "2026-12-06T03:00:00Z",
      units: [{ unit_id: "u1", plate: "1กข" }],
    },
  ];

  it("is the order holding the named unit", () => {
    expect(overlapOf(rows, "u2")).toEqual({
      orderId: "b",
      number: 12,
      startsAt: "2026-12-05T03:00:00Z",
      endsAt: "2026-12-07T03:00:00Z",
    });
  });

  it("is the first by pickup when no unit was named, and none when the read has none", () => {
    expect(overlapOf(rows)?.number).toBe(11);
    expect(overlapOf(rows, "u9")).toBeNull();
    expect(overlapOf([])).toBeNull();
  });
});

const line = (more: Partial<DraftLine> = {}): DraftLine => ({
  productId: ID(1),
  pickupAt: "2026-12-05T03:00:00.000Z",
  returnAt: "2026-12-06T03:00:00.000Z",
  quantity: 1,
  unitId: null,
  parent: null,
  ...more,
});

const draft = (more: Partial<NewOrderDraft> = {}): NewOrderDraft => ({
  channel: "walk_in",
  locationId: ID(9),
  customerId: null,
  notes: null,
  couponCode: null,
  lines: [line()],
  ...more,
});

  /** A priced quote of one line, as the plan holds per charge. */
const priced = (total: number, deposit = 0) => ({
    ok: true as const,
    lines: [
      {
        id: "0",
        productId: ID(1),
        quantity: 1,
        parentLineId: null,
        includedQuantity: 0,
        chargedQuantity: 1,
        unit: { amount: BigInt(total), basis: { kind: "flat" } } as never,
        listPrice: BigInt(total + 100),
        seasons: [],
        seasonPrice: BigInt(total + 100),
        discounts: [] as { discountId: string; amount: bigint }[],
        discount: BigInt(100),
        amount: BigInt(total),
        taxRateBp: 700,
      },
    ],
    taxGroups: [{ rateBp: 700, base: BigInt(total), net: BigInt(total - 70), vat: BigInt(70), gross: BigInt(total) }],
    nonTaxable: BigInt(0),
    totals: {
      listPrice: BigInt(total + 100),
      seasons: BigInt(0),
      discount: BigInt(100),
      credit: BigInt(0),
      net: BigInt(total - 70),
      vat: BigInt(70),
      total: BigInt(total),
    },
    deposit: { amount: BigInt(deposit), setting: { mode: "none" as const }, from: "shop" as const },
  });

describe("New order's draft", () => {
  it("is sendable when every line has a product, a return after its pickup and a quantity", () => {
    expect(draftProblem(draft())).toBeNull();
    expect(draftProblem(draft({ lines: [] }))).toBe("nothing_to_reserve");
    expect(draftProblem(draft({ locationId: "x" }))).toBe("location_needed");
    expect(
      draftProblem(draft({ lines: [line({ returnAt: "2026-12-05T03:00:00.000Z" })] })),
    ).toBe("dates_invalid");
    expect(draftProblem(draft({ lines: [line({ quantity: 0 })] }))).toBe("invalid_request");
    expect(draftProblem(draft({ lines: [line({ quantity: 1001 })] }))).toBe("invalid_request");
    expect(draftProblem(draft({ lines: Array.from({ length: 201 }, () => line()) }))).toBe(
      "too_many_lines",
    );
  });

  it("lets an extra name only an earlier line", () => {
    expect(draftProblem(draft({ lines: [line(), line({ parent: 0 })] }))).toBeNull();
    expect(draftProblem(draft({ lines: [line({ parent: 0 })] }))).toBe("invalid_request");
    expect(draftProblem(draft({ lines: [line(), line({ parent: 1 })] }))).toBe("invalid_request");
  });

  it("copies one line's dates to every line with apply to all, keeping the rest", () => {
    const lines = [
      line({ pickupAt: "2026-12-10T03:00:00.000Z", returnAt: "2026-12-12T03:00:00.000Z" }),
      line({ productId: ID(2), quantity: 3 }),
    ];
    const all = applyToAll(lines, 0);
    expect(all.map((l) => [l.pickupAt, l.returnAt])).toEqual([
      ["2026-12-10T03:00:00.000Z", "2026-12-12T03:00:00.000Z"],
      ["2026-12-10T03:00:00.000Z", "2026-12-12T03:00:00.000Z"],
    ]);
    expect(all[1]).toMatchObject({ productId: ID(2), quantity: 3 });
  });

  it("gives a new line the first line's dates", () => {
    const fallback = { pickupAt: "A", returnAt: "B" };
    expect(newLineDates([], fallback)).toEqual(fallback);
    expect(newLineDates([line()], fallback)).toEqual({
      pickupAt: "2026-12-05T03:00:00.000Z",
      returnAt: "2026-12-06T03:00:00.000Z",
    });
  });

  it("starts the first line on the next step of the shop's clock, in its time zone", () => {
    // 09:07 in Bangkok (02:07 UTC).
    const now = new Date("2026-12-02T02:07:00Z");
    expect(defaultDates(now, "Asia/Bangkok", 15)).toEqual({
      pickupAt: "2026-12-02T02:15:00.000Z",
      returnAt: "2026-12-03T02:15:00.000Z",
    });
    expect(defaultDates(now, "Asia/Bangkok", 60).pickupAt).toBe("2026-12-02T03:00:00.000Z");
    expect(defaultDates(now, "Asia/Bangkok", 1).pickupAt).toBe("2026-12-02T02:08:00.000Z");
    // New York, across the end of daylight saving (1 Nov 2026, 02:00).
    const ny = defaultDates(new Date("2026-10-31T16:00:00Z"), "America/New_York", 30);
    expect(ny.pickupAt).toBe("2026-10-31T16:30:00.000Z");
    expect(ny.returnAt).toBe("2026-11-01T17:30:00.000Z");
  });

  it("uses only the listed time steps", () => {
    expect([1, 5, 10, 15, 30, 60].map(stepOf)).toEqual([1, 5, 10, 15, 30, 60]);
    expect(stepOf(7)).toBe(15);
    expect(stepOf(0)).toBe(15);
  });

  it("shows what will be stored: the planned charges added up, the deposit apart, each long rental's months its own", () => {
    const shown = pricedDraftOf(
      {
        // One quote of the whole booking rounds differently: never shown.
        quote: priced(3001, 500000),
        priced: [
          { kind: "booking", dueAt: new Date("2026-12-05T03:00:00Z"), quote: priced(1000, 500000), rentalLineId: null },
          { kind: "period", dueAt: new Date("2027-01-05T03:00:00Z"), quote: priced(2000), rentalLineId: "0" },
          { kind: "period", dueAt: new Date("2027-01-09T03:00:00Z"), quote: priced(2000), rentalLineId: "1" },
          { kind: "period", dueAt: new Date("2027-02-05T03:00:00Z"), quote: priced(2000), rentalLineId: "0" },
        ],
        coupon: { applied: true },
        couponUse: { amount: BigInt(100) },
        taxInclusive: true,
      },
      { lines: [line()] },
    );
    expect(shown).toEqual({
      lines: [{ amount: 7000, listPrice: 7400, discount: 400 }],
      total: 7000,
      net: 7000 - 4 * 70,
      vat: [{ rateBp: 700, amount: 4 * 70 }],
      taxInclusive: true,
      deposit: 500000,
      charges: [
        { kind: "booking", dueAt: "2026-12-05T03:00:00.000Z", total: 1000, line: null, month: null },
        { kind: "period", dueAt: "2027-01-05T03:00:00.000Z", total: 2000, line: 0, month: 2 },
        { kind: "period", dueAt: "2027-01-09T03:00:00.000Z", total: 2000, line: 1, month: 2 },
        { kind: "period", dueAt: "2027-02-05T03:00:00.000Z", total: 2000, line: 0, month: 3 },
      ],
      coupon: { applied: true, amount: 100 },
      returning: 0,
    });
  });

  it("stage 12: the returning-customer discount the plan took, added up over every charge, so New order can say why the price is lower", () => {
    const withReturning = (total: number, off: number) => {
      const q = priced(total);
      q.lines[0].discounts = [
        { discountId: "returning_customer", amount: BigInt(off) },
        { discountId: "coupon:x", amount: BigInt(7) },
      ];
      return q;
    };
    const shown = pricedDraftOf(
      {
        quote: withReturning(3000, 300),
        priced: [
          { kind: "booking", dueAt: new Date("2026-12-05T03:00:00Z"), quote: withReturning(1000, 100), rentalLineId: null },
          { kind: "period", dueAt: new Date("2027-01-05T03:00:00Z"), quote: withReturning(2000, 200), rentalLineId: "0" },
        ],
        coupon: null,
        couponUse: null,
        taxInclusive: true,
      },
      { lines: [line()] },
    );
    expect(shown.returning).toBe(300);
  });
});

const rentalView = (id: string, stage: RentalView["stage"]): RentalView => ({
  id,
  productId: "p",
  productName: `Bike ${id}`,
  plate: `P-${id}`,
  stage,
  overdue: false,
  atRisk: false,
  shortage: false,
  pickupAt: "2026-12-05T03:00:00Z",
  returnAt: "2026-12-06T03:00:00Z",
  pickedUpAt: null,
  returnedAt: null,
  days: 1,
  lines: [],
  total: 0,
  actions: [],
});

describe("the order page's dialogs", () => {
  it("draws a deposit return or keep on what is left of each deposit taken", () => {
    const rows = [
      { id: "in1", kind: "deposit_in", amount: 5000, method: null, refunds_payment_id: null, deposit_source_id: null, received_at: "2026-12-01T00:00:00Z" },
      { id: "out1", kind: "deposit_out", amount: 2000, method: null, refunds_payment_id: null, deposit_source_id: "in1", received_at: "2026-12-02T00:00:00Z" },
      { id: "cap1", kind: "deposit_capture", amount: 1000, method: null, refunds_payment_id: null, deposit_source_id: "in1", received_at: "2026-12-02T00:00:00Z" },
      { id: "in2", kind: "deposit_in", amount: 3000, method: null, refunds_payment_id: null, deposit_source_id: null, received_at: "2026-12-03T00:00:00Z" },
      { id: "out2", kind: "deposit_out", amount: 3000, method: null, refunds_payment_id: null, deposit_source_id: "in2", received_at: "2026-12-04T00:00:00Z" },
      { id: "pay", kind: "payment", amount: 9999, method: null, refunds_payment_id: null, deposit_source_id: null, received_at: "2026-12-01T00:00:00Z" },
    ];
    expect(depositSourcesOf(rows)).toEqual([
      { id: "in1", amount: 5000, left: 2000, at: "2026-12-01T00:00:00Z" },
    ]);
  });

  it("never offers a deposit held on a card: that ends at the card's provider", () => {
    const hold = { id: "hold1", kind: "deposit_hold", amount: 5000, method: null, refunds_payment_id: null, deposit_source_id: null, received_at: "2026-12-01T00:00:00Z" };
    expect(depositSourcesOf([hold])).toEqual([]);
  });

  it("undoes a pickup on a rental that is out and a return on one returned, nothing else", () => {
    expect(
      revertChoices([
        rentalView("a", "reserved"),
        rentalView("b", "out"),
        rentalView("c", "returned"),
        rentalView("d", "canceled"),
      ]).map((c) => [c.rentalId, c.step]),
    ).toEqual([
      ["b", "pickup"],
      ["c", "return"],
    ]);
  });

  it("says a hold has run out only for a held order past its expiry", () => {
    const now = new Date("2026-12-02T05:00:00Z");
    expect(holdRanOut({ status: "held", holdExpiresAt: "2026-12-02T04:59:00Z" }, now)).toBe(true);
    expect(holdRanOut({ status: "held", holdExpiresAt: "2026-12-02T05:01:00Z" }, now)).toBe(false);
    expect(holdRanOut({ status: "draft", holdExpiresAt: "2026-12-02T04:59:00Z" }, now)).toBe(false);
    expect(holdRanOut({ status: "held", holdExpiresAt: null }, now)).toBe(false);
  });

  it("says money came in after the hold until a vehicle is reserved again", () => {
    const moneyAfterHoldAt = "2026-12-02T05:00:00Z";
    for (const status of ["held", "draft", "canceled"] as const) {
      expect(moneyAfterHold({ status, moneyAfterHoldAt })).toBe(true);
      expect(moneyAfterHold({ status, moneyAfterHoldAt: null })).toBe(false);
    }
    for (const status of ["reserved", "picked_up", "returned", "archived"] as const)
      expect(moneyAfterHold({ status, moneyAfterHoldAt })).toBe(false);
  });

});

// Issue 230 (and 133): a Confirm refused because what it would price is not
// what was shown runs the preview again, so the dialog shows the new
// figures; it never sends again by itself. Each new round needs staff to
// press Confirm (Mark, 14 Dec 2026, addition c).
describe("after a Confirm: preview again, never confirm again", () => {
  const refusal = (reason: string) => ({ ok: false as const, refusal: { reason } });

  for (const reason of ["total_changed", "status_changed"]) {
    it(`${reason}: the preview runs again once, and Confirm is not sent again`, async () => {
      let confirms = 0;
      let previews = 0;
      const answer = await refusals.confirmOnce(
        async () => {
          confirms++;
          return refusal(reason);
        },
        () => {
          previews++;
        },
      );
      expect(answer).toEqual(refusal(reason));
      // Whatever runs after it (the new preview's own answer), nothing confirms again.
      await new Promise((done) => setTimeout(done, 20));
      expect({ confirms, previews }).toEqual({ confirms: 1, previews: 1 });
      expect(refusals.previewsAgain(reason)).toBe(true);
    });
  }

  for (const answer of [{ ok: true as const }, refusal("try_again"), refusal("coupon_not_valid"), refusal("unavailable")]) {
    it(`${answer.ok ? "saved" : answer.refusal.reason}: no new preview, sent once`, async () => {
      let confirms = 0;
      let previews = 0;
      expect(
        await refusals.confirmOnce(
          async () => {
            confirms++;
            return answer;
          },
          () => {
            previews++;
          },
        ),
      ).toEqual(answer);
      await new Promise((done) => setTimeout(done, 20));
      expect({ confirms, previews }).toEqual({ confirms: 1, previews: 0 });
      if (!answer.ok) expect(refusals.previewsAgain(answer.refusal.reason)).toBe(false);
    });
  }
});
