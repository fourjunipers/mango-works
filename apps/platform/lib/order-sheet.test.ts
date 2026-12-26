/** The new order page's logic (one-order-page.md, sections 2 and 13). Invented orders. */
import { describe, expect, it } from "vitest";
import { depositToGiveBack, depositWord, type DepositMode } from "./deposit-rule";
import {
  sheetDates,
  sheetLines,
  sheetMain,
  sheetMenu,
  sheetSum,
  unsavedSheet,
  type SheetInput,
  type SheetMay,
} from "./order-sheet";
import type { ChargeView, DepositSumView, LineView, OrderView, RentalView } from "./order-view";
import {
  canceledOrder,
  duesFrom,
  FIXTURE_NOW,
  longRentalOrder,
  motoMangosOrder,
  reservedOrder,
  returnedOrder,
} from "./order-view-fixtures";

const all: SheetMay = { refund: true, revert: true, archive: true, change_price: true, write_off_credit: true, keep_deposit: true };
const none: SheetMay = { refund: false, revert: false, archive: false, change_price: false, write_off_credit: false, keep_deposit: false };

const input = (order: OrderView, over: Partial<SheetInput> = {}): SheetInput => ({
  order,
  may: all,
  depositHeld: 0,
  now: FIXTURE_NOW,
  ...over,
});
const menu = (i: SheetInput) => sheetMenu(i).map((m) => m.action);

/** The deposit's line as the read makes it from the database's numbers. */
function deposit(
  asked: number,
  covered: number,
  inHand: number,
  due: number,
  over: { mode?: DepositMode; hold?: boolean; kept?: number; refunded?: number; moreFor?: string } = {},
): DepositSumView {
  const numbers = { mode: over.mode ?? ("bikes" as const), asked, covered, inHand, due };
  return {
    ...numbers,
    word: depositWord({
      ...numbers,
      held: over.hold ? 0 : inHand,
      holdsOpen: over.hold ? inHand : 0,
      taken: covered > 0 || inHand > 0 || Boolean(over.kept || over.refunded),
      kept: over.kept ?? 0,
      refunded: over.refunded ?? 0,
      moreFor: over.moreFor ?? null,
    }),
    toGiveBack: depositToGiveBack(numbers),
    takenAt: covered > 0 || inHand > 0 ? "2026-11-24T07:15:00.000Z" : null,
  };
}

const money = (order: OrderView, over: Partial<OrderView["payments"]>): OrderView => ({
  ...order,
  payments: { ...order.payments, ...over },
});
/** With what is open on its charges, as the read gives it. */
const owed = (order: OrderView, over: Partial<OrderView["payments"]> = {}): OrderView => {
  const dues = duesFrom(order);
  return money(order, { dues, balance: dues.reduce((sum, d) => sum + d.open, 0), ...over });
};
/** With this much open that waits for no pickup. */
const debt = (order: OrderView, open: number) =>
  money(order, { balance: open, dues: [{ chargeId: "x", at: "2026-11-20T03:00:00.000Z", open, total: open, pickupAt: null }] });
const openCharge = (c: ChargeView, left: number | null = null): ChargeView => ({
  ...c,
  status: { kind: "due", dueAt: c.dueAt, when: "past", left },
});
/** #1050 with nothing paid: ฿1,300 of rental open, due at the pickup on 28 November at 09:00. */
const unpaid: OrderView = {
  ...owed({ ...reservedOrder, charges: reservedOrder.charges.map((c) => openCharge(c)) }, { paid: 0, entries: [] }),
};
/** The day of that pickup, 20 minutes before it. */
const AT_PICKUP = new Date("2026-11-28T01:40:00.000Z");
const bike = (over: Partial<RentalView>): RentalView => ({ ...reservedOrder.rentals[0], ...over });
const out = (over: Partial<RentalView> = {}): RentalView =>
  bike({
    stage: "out",
    pickedUpAt: "2026-11-25T02:00:00.000Z",
    actions: [{ action: "return" }, { action: "extend" }, { action: "swap" }, { action: "return_early" }],
    ...over,
  });
/** #1050, out until 5 December, all paid. */
const outOrder: OrderView = {
  ...reservedOrder,
  status: "picked_up",
  stageCounts: { out: 1, reserved: 0, returned: 0 },
  rentals: [out()],
  depositSum: deposit(200000, 200000, 200000, 0),
};
const backOrder: OrderView = { ...returnedOrder, depositSum: deposit(0, 0, 0, 0, { refunded: 1, kept: 1 }) };
const draft: OrderView = {
  ...unpaid,
  status: "draft",
  rentals: [bike({ stage: "draft", actions: [{ action: "change_dates" }] })],
};
const held: OrderView = {
  ...unpaid,
  status: "held",
  holdExpiresAt: "2026-11-26T08:40:00.000Z",
  rentals: [bike({ stage: "held", actions: [{ action: "assign_unit" }, { action: "change_dates" }] })],
};

// ------------------------------------------------------------ the button table

describe("the button table (section 2), row by row", () => {
  const form = { customer: true, products: 1, priced: true, can: true, short: 0, couponsHidden: false };

  it("not saved: Reserve, grey until there is a customer and a product", () => {
    expect(unsavedSheet(form)).toEqual({
      main: { action: "reserve", short: 0, waitsFor: null },
      menu: [{ action: "hold" }, { action: "save_draft" }, { action: "coupon" }],
    });
    expect(unsavedSheet({ ...form, customer: false }).main.waitsFor).toBe("customer");
    const empty = unsavedSheet({ ...form, customer: false, products: 0, priced: false });
    expect(empty.main.waitsFor).toBe("product");
    expect(empty.menu).toEqual([]);
  });
  it("not saved, too few free: grey without overbooking, and only a draft can be saved", () => {
    const short = unsavedSheet({ ...form, can: false, short: 1 });
    expect(short.main.waitsFor).toBe("free");
    expect(short.menu.map((m) => m.action)).toEqual(["save_draft", "coupon"]);
    // Where the shop overbooks, the button says how many are short.
    expect(unsavedSheet({ ...form, short: 1 }).main).toEqual({ action: "reserve", short: 1, waitsFor: null });
  });
  it("not saved, the price not back yet: grey", () => {
    expect(unsavedSheet({ ...form, priced: false }).main.waitsFor).toBe("price");
    expect(unsavedSheet({ ...form, priced: false }).menu.map((m) => m.action)).toEqual(["coupon"]);
  });
  it("not saved, coupons hidden for the pilot: no discount", () => {
    expect(unsavedSheet({ ...form, couponsHidden: true }).menu.map((m) => m.action)).toEqual(["hold", "save_draft"]);
  });

  it("draft: Reserve; Hold, Add a discount, Cancel order", () => {
    expect(sheetMain(input(draft))).toEqual({ action: "reserve" });
    expect(menu(input(draft))).toEqual(["hold", "coupon", "cancel_order"]);
  });
  it("held: Reserve; no Back to draft, which the database refuses", () => {
    expect(sheetMain(input(held))).toEqual({ action: "confirm" });
    expect(menu(input(held))).toEqual(["coupon", "cancel_order"]);
  });
  it("held online: the payment confirms it; only Cancel order", () => {
    const online = { ...held, channel: "booking_page" as const };
    expect(sheetMain(input(online))).toBeNull();
    expect(menu(input(online))).toEqual(["cancel_order"]);
  });
  it("reserved, paid: Pick up", () => {
    const order = { ...reservedOrder, depositSum: deposit(200000, 200000, 200000, 0) };
    expect(sheetMain(input(order))).toEqual({ action: "pick_up", rentalId: "ren-1050-1", productName: null, notPaid: 0 });
    expect(menu(input(order))).toEqual(["unreserve", "refund", "cancel_order"]);
  });
  it("reserved, money open: Pick up says how much isn't paid, the deposit in it", () => {
    const order = { ...unpaid, depositSum: deposit(200000, 0, 0, 200000) };
    expect(sheetMain(input(order))).toMatchObject({ action: "pick_up", notPaid: 330000 });
    expect(menu(input(order))).toEqual(["unreserve", "cancel_order"]);
  });
  it.each(["marketplace", "api"] as const)("held by %s: no Reserve and no Add a discount, as on today's page", (channel) => {
    expect(sheetMain(input({ ...held, channel }))).toBeNull();
    expect(menu(input({ ...held, channel }))).toEqual(["cancel_order"]);
  });
  it("reserved from an online channel: never back to draft", () => {
    expect(menu(input(motoMangosOrder))).toEqual(["cancel_order"]);
  });
  it("out, return today: Return; Return early is over", () => {
    const today = { ...outOrder, rentals: [out({ returnAt: "2026-11-26T11:00:00.000Z" })] };
    expect(sheetMain(input(today))).toEqual({ action: "return", rentalId: "ren-1050-1", productName: null });
    expect(menu(input(today))).toEqual(["revert", "take_payment", "refund"]);
  });
  it("out, return past, money open: still Return", () => {
    const late = debt({ ...outOrder, rentals: [out({ returnAt: "2026-11-25T02:00:00.000Z", overdue: true })] }, 50000);
    expect(sheetMain(input(late))).toMatchObject({ action: "return" });
  });
  it("the shop's day decides, not UTC's", () => {
    // 27 Nov 01:00 in Bangkok is still the 26th in UTC.
    const order = { ...outOrder, rentals: [out({ returnAt: "2026-11-26T18:00:00.000Z" })] };
    expect(sheetMain(input(debt(order, 100)))).toMatchObject({ action: "take_payment" });
  });
  it("out, return later, money due: Take payment; Return, Return early, Undo pickup", () => {
    expect(sheetMain(input(owed(longRentalOrder)))).toEqual({ action: "take_payment", amount: 380000 });
    const order = { ...longRentalOrder, rentals: [{ ...longRentalOrder.rentals[0], actions: out().actions }] };
    expect(menu(input(order))).toEqual(["return", "return_early", "revert", "refund"]);
    expect(sheetMenu(input(order)).find((m) => m.action === "revert")).toEqual({ action: "revert", step: "pickup" });
  });
  it("out, return later, nothing due: Return (the table has no row for it; picture 6)", () => {
    expect(sheetMain(input(outOrder))).toMatchObject({ action: "return" });
    expect(menu(input(outOrder))).toEqual(["return_early", "revert", "take_payment", "refund"]);
  });
  it("returned, deposit with the shop: Give back", () => {
    const order = { ...backOrder, depositSum: deposit(0, 0, 200000, 0) };
    expect(sheetMain(input(order, { depositHeld: 200000 }))).toEqual({ action: "give_back", amount: 200000 });
    expect(menu(input(order, { depositHeld: 200000 }))).toEqual(["revert", "refund"]);
  });
  describe("money still open and a deposit in hand", () => {
    const typed = (id: string, total: number, dueAt: string, left: number | null = null): ChargeView =>
      openCharge({ ...reservedOrder.charges[0], id, kind: "staff_charge", name: { kind: "staff_charge" }, total, dueAt }, left);
    const damage = typed("damage", 50000, "2026-11-26T02:00:00.000Z");
    const fuel = typed("fuel", 20000, "2026-11-26T01:00:00.000Z");
    const owing = (order: OrderView, inHand: number, ...charges: ChargeView[]) =>
      owed({ ...order, charges: [...order.charges, ...charges], depositSum: deposit(0, 0, inHand, 0) });
    const noCredit = money(canceledOrder, { paid: 0, credit: 0 });
    const mayNotKeep = { ...all, keep_deposit: false };

    it.each([["returned", backOrder], ["canceled", noCredit]])("%s: Keep; Give back nowhere, in the dots neither", (_, base) => {
      const i = input(owing(base, 200000, damage), { depositHeld: 200000 });
      expect(sheetMain(i)).toEqual({ action: "keep_deposit", amount: 50000, chargeId: "damage" });
      expect(menu(i)).not.toContain("give_back");
      expect(sheetSum(i).deposit?.giveBack).toBe(0);
      expect(sheetSum(i)).toMatchObject({ total: { kind: "to_pay", amount: 50000 }, takePayment: true });
    });
    it("several: the oldest first, and only what is left of it", () => {
      const order = owing(backOrder, 200000, damage, typed("fuel", 20000, fuel.dueAt, 5000));
      expect(sheetMain(input(order, { depositHeld: 200000 }))).toEqual({ action: "keep_deposit", amount: 5000, chargeId: "fuel" });
    });
    it("more open than in hand: what is in hand", () => {
      expect(sheetMain(input(owing(backOrder, 30000, damage), { depositHeld: 30000 }))).toMatchObject({ amount: 30000 });
    });
    it("nothing open any more: Give back the rest, and not in the dots too", () => {
      const i = input({ ...backOrder, depositSum: deposit(0, 0, 150000, 0, { kept: 50000 }) }, { depositHeld: 150000 });
      expect(sheetMain(i)).toEqual({ action: "give_back", amount: 150000 });
      expect(menu(i)).not.toContain("give_back");
    });
    it.each([["returned", backOrder], ["canceled", noCredit]])("%s, who may not keep a deposit: Take payment", (_, base) => {
      const i = input(owing(base, 200000, damage), { depositHeld: 200000, may: mayNotKeep });
      expect(sheetMain(i)).toEqual({ action: "take_payment", amount: 50000 });
      expect(menu(i)).not.toContain("give_back");
      expect(sheetSum(i).deposit?.giveBack).toBe(0);
    });
    it("a charge due on a later day is open too: the deposit isn't given back over it", () => {
      const order = owing(backOrder, 200000, { ...damage, dueAt: "2026-12-20T02:00:00.000Z" });
      expect(menu(input(order, { depositHeld: 200000 }))).not.toContain("give_back");
      expect(sheetMain(input(order, { depositHeld: 200000 }))).toMatchObject({ action: "keep_deposit", amount: 50000 });
      expect(sheetMain(input(order, { depositHeld: 200000, may: mayNotKeep }))).toEqual({ action: "take_payment", amount: 50000 });
      expect(sheetSum(input(order, { depositHeld: 200000 })).total).toEqual({ kind: "to_pay", amount: 0 });
    });
    it("canceled, nothing open, paid too much: Refund first, Give back in the dots", () => {
      const order = { ...canceledOrder, depositSum: deposit(0, 0, 150000, 0) };
      const i = input(order, { depositHeld: 150000 });
      expect(sheetMain(i)).toMatchObject({ action: "refund" });
      expect(sheetMenu(i)).toContainEqual({ action: "give_back", amount: 150000 });
    });
    it("nothing in hand: Take payment, and no Give back", () => {
      const i = input(owing(backOrder, 0, damage));
      expect(sheetMain(i)).toEqual({ action: "take_payment", amount: 50000 });
      expect(menu(i)).not.toContain("give_back");
    });
  });
  it("returned, a card hold open: no money to give back, and it can't be archived", () => {
    const order = { ...backOrder, depositSum: deposit(0, 0, 200000, 0, { hold: true }) };
    expect(sheetMain(input(order))).toBeNull();
    expect(menu(input(order))).not.toContain("archive");
  });
  it("returned, money open: Take payment", () => {
    expect(sheetMain(input(debt(backOrder, 50000)))).toEqual({ action: "take_payment", amount: 50000 });
    expect(menu(input(debt(backOrder, 50000)))).not.toContain("archive");
  });
  it("returned, paid too much: Refund", () => {
    expect(sheetMain(input(money(backOrder, { credit: 75000 })))).toEqual({ action: "refund", amount: 75000 });
    expect(menu(input(money(backOrder, { credit: 75000 })))).toEqual(["revert"]);
  });
  it("returned, nothing left: no button; Undo return, Archive", () => {
    expect(sheetMain(input(backOrder))).toBeNull();
    expect(menu(input(backOrder))).toEqual(["revert", "archive", "refund"]);
    expect(sheetMenu(input(backOrder))[0]).toEqual({ action: "revert", step: "return" });
  });
  it("canceled, money paid: Refund; Restore as draft", () => {
    expect(sheetMain(input(canceledOrder))).toEqual({ action: "refund", amount: 60000 });
    expect(menu(input(canceledOrder))).toEqual(["restore"]);
  });
  it("canceled, only the deposit left: Give back", () => {
    const order = money({ ...canceledOrder, depositSum: deposit(0, 0, 200000, 0) }, { paid: 0, credit: 0 });
    expect(sheetMain(input(order, { depositHeld: 200000 }))).toEqual({ action: "give_back", amount: 200000 });
  });
  it("canceled, nothing left: no button; Restore as draft, but never an online order", () => {
    const order = money(canceledOrder, { paid: 0, credit: 0, entries: [] });
    expect(sheetMain(input(order))).toBeNull();
    expect(menu(input(order))).toEqual(["restore"]);
    expect(menu(input({ ...order, channel: "marketplace" }))).toEqual([]);
  });
  it("canceled because its hold ran out: no Restore as draft, which the database refuses", () => {
    const cancel = { ...canceledOrder.cancel!, reason: "expired" as const, by: "system" as const };
    expect(menu(input(money({ ...canceledOrder, cancel }, { paid: 0, credit: 0 })))).toEqual([]);
  });
  it("archived: no button; Unarchive alone, and no refund", () => {
    const order = { ...backOrder, status: "archived" as const };
    expect(sheetMain(input(order))).toBeNull();
    expect(menu(input(order))).toEqual(["unarchive"]);
    expect(menu(input(order, { may: none }))).toEqual([]);
  });
});

describe("only what can be used", () => {
  it("without the permission: no refund, undo or archive", () => {
    expect(menu(input(backOrder, { may: none }))).toEqual([]);
    expect(sheetMain(input(canceledOrder, { may: none }))).toBeNull();
  });
  it("refund wherever something was paid, also with no credit", () => {
    expect(outOrder.payments.credit).toBe(0);
    expect(menu(input(outOrder))).toContain("refund");
    expect(menu(input(money(outOrder, { paid: 0 })))).not.toContain("refund");
  });
  it("a bike that is out: no Cancel order, and never a greyed one", () => {
    expect(menu(input(longRentalOrder))).not.toContain("cancel_order");
  });
  it("coupons hidden for the pilot", () => {
    expect(menu(input(draft, { couponsHidden: true }))).toEqual(["hold", "cancel_order"]);
  });
});

describe("several bikes", () => {
  const second = bike({ id: "ren-2", productName: "Honda CB500X", plate: "9กก 100" });
  const two = (a: Partial<RentalView>, b: Partial<RentalView>): OrderView => ({
    ...outOrder,
    status: "mixed",
    rentals: [out(a), { ...second, ...b }],
  });
  it("one out, one to pick up, nothing due: Pick up, named", () => {
    expect(sheetMain(input(two({}, {})))).toEqual({
      action: "pick_up", rentalId: "ren-2", productName: "Honda CB500X", notPaid: 0,
    });
  });
  it("the added bike's deposit is open (picture 15): Take payment", () => {
    const order = { ...two({}, {}), depositSum: deposit(700000, 200000, 200000, 500000) };
    expect(sheetMain(input(order))).toEqual({ action: "take_payment", amount: 500000 });
  });
  it("one is due back: Return, named, before everything else", () => {
    const order = two({ returnAt: "2026-11-26T04:00:00.000Z" }, {});
    expect(sheetMain(input(debt(order, 100)))).toEqual({
      action: "return", rentalId: "ren-1050-1", productName: "Honda Click 125i",
    });
  });
  it("two out: the one due first", () => {
    const order = two({}, { ...out(), id: "ren-2", productName: "Honda CB500X", returnAt: "2026-11-26T04:00:00.000Z" });
    expect(sheetMain(input(order))).toMatchObject({ action: "return", rentalId: "ren-2" });
  });
  it("a bike's own steps are words on its line, not in the menu", () => {
    const order = two({}, { ...out(), id: "ren-2" });
    expect(menu(input(order))).not.toContain("return");
    expect(menu(input(order))).not.toContain("return_early");
    const lines = sheetLines(input(order));
    // The main button is the first one's Return; it isn't said twice.
    expect(lines.bikes[0].words).toEqual(["extend", "swap", "return_early"]);
    expect(lines.bikes[1].words).toEqual(["return", "extend", "swap", "return_early"]);
  });
  it("one out, one back: Undo names both", () => {
    const order = two({}, { stage: "returned", returnedAt: "2026-11-26T01:00:00.000Z" });
    expect(sheetMenu(input(order)).find((m) => m.action === "revert")).toEqual({ action: "revert", step: "both" });
  });
});

// ------------------------------------------------------------ the sum

describe("the sum", () => {
  it("nothing paid, at the pickup: rental and deposit add up to To pay", () => {
    const s = sheetSum(input({ ...unpaid, depositSum: deposit(200000, 0, 0, 200000) }, { now: AT_PICKUP }));
    expect(s.rental).toMatchObject({ amount: 130000, open: true, paid: null });
    expect(s.deposit).toMatchObject({ amount: 200000, open: true });
    expect(s.total).toEqual({ kind: "to_pay", amount: 330000 });
    expect(s.takePayment).toBe(true);
  });
  it("part paid: the row says what is open and what was paid", () => {
    const order = owed({ ...unpaid, charges: unpaid.charges.map((c) => openCharge(c, 55000)) }, { paid: 75000 });
    expect(sheetSum(input(order, { now: AT_PICKUP })).rental).toMatchObject({ amount: 55000, open: true, paid: 75000 });
  });
  it("all paid: the rental's total, grey, and To pay is 0", () => {
    const s = sheetSum(input(outOrder));
    expect(s.rental).toMatchObject({ amount: 130000, open: false });
    expect(s.total).toEqual({ kind: "to_pay", amount: 0 });
    expect(s.takePayment).toBe(false);
  });
  it("monthly (pictures 7 and 12): the open month by its name, the next one apart", () => {
    const order = { ...owed(longRentalOrder), depositSum: deposit(500000, 500000, 0, 0, { hold: true }) };
    const s = sheetSum(input(order));
    expect(s.rental).toMatchObject({ amount: 380000, open: true, name: { kind: "month", n: 2 } });
    expect(s.later).toEqual({ amount: 380000, at: "2026-12-26T03:00:00.000Z" });
    expect(s.deposit).toMatchObject({ open: false, word: { key: "holdReleased" } });
    expect(s.total).toEqual({ kind: "to_pay", amount: 380000 });
  });
  it("a month past its day says since when", () => {
    const order = owed(longRentalOrder);
    expect(sheetSum(input(order)).rental?.since).toBeNull();
    expect(sheetSum(input(order, { now: new Date("2026-11-28T03:00:00Z") })).rental?.since).toBe("2026-11-26T03:00:00.000Z");
    expect(sheetSum(input(unpaid)).rental?.since).toBeNull();
  });
  it("what staff typed is a row of its own, not in Rental twice; a removed one is gone", () => {
    const staff = (id: string, over: Partial<ChargeView>): ChargeView => ({
      id, kind: "staff_charge", name: { kind: "staff_charge" }, dueAt: "2026-11-25T03:00:00.000Z", total: 50000,
      status: { kind: "due", dueAt: "2026-11-25T03:00:00.000Z", when: "past", left: 20000 },
      staff: { reason: "damage", note: "Mirror", plate: null, by: "Ploy", at: "2026-11-25T03:00:00.000Z", hasMoney: true, removed: null },
      ...over,
    });
    const order = owed(
      { ...outOrder, charges: [...outOrder.charges, staff("s1", {}), staff("s2", { status: { kind: "void" } })], totals: { ...outOrder.totals, total: 180000 } },
    );
    const s = sheetSum(input(order));
    expect(s.charges.map((c) => [c.charge.id, c.amount, c.open])).toEqual([["s1", 20000, true]]);
    expect(s.rental).toMatchObject({ amount: 130000, open: false });
    expect(s.total.amount).toBe(20000);
  });
  it("paid too much, nothing to pay: the largest number says so, with the two words by permission", () => {
    const order = money(outOrder, { credit: 75000 });
    expect(sheetSum(input(order))).toMatchObject({
      total: { kind: "too_much", amount: 75000 },
      tooMuch: { amount: 75000, refund: true, keep: true },
    });
    expect(sheetSum(input(order, { may: none })).tooMuch).toEqual({ amount: 75000, refund: false, keep: false });
  });
  it("paid too much on the rental while the deposit is open: To pay stays the largest", () => {
    const order = money({ ...outOrder, depositSum: deposit(200000, 0, 0, 200000) }, { credit: 75000 });
    const s = sheetSum(input(order));
    expect(s.total).toEqual({ kind: "to_pay", amount: 200000 });
    expect(s.tooMuch?.amount).toBe(75000);
  });
  it("returned with the deposit: To give back is the largest", () => {
    const order = { ...backOrder, depositSum: deposit(0, 0, 200000, 0) };
    expect(sheetSum(input(order, { depositHeld: 200000 })).total).toEqual({ kind: "to_give_back", amount: 200000 });
  });
  it("canceled: no Take payment, no pencil, no deposit line when none was there", () => {
    const s = sheetSum(input({ ...canceledOrder, depositSum: deposit(0, 0, 0, 0) }));
    expect(s).toMatchObject({ takePayment: false, deposit: null, rental: null });
  });
  it("the deposit's pencil: who may change a price, and never on a closed order", () => {
    expect(sheetSum(input(outOrder)).deposit?.edit).toBe(true);
    expect(sheetSum(input(outOrder, { may: none })).deposit?.edit).toBe(false);
    expect(sheetSum(input({ ...outOrder, status: "archived" })).deposit?.edit).toBe(false);
  });
  it("an online booking that isn't paid yet keeps the pencil: set_order_deposit() takes it, as today's page", () => {
    expect(sheetSum(input({ ...held, channel: "booking_page", depositSum: deposit(200000, 0, 0, 200000) })).deposit?.edit).toBe(true);
  });
  it("a database from before the deposit rule: no deposit line, and nothing made up", () => {
    const s = sheetSum(input(unpaid));
    expect(s.deposit).toBeNull();
    expect(s.total.amount).toBe(0);
    expect(sheetSum(input(unpaid, { now: AT_PICKUP })).total.amount).toBe(130000);
  });
  it("an online hold takes no money from staff", () => {
    expect(sheetSum(input({ ...held, channel: "booking_page" })).takePayment).toBe(false);
  });
});

describe("a rental is due at its own bike's pickup", () => {
  const order = { ...unpaid, depositSum: deposit(200000, 0, 0, 200000) };
  const pickup = Date.parse("2026-11-28T02:00:00.000Z");
  const before = (minutes: number) => new Date(pickup - minutes * 60_000);

  it("days before, nothing paid: due on that day, never Paid; the deposit as its rule says", () => {
    const s = sheetSum(input(order));
    expect(s.rental).toMatchObject({
      amount: 130000, open: false, paid: null, later: { amount: 130000, at: "2026-11-28T02:00:00.000Z", more: false },
    });
    expect(s.later).toBeNull();
    expect(s.total).toEqual({ kind: "to_pay", amount: 200000 });
    expect(s.takePayment).toBe(true);
  });
  it.each([1440, 120, 61, 60, 20, -30])("%i minutes before the pickup: the button counts it, with a deposit asked or not", (minutes) => {
    const now = before(minutes);
    expect(sheetMain(input(order, { now }))).toMatchObject({ action: "pick_up", notPaid: 330000 });
    expect(sheetMain(input(unpaid, { now }))).toMatchObject({ action: "pick_up", notPaid: 130000 });
    expect(sheetSum(input(order, { now })).total.amount).toBe(minutes <= 60 ? 330000 : 200000);
  });
  it("paid in part: what was paid, what is open and when", () => {
    const part = owed({ ...unpaid, charges: unpaid.charges.map((c) => openCharge(c, 55000)) }, { paid: 75000 });
    expect(sheetSum(input(part)).rental).toMatchObject({ amount: 55000, open: false, paid: 75000, later: { amount: 55000 } });
    expect(sheetMain(input(part))).toMatchObject({ notPaid: 55000 });
  });
  it("paid: what really came in, not what a credit covered", () => {
    const part = owed({ ...unpaid, charges: unpaid.charges.map((c) => openCharge(c, 55000)) }, { paid: 0 });
    expect(sheetSum(input(part)).rental?.paid).toBeNull();
  });
  it("months ahead: the next one's own sum and day, and that more follow", () => {
    const [first, second, third] = longRentalOrder.charges;
    const paidUp = owed({
      ...longRentalOrder,
      charges: [first, { ...second, status: first.status }, third, { ...third, id: "m4", dueAt: "2027-01-26T03:00:00.000Z" }],
    }, { paid: 760000 });
    expect(sheetSum(input(paidUp)).rental).toMatchObject({
      amount: 760000, open: false, paid: 760000, later: { amount: 380000, at: "2026-12-26T03:00:00.000Z", more: true },
    });
  });

  const charge = unpaid.charges[0];
  const next = bike({
    id: "ren-2", productName: "Honda CB500X", pickupAt: "2026-12-05T02:00:00.000Z",
    lines: [{ ...reservedOrder.rentals[0].lines[0], id: "l2", chargeId: "c2" }],
  });
  const two = owed({
    ...unpaid, rentals: [next, ...unpaid.rentals], charges: [charge, { ...charge, id: "c2", total: 330000 }],
    depositSum: deposit(0, 0, 0, 0),
  });
  it("one bike today, one next week: only today's in To pay and on the button, which names it", () => {
    const i = input(two, { now: AT_PICKUP });
    expect(sheetSum(i)).toMatchObject({
      rental: { amount: 130000, open: true, later: null },
      later: { amount: 330000, at: "2026-12-05T02:00:00.000Z" },
      total: { kind: "to_pay", amount: 130000 },
    });
    expect(sheetMain(i)).toEqual({ action: "pick_up", rentalId: "ren-1050-1", productName: "Honda Click 125i", notPaid: 130000 });
  });
  it("one out and paid, one next week: Pick up says what is due at that pickup", () => {
    const order = owed({
      ...outOrder, status: "mixed", rentals: [out(), next],
      charges: [reservedOrder.charges[0], { ...charge, id: "c2", total: 330000 }],
    });
    expect(sheetMain(input(order))).toMatchObject({ action: "pick_up", rentalId: "ren-2", notPaid: 330000 });
  });
  it("what staff typed before the pickup waits with the bike: a row with its day, never Paid", () => {
    const fuel: ChargeView = { ...charge, id: "s1", kind: "staff_charge", name: { kind: "staff_charge" }, total: 20000 };
    const s = sheetSum(input(owed({ ...unpaid, charges: [charge, fuel] })));
    expect(s.charges).toMatchObject([{ amount: 20000, open: false, dueAt: "2026-11-28T02:00:00.000Z" }]);
    expect(s.rental).toMatchObject({ amount: 130000, later: { amount: 130000 } });
  });
  it("Archive waits until nothing is open, also money due later", () => {
    const later = { ...charge, dueAt: "2026-12-20T02:00:00.000Z" };
    const order = owed({ ...backOrder, charges: [later] });
    expect(menu(input(order))).not.toContain("archive");
    expect(sheetMain(input(order))).toEqual({ action: "take_payment", amount: 130000 });
  });
  it("a month before its day is Due later on the line; so is the first, before the pickup", () => {
    const rows = sheetLines(input(owed(longRentalOrder))).bikes[0].rows;
    expect(rows.at(-1)).toMatchObject({ kind: "months", state: "later", months: [3] });
  });
});

/** 13.4: [case, asked, covered, in hand, to pay, word, give back, extra] */
type Case = [string, number, number, number, number, string, number, Parameters<typeof deposit>[4]?];
const cases: Case[] = [
  ["1 reserved", 2000, 0, 0, 2000, "notYetReceived", 0],
  ["1 card hold", 2000, 2000, 2000, 0, "heldOnCard", 0, { hold: true }],
  ["1 hold ran out", 2000, 2000, 0, 0, "holdReleased", 0],
  ["1 changed to a dearer bike", 5000, 2000, 0, 3000, "more", 0, { moreFor: "CB500X" }],
  ["1 the rest in cash", 5000, 5000, 3000, 0, "paid", 0],
  ["2 a bike added", 7000, 2000, 2000, 5000, "more", 0, { hold: true, moreFor: "CB500X" }],
  ["3 cash", 5000, 5000, 5000, 0, "paid", 0],
  ["3 changed to a cheaper bike", 2000, 5000, 5000, 0, "paid", 3000],
  ["3b given back, changed again", 5000, 2000, 2000, 3000, "more", 0],
  ["4 only a part", 5000, 2000, 2000, 3000, "more", 0],
  ["5 two bikes", 4000, 4000, 4000, 0, "paid", 0],
  ["5 one back, its deposit not given back", 2000, 4000, 4000, 0, "paid", 2000],
  ["5 a third added", 4000, 2000, 2000, 2000, "more", 0],
  ["6 two reserved", 7000, 0, 0, 7000, "notYetReceived", 0],
  ["6 one removed after paying", 2000, 7000, 7000, 0, "paid", 5000],
  ["7 own amount", 1000, 1000, 1000, 0, "paid", 0, { mode: "own" }],
  ["7 own amount, a bike added", 6000, 1000, 1000, 5000, "more", 0, { mode: "own" }],
  ["7b own amount, dearer bike", 4000, 1000, 1000, 3000, "more", 0, { mode: "own" }],
  ["7c own amount shared", 3500, 0, 0, 3500, "notYetReceived", 0, { mode: "own" }],
  ["8 no deposit", 0, 0, 0, 0, "noDeposit", 0, { mode: "none" }],
  ["9 a part kept", 5000, 5000, 4000, 0, "paid", 0, { kept: 1000 }],
  ["10b per order", 3000, 3000, 3000, 0, "paid", 0],
  ["10c a percentage", 3000, 2000, 2000, 1000, "more", 0],
  ["11 entered wrongly and undone", 2000, 0, 0, 2000, "notYetReceived", 0],
  ["12 restored, the money still there", 2000, 2000, 2000, 0, "paid", 0],
  ["13 hold released, month 2 due", 5000, 5000, 0, 0, "holdReleased", 0],
  ["13 held again", 5000, 5000, 5000, 0, "heldOnCard", 0, { hold: true }],
  ["13 a second bike", 10000, 5000, 5000, 5000, "more", 0, { hold: true }],
  ["17 one hold for two, one more added", 4000, 2000, 0, 2000, "more", 0],
  ["18 a part kept, a third added", 4000, 2000, 2000, 2000, "more", 0, { kept: 2000 }],
];

describe("the cases of 13.4 on the page", () => {
  it.each(cases)("%s", (_name, asked, covered, inHand, due, word, giveBack, over) => {
    const sum = deposit(asked * 100, covered * 100, inHand * 100, due * 100, over);
    const heldMoney = over?.hold ? 0 : inHand * 100;
    const s = sheetSum(input({ ...outOrder, depositSum: sum }, { depositHeld: heldMoney }));
    expect(s.deposit).toMatchObject({
      open: due > 0,
      amount: (due || inHand || asked) * 100,
      word: { key: word },
      own: over?.mode === "own",
      giveBack: giveBack * 100,
    });
    // The database's number, passed on: the rental is paid, so it is all of To pay.
    expect(s.total).toEqual({ kind: "to_pay", amount: due * 100 });
    expect(s.takePayment).toBe(due > 0);
    // The small grey line: only when it says more than the row does.
    const taken = Math.max(covered, inHand) * 100;
    expect(s.deposit!.asked).toEqual(
      taken > 0 && taken !== asked * 100 ? { asked: asked * 100, taken, at: sum.takenAt } : null,
    );
  });
  it("12: canceled with the deposit given back; 16: back and the hold let go", () => {
    const gone = deposit(0, 0, 0, 0, { refunded: 200000 });
    const canceled = sheetSum(input(money({ ...canceledOrder, depositSum: gone }, { credit: 0, paid: 0 })));
    expect(canceled.deposit).toMatchObject({ word: { key: "refunded" }, amount: 0, open: false });
    const back = sheetSum(input({ ...backOrder, depositSum: { ...deposit(0, 0, 0, 0), word: { key: "holdReleased" } } }));
    expect(back.deposit).toMatchObject({ word: { key: "holdReleased" }, open: false });
  });
  it("the number is the database's even where the rule would say another", () => {
    const odd = { ...deposit(500000, 200000, 0, 300000), due: 123400 };
    expect(sheetSum(input({ ...outOrder, depositSum: odd })).total.amount).toBe(123400);
  });
});

// ------------------------------------------------------------ the lines

describe("the lines", () => {
  const struck: LineView = { ...reservedOrder.rentals[0].lines[0], id: "old", void: true };
  it("a live order shows no struck line, on a bike or loose", () => {
    const order = { ...reservedOrder, rentals: [bike({ lines: [struck, ...reservedOrder.rentals[0].lines] })], looseLines: [struck] };
    const l = sheetLines(input(order));
    expect(l.bikes[0].rows.map((r) => r.kind === "line" && r.line.id)).toEqual(["lin-1050-1", "lin-1050-2"]);
    expect(l.loose).toEqual([]);
  });
  it("a canceled order lists what it was, struck", () => {
    expect(sheetLines(input(canceledOrder)).bikes[0].rows).toHaveLength(2);
  });
  it("a removed bike is gone from an order that goes on", () => {
    const order = { ...reservedOrder, rentals: [bike({}), bike({ id: "gone", stage: "canceled" })] };
    expect(sheetLines(input(order)).bikes.map((b) => b.rental.id)).toEqual(["ren-1050-1"]);
  });
  it("paid months are one line, later ones another; the month now stays open", () => {
    const rows = sheetLines(input(owed(longRentalOrder))).bikes[0].rows;
    expect(rows.map((r) => (r.kind === "months" ? [r.state, r.months, r.amount] : r.line.id))).toEqual([
      ["paid", [1], 380000],
      "lin-1031-m2",
      "lin-1031-h2",
      ["later", [3], 380000],
    ]);
  });
  it("a line with its X is never folded away", () => {
    const r = longRentalOrder.rentals[0];
    const lines = r.lines.map((l) =>
      l.id === "lin-1031-h1" ? { ...l, remove: { rentalId: "x", name: "Second helmet", plate: null } } : l,
    );
    const rows = sheetLines(input({ ...longRentalOrder, rentals: [{ ...r, lines }] })).bikes[0].rows;
    expect(rows.slice(0, 2)).toMatchObject([{ kind: "months", amount: 350000 }, { kind: "line", line: { id: "lin-1031-h1" } }]);
  });
  it("what staff typed stands in the sum, not under the bike", () => {
    const order: OrderView = {
      ...outOrder,
      charges: [...outOrder.charges, { ...outOrder.charges[0], id: "s1", kind: "staff_charge", name: { kind: "staff_charge" } }],
      rentals: [out({ lines: [...outOrder.rentals[0].lines, { ...outOrder.rentals[0].lines[1], id: "typed", chargeId: "s1" }] })],
    };
    expect(sheetLines(input(order)).bikes[0].rows).toHaveLength(2);
  });
  it("own dates only where they differ from the order's", () => {
    const l = sheetLines(input(returnedOrder)).bikes;
    expect(l.map((b) => b.ownDates)).toEqual([true, true, false]);
  });
  it("one bike: no step twice; Swap stays on the line, not when it can't be used", () => {
    expect(sheetLines(input(outOrder)).bikes[0].words).toEqual(["swap"]);
    const late = { ...outOrder, rentals: [out({ actions: [{ action: "swap", disabledReason: "overdue" }] })] };
    expect(sheetLines(input(late)).bikes[0].words).toEqual([]);
  });
  it("the search stays while products can be added", () => {
    expect(sheetLines(input(reservedOrder)).search).toBe(true);
    expect(sheetLines(input(returnedOrder)).search).toBe(false);
  });
});

describe("the dates", () => {
  it("before pickup: fields that open Change dates; out: text and Extend; else text", () => {
    expect(sheetDates(input(reservedOrder))).toEqual({ change: "ren-1050-1", extend: null });
    expect(sheetDates(input(outOrder))).toEqual({ change: null, extend: "ren-1050-1" });
    expect(sheetDates(input(returnedOrder))).toEqual({ change: null, extend: null });
  });
  it("several bikes: each line has its own words", () => {
    const order = { ...reservedOrder, rentals: [bike({}), bike({ id: "ren-2" })] };
    expect(sheetDates(input(order))).toEqual({ change: null, extend: null });
    expect(sheetLines(input(order)).bikes[1].words).toEqual(["pick_up", "change_dates"]);
  });
});
