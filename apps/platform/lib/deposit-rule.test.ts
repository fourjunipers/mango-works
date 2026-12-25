import { describe, expect, it } from "vitest";
import {
  coveredBy,
  depositAfter,
  depositToGiveBack,
  depositWord,
  shareDeposit,
  swapDepositMore,
  type DepositState,
  type DepositWordInput,
} from "./deposit-rule";

const B = 100;
/** Baht in, the word out. */
const word = (
  [asked, covered, inHand, due]: [number, number, number, number],
  more: Partial<DepositWordInput> = {},
) =>
  depositWord({
    mode: "bikes",
    asked: asked * B,
    covered: covered * B,
    inHand: inHand * B,
    due: due * B,
    held: inHand * B,
    holdsOpen: 0,
    taken: covered > 0 || inHand > 0,
    kept: 0,
    refunded: 0,
    moreFor: null,
    ...more,
  });

describe("depositWord(): the deposit's state as one word (13.5)", () => {
  it("not yet received: asked, nothing taken, before and after pickup", () => {
    expect(word([2000, 0, 0, 2000])).toEqual({ key: "notYetReceived" });
  });

  it("paid, and held on card", () => {
    expect(word([2000, 2000, 2000, 0])).toEqual({ key: "paid" });
    expect(
      word([2000, 2000, 2000, 0], { held: 0, holdsOpen: 2000 * B }),
    ).toEqual({ key: "heldOnCard" });
  });

  it("hold released: nothing in hand, nothing to pay (picture 12)", () => {
    expect(word([5000, 5000, 0, 0])).toEqual({ key: "holdReleased" });
  });

  it("฿3,000 more for the CB500X (pictures 14 and 15), also when only a part was paid", () => {
    expect(word([5000, 2000, 0, 3000], { moreFor: "Honda CB500X" })).toEqual({
      key: "more",
      amount: 3000 * B,
      productName: "Honda CB500X",
    });
    expect(word([7000, 2000, 2000, 5000])).toEqual({
      key: "more",
      amount: 5000 * B,
      productName: null,
    });
  });

  it("no deposit; not needed", () => {
    expect(word([0, 0, 0, 0], { mode: "none" })).toEqual({ key: "noDeposit" });
    expect(word([0, 0, 0, 0])).toEqual({ key: "notNeeded" });
  });

  it("paid, still with the shop: the bike is back, its money is not", () => {
    expect(word([0, 2000, 2000, 0])).toEqual({ key: "paidWithShop" });
    // Under "No deposit" too: money in hand is said first.
    expect(word([0, 0, 2000, 0], { mode: "none" })).toEqual({
      key: "paidWithShop",
    });
  });

  it("refunded; kept ฿500, ฿1,500 refunded; kept", () => {
    expect(
      word([0, 0, 0, 0], { taken: true, refunded: 2000 * B }),
    ).toEqual({ key: "refunded" });
    expect(
      word([0, 0, 0, 0], { taken: true, kept: 500 * B, refunded: 1500 * B }),
    ).toEqual({ key: "keptPart", kept: 500 * B, refunded: 1500 * B });
    expect(word([0, 0, 0, 0], { taken: true, kept: 2000 * B })).toEqual({
      key: "kept",
    });
  });
});

describe("depositToGiveBack(): in hand beyond what is asked", () => {
  it("case 3 of 13.4: ฿5,000 in hand, a Click asks ฿2,000: \"Give back ฿3,000\"", () => {
    expect(depositToGiveBack({ asked: 2000, inHand: 5000 })).toBe(3000);
    expect(depositToGiveBack({ asked: 5000, inHand: 2000 })).toBe(0);
  });
});

describe("depositAfter(): the sentence in the swap and Add windows", () => {
  /** One rental, "r", that asks it all; nothing the parts could tell apart. */
  const now = (asked: number, covered: number, inHand: number): DepositState => ({
    mode: "bikes",
    asked,
    covered,
    inHand,
    due: Math.max(0, asked - Math.max(covered, inHand)),
    asks: { r: asked },
    orderOwn: 0,
    coverage: null,
  });

  it("picture 14: \"Deposit ฿5,000, ฿2,000 taken: ฿3,000 more to pay\"", () => {
    expect(depositAfter(now(2000, 2000, 2000), { asks: { r: 5000 } })).toEqual({
      none: false,
      asked: 5000,
      taken: 2000,
      toPay: 3000,
    });
  });

  it("picture 15: a second bike with ฿5,000: asked ฿7,000, ฿5,000 more", () => {
    expect(depositAfter(now(2000, 2000, 2000), { added: 5000 })).toMatchObject({
      asked: 7000,
      toPay: 5000,
    });
  });

  it("a released hold still counts as taken; a cheaper bike asks nothing more", () => {
    expect(depositAfter(now(2000, 2000, 0), { asks: { r: 5000 } })).toMatchObject({
      taken: 2000,
      toPay: 3000,
    });
    expect(depositAfter(now(5000, 5000, 5000), { asks: { r: 2000 } })).toEqual({
      none: false,
      asked: 2000,
      taken: 5000,
      toPay: 0,
    });
  });

  it("\"No deposit on this order\"", () => {
    expect(
      depositAfter({ ...now(0, 0, 0), mode: "none" }, { added: 5000 }),
    ).toEqual({ none: true, asked: 0, taken: 0, toPay: 0 });
  });

  it("a ฿5,000 hold that ran out, the bike changed down and up again: ฿0 to pay", () => {
    const down: DepositState = {
      ...now(2000, 2000, 0),
      coverage: { firm: 0, parts: [{ amount: 5000, rentals: ["r"], less: 0 }] },
    };
    expect(depositAfter(down, { asks: { r: 5000 } })).toEqual({
      none: false,
      asked: 5000,
      taken: 5000,
      toPay: 0,
    });
    // An own amount of ฿6,000 there: only the last ฿1,000.
    expect(depositAfter(down, { mode: "own", asks: { r: 6000 } }).toPay).toBe(1000);
    // A bike added after it ended brings its own.
    expect(depositAfter(down, { added: 5000 })).toMatchObject({ taken: 2000, toPay: 5000 });
  });

  it("parts one after the other; a kept part gives way to money in hand for the same bikes, and never takes from an earlier part", () => {
    const part = (amount: number, rentals: string[], less = 0) => ({ amount, rentals, less });
    const asks = { b: 2000, c: 2000 };
    // A's hold (A is back) and C's: only C's covers (point 2 of the review).
    expect(coveredBy({ firm: 0, parts: [part(2000, []), part(2000, ["b", "c"])] }, asks, 0)).toBe(2000);
    // Two holds that both covered B: B once.
    expect(coveredBy({ firm: 0, parts: [part(2000, ["b"]), part(2000, ["b"])] }, asks, 0)).toBe(2000);
    // ฿2,000 in hand, ฿2,000 kept for the one that is back (point 3).
    expect(coveredBy({ firm: 2000, parts: [part(2000, ["b"], 2000)] }, asks, 0)).toBe(2000);
    expect(coveredBy({ firm: 500, parts: [part(2000, ["b"]), part(100, ["b"], 2000)] }, asks, 0)).toBe(2500);
  });

  it("a deposit per order: the ended hold covers it while any bike is there, also when its own bikes are gone", () => {
    const perOrder: DepositState = {
      ...now(2000, 2000, 0),
      asks: {},
      orderOwn: 2000,
      coverage: { firm: 0, parts: [{ amount: 3000, rentals: ["r"], less: 0 }] },
    };
    // Its bike is back or taken off, another is still out.
    const gone = { firm: 0, parts: [{ amount: 3000, rentals: [], less: 0 }] };
    expect(coveredBy(gone, { other: 0 }, 3000)).toBe(3000);
    expect(depositAfter({ ...perOrder, coverage: gone }, {}).toPay).toBe(0);
    expect(depositAfter(perOrder, { orderOwnMore: 1000 })).toMatchObject({ asked: 3000, toPay: 0 });
  });
});

describe("swapDepositMore(): the number the swap sends", () => {
  const base = { mode: "bikes" as const, perVehicle: true, rentalAsks: 2000 };
  it("the bikes' difference under \"Per vehicle\"", () => {
    expect(swapDepositMore({ ...base, difference: 3000 })).toBe(3000);
    expect(swapDepositMore({ ...base, difference: 0 })).toBe(0);
  });
  it("a cheaper bike takes off no more than the rental asks", () => {
    expect(swapDepositMore({ ...base, rentalAsks: 5000, difference: -3000 })).toBe(-3000);
    expect(swapDepositMore({ ...base, rentalAsks: 1000, difference: -3000 })).toBe(-1000);
  });
  it("nothing under \"No deposit\", a fixed amount per order or a percentage", () => {
    expect(swapDepositMore({ ...base, mode: "none", difference: 3000 })).toBe(0);
    expect(swapDepositMore({ ...base, perVehicle: false, difference: 3000 })).toBe(0);
  });
  it("an own amount keeps its number and adds the difference (case 7b)", () => {
    expect(
      swapDepositMore({ mode: "own", perVehicle: true, rentalAsks: 1000, difference: 3000 }),
    ).toBe(3000);
  });
});

describe("shareDeposit(): the pencil's own amount over the bikes", () => {
  it("case 7c: ฿3,500 over a Click (฿2,000) and a CB500X (฿5,000): ฿1,000 and ฿2,500", () => {
    expect(shareDeposit(3500 * B, [2000 * B, 5000 * B])).toEqual([1000 * B, 2500 * B]);
  });
  it("one bike takes it all", () => {
    expect(shareDeposit(1000 * B, [2000 * B])).toEqual([1000 * B]);
  });
  it("always adds up, whatever the rounding", () => {
    expect(shareDeposit(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(shareDeposit(1, [2000, 5000])).toEqual([0, 1]);
    for (const total of [0, 1, 99, 1000, 123457])
      expect(shareDeposit(total, [3, 7, 11]).reduce((a, b) => a + b, 0)).toBe(total);
  });
  it("bikes that ask nothing: equal parts", () => {
    expect(shareDeposit(1000, [0, 0])).toEqual([500, 500]);
  });
  it("no bike, and an amount that is no amount", () => {
    expect(shareDeposit(1000, [])).toEqual([]);
    expect(() => shareDeposit(-1, [1])).toThrow(RangeError);
    expect(() => shareDeposit(1.5, [1])).toThrow(RangeError);
  });
});
