/** The X at the end of a line: when it asks and when it doesn't (one-order-page.md, 19.2 and 19.3). */
import { describe, expect, it, vi } from "vitest";
import type { ShownCancel } from "./cancel-figures";
import { goesAtOnce, removeAtOnce, type RemovalFacts } from "./remove-line";

const thb = (baht: number) => baht * 100;

/** Click ฿750 and CB500X ฿3,300; deposits ฿2,000 and ฿5,000; the Click goes. Nothing paid. */
const facts = (
  over: Partial<Omit<RemovalFacts, "figures">> & { figures?: Partial<ShownCancel> } = {},
): RemovalFacts => ({
  hadMoney: false,
  ownDeposit: thb(2000),
  loose: { before: 0, after: 0 },
  ...over,
  figures: {
    before: thb(4050),
    total: thb(3300),
    balance: thb(3300),
    changed: [],
    couponOff: null,
    taxChanged: false,
    deposit: { before: thb(7000), after: thb(5000) },
    ...over.figures,
  },
});

describe("goesAtOnce: no money on the order, and nothing changes for what stays", () => {
  // The rows of 19.3 that price a removal, as the page is told them.
  it.each<[string, RemovalFacts, boolean]>([
    ["1: reserved, nothing paid", facts(), true],
    ["2: paid ฿4,050", facts({ hadMoney: true, figures: { balance: thb(-750) } }), false],
    ["3: paid ฿1,000 of ฿4,050", facts({ hadMoney: true, figures: { balance: thb(2300) } }), false],
    ["4: a tax invoice for ฿4,050", facts({ hadMoney: true, figures: { balance: thb(-750) } }), false],
    ["5: deposits ฿7,000 taken, the rental not paid", facts({ hadMoney: true }), false],
    ["6: a card hold of ฿7,000", facts({ hadMoney: true }), false],
    [
      "7: one of two helmets at ฿300, not paid",
      facts({
        ownDeposit: 0,
        figures: {
          before: thb(4650),
          total: thb(4350),
          balance: thb(4350),
          deposit: { before: thb(7000), after: thb(7000) },
        },
      }),
      true,
    ],
    [
      "8: a coupon ฿500 off from ฿4,000 that no longer fits",
      facts({
        figures: {
          before: thb(3550),
          couponOff: "off",
          changed: [{ rentalId: "cb500x", before: thb(2893), after: thb(3300), why: ["coupon_off"] }],
        },
      }),
      false,
    ],
    ["10: another bike is out, nothing paid", facts(), true],
    ["12: a draft", facts(), true],
    ["14: money came in between", facts({ hadMoney: true, figures: { balance: thb(2300) } }), false],
  ])("row %s", (_, f, atOnce) => {
    expect(goesAtOnce(f)).toBe(atOnce);
  });

  it.each<[string, RemovalFacts]>([
    ["money was there and is refunded", facts({ hadMoney: true })],
    ["what is owed isn't the whole total", facts({ figures: { balance: thb(3299) } })],
    [
      "the bike that stays gets cheaper",
      facts({ figures: { changed: [{ rentalId: "b", before: 2, after: 1, why: ["price"] }] } }),
    ],
    ["the returning-customer discount takes the coupon's place", facts({ figures: { couponOff: "returning" } })],
    ["the VAT rate changed", facts({ figures: { taxChanged: true } })],
    ["the order gets dearer", facts({ figures: { total: thb(4051), balance: thb(4051) } })],
    ["the deposit falls by more than the line's own", facts({ ownDeposit: thb(1000) })],
    ["the deposit rises", facts({ figures: { deposit: { before: thb(7000), after: thb(8000) } } })],
    ["the line has a deposit and the asked one stays", facts({ figures: { deposit: { before: 1, after: 1 } } })],
    ["something on no bike is charged otherwise", facts({ loose: { before: thb(100), after: 0 } })],
  ])("in doubt the window: %s", (_, f) => {
    expect(goesAtOnce(f)).toBe(false);
  });
});

describe("removeAtOnce", () => {
  const shown = { pricedAs: "booked", ...facts().figures } as ShownCancel;
  const preview = (atOnce: boolean) => async () => ({ ok: true as const, shown, extras: [], atOnce });
  const refusal = (reason: string) => ({ ok: false as const, refusal: { ok: false as const, reason } });

  it("nothing to ask: sent once, with the very figures the server priced", async () => {
    const remove = vi.fn(async () => ({ ok: true as const }));
    expect(await removeAtOnce(preview(true), remove)).toEqual({ ok: true });
    expect(remove).toHaveBeenCalledExactlyOnceWith(shown);
  });

  it("something to say: the window, and nothing is sent", async () => {
    const remove = vi.fn();
    expect(await removeAtOnce(preview(false), remove)).toEqual({ ok: true, ask: true });
    expect(remove).not.toHaveBeenCalled();
  });

  it("row 13: canceled already by the press before, whose answer was lost: gone, and no error", async () => {
    expect(await removeAtOnce(async () => refusal("rental_canceled"), vi.fn())).toEqual({ ok: true });
    expect(await removeAtOnce(preview(true), async () => refusal("rental_canceled"))).toEqual({ ok: true });
  });

  it("row 14: money came, or the price moved, between the two: the window, with the new figures", async () => {
    for (const reason of ["total_changed", "charges_changed", "status_changed"])
      expect(await removeAtOnce(preview(true), async () => refusal(reason)), reason).toEqual({ ok: true, ask: true });
  });

  it("it can't be priced now: the window says so, with Price again", async () => {
    for (const reason of ["cant_be_priced", "charges_changed", "try_again"])
      expect(await removeAtOnce(async () => refusal(reason), vi.fn()), reason).toEqual({ ok: true, ask: true });
  });

  it("no figures would help, or no answer came: said on the page", async () => {
    for (const reason of ["not_cancellable", "last_rental", "not_found", "not_allowed", "no_answer"])
      expect(await removeAtOnce(async () => refusal(reason), vi.fn()), reason).toEqual(refusal(reason));
    for (const reason of ["not_cancellable", "hold_expired", "try_again", "no_answer"])
      expect(await removeAtOnce(preview(true), async () => refusal(reason)), reason).toEqual(refusal(reason));
  });
});
