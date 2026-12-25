/**
 * Paying when booking, without a database: how much is asked, what a booking
 * answers when the payment page opens or doesn't, what screen 3 is told, and
 * "Back". With the real doors and the pretend provider:
 * apps/platform/tests/db/booking-page-pay-server.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import type { PageDeps, PageDoors } from "./page-doors";
import { openPaying, payAgain, payNow, paySums, standingOf, stopPaying, type PagePay } from "./page-pay";

const KEY = "10000000-0000-4000-8000-000000000001";
const PAGE = "20000000-0000-4000-8000-000000000002";
const order = { tenant_id: "shop", order_id: "order", share_bp: 1000, currency: "THB" };
const booked = {
  ok: true, state: "booked", code: "K7M2QX", bike: "Click 125", bikes: 1,
  from: "2027-01-14T10:00", to: "2027-01-19T10:00", total: "160000", paid: "16000", deposit: "200000",
};

/** Doors that answer in turn, and note what they were asked. */
function doorsOf(answers: Record<string, unknown[]>) {
  const asked: [string, Record<string, unknown>][] = [];
  const doors: PageDoors = {
    rpc: async (fn, args) => {
      asked.push([fn, args]);
      const next = answers[fn]?.shift();
      return next && typeof next === "object" && "error" in next
        ? { data: null, error: next.error as { code: string; message: string } }
        : { data: next, error: null };
    },
  };
  return { doors, asked, names: () => asked.map(([fn]) => fn) };
}
const payOf = (more: Partial<PagePay> = {}): PagePay => ({
  open: vi.fn(async () => ({ ok: true as const, address: "https://pay.example.test/1" })),
  look: vi.fn(async () => undefined),
  close: vi.fn(async () => true),
  ...more,
});
const depsOf = (doors: PageDoors, pay: PagePay | null = payOf()): PageDeps => ({ secret: "a".repeat(64), doors, pay });
const waiting = { ...booked, state: "waiting", paid: "0" };

describe("how much is paid now", () => {
  it("the share of everything without the deposit, to the nearest whole unit, half a unit up", () => {
    const cases: [string, number | undefined, string, string][] = [
      ["160000", 1000, "THB", "16000"],
      ["155500", 1000, "THB", "15600"],
      ["155400", 1000, "THB", "15500"],
      ["1185000", 1000, "THB", "118500"],
      ["160000", undefined, "THB", "0"],
      ["155550", 10000, "THB", "155550"],
      ["155540", 10000, "THB", "155540"],
      ["4900", 100, "THB", "0"],
      ["1555", 1000, "JPY", "156"],
      // Rupiah has no decimals in the books (currency_exponent()).
      ["155550", 1000, "IDR", "15555"],
      ["1555505", 1000, "KWD", "156000"],
      // Never more than everything.
      ["60", 9900, "THB", "60"],
    ];
    for (const [total, share, currency, now] of cases)
      expect(payNow(total, share, currency), `${total} ${share}`).toBe(now);
  });
});

describe("the sums", () => {
  it("nothing paid when booking: the three there always were", () => {
    expect(paySums("160000", "0", "200000")).toEqual({ total: "160000", deposit: "200000", bring: "360000" });
  });
  it("a share, everything, and more than everything", () => {
    expect(paySums("160000", "16000", "200000")).toMatchObject({ now: "16000", rest: "144000", bring: "344000" });
    expect(paySums("160000", "160000", "200000")).toMatchObject({ rest: "0", bring: "200000" });
    expect(paySums("160000", "170000", "0")).toMatchObject({ rest: "0", bring: "0" });
  });
});

describe("the payment page is opened", () => {
  const open = (pay: PagePay, stop: unknown[] = []) => {
    const d = doorsOf({ stop_booking_page_payment: stop });
    const answer = openPaying({ shop: "bsr", key: KEY, code: "K7M2QX", language: "en", back: "/book/bsr?bike=1" }, order, depsOf(d.doors, pay));
    return { d, answer };
  };
  it("the customer is sent there; what goes to it is the booking and nobody's name", async () => {
    const pay = payOf();
    expect(await open(pay).answer).toEqual({ ok: true, pay: "https://pay.example.test/1" });
    expect(pay.open).toHaveBeenCalledWith({
      tenantId: "shop", orderId: "order", shareBp: 1000, currency: "THB", code: "K7M2QX", language: "en",
      returnPath: `/book/bsr?bike=1&paid=${KEY}`, backPath: `/book/bsr?bike=1&stop=${KEY}`,
    });
  });
  it("paid already, or being paid: ask how it stands", async () => {
    const { d, answer } = open(payOf({ open: async () => ({ ok: false, reason: "look" }) }));
    expect(await answer).toEqual({ ok: true, look: KEY });
    expect(d.names()).toEqual([]);
  });
  it("no answer: the same goes again, and nothing is canceled", async () => {
    const { d, answer } = open(payOf({ open: async () => ({ ok: false, reason: "no_answer" }) }));
    expect(await answer).toEqual({ ok: false, reason: "no_page" });
    expect(d.names()).toEqual([]);
  });
  it("too late for a page: the held bike is let go and the customer starts again", async () => {
    const { d, answer } = open(payOf({ open: async () => ({ ok: false, reason: "too_late" }) }), [{ ok: true }]);
    expect(await answer).toEqual({ ok: false, reason: "not_paid" });
    expect(d.names()).toEqual(["stop_booking_page_payment"]);
  });
  it("refused for good: the held bike is let go, and WhatsApp", async () => {
    const { answer } = open(payOf({ open: async () => ({ ok: false, reason: "failed" }) }), [{ ok: true }]);
    expect(await answer).toEqual({ ok: false, reason: "ask" });
  });
  it("letting go fails too: still an answer, and the hold runs out by itself", async () => {
    const { answer } = open(payOf({ open: async () => ({ ok: false, reason: "failed" }) }), [{ error: { code: "XX000", message: "" } }]);
    expect(await answer).toEqual({ ok: false, reason: "ask" });
  });
});

describe("how it stands", () => {
  const ask = (answers: unknown[], pay = payOf()) => {
    const d = doorsOf({ booking_page_standing: answers });
    return { d, pay, answer: standingOf("bsr", KEY, depsOf(d.doors, pay)) };
  };
  it("booked: what the page shows, and the provider isn't asked", async () => {
    const { answer, pay } = ask([booked]);
    expect(await answer).toEqual({
      state: "booked", code: "K7M2QX", bike: "Click 125", bikes: 1, from: booked.from, to: booked.to,
      total: "160000", now: "16000", rest: "144000", deposit: "200000", bring: "344000",
    });
    expect(pay.look).not.toHaveBeenCalled();
  });
  it("our turn to look: the provider is asked once, then the books again", async () => {
    const { answer, pay, d } = ask([{ ...waiting, look: PAGE }, booked]);
    expect(await answer).toMatchObject({ state: "booked", now: "16000" });
    expect(pay.look).toHaveBeenCalledExactlyOnceWith(PAGE);
    expect(d.names()).toHaveLength(2);
  });
  it("the second reading never looks again, whatever it says", async () => {
    const { answer, pay } = ask([{ ...waiting, look: PAGE }, { ...waiting, look: PAGE }]);
    expect(await answer).toMatchObject({ state: "waiting", code: "K7M2QX" });
    expect(pay.look).toHaveBeenCalledTimes(1);
  });
  it("no number of ours, no page's and no order's, reaches the browser", async () => {
    const { answer } = ask([{ ...waiting, look: PAGE, order_id: "secret" }, { ...waiting, order_id: "secret" }]);
    expect(JSON.stringify(await answer)).not.toMatch(/secret|20000000/);
  });
  it("held and not paid, not known yet, changed by the shop: each says which", async () => {
    for (const state of ["waiting", "asking", "checking", "changed"])
      expect(await ask([{ ...booked, state, pay: order }]).answer).toEqual({ state, code: "K7M2QX" });
  });
  it("unknown, or an answer with no sense: not found", async () => {
    expect(await ask([{ ok: false, reason: "not_found" }]).answer).toEqual({ state: "not_found" });
  });
  it("our own trouble is thrown, with a code and nothing that was sent", async () => {
    const wrong = ask([{ error: { code: "XX000", message: `about ${KEY}` } }]).answer;
    await expect(wrong).rejects.toMatchObject({ code: "XX000" });
    await expect(wrong).rejects.not.toThrow(KEY);
  });
});

describe("Go to payment", () => {
  const go = (answers: unknown[], pay = payOf()) => {
    const d = doorsOf({ booking_page_standing: answers });
    return { pay, answer: payAgain({ shop: "bsr", key: KEY, language: "th" }, depsOf(d.doors, pay)) };
  };
  it("held and not paid: the payment page of this very booking, for what the books say", async () => {
    const { pay, answer } = go([{ ...waiting, pay: order }]);
    expect(await answer).toEqual({ ok: true, pay: "https://pay.example.test/1" });
    expect(pay.open).toHaveBeenCalledWith(expect.objectContaining({
      orderId: "order", shareBp: 1000, code: "K7M2QX", language: "th",
      returnPath: `/book/bsr?paid=${KEY}`, backPath: `/book/bsr?stop=${KEY}`,
    }));
  });
  it("anything else: look how it stands, and no page is opened", async () => {
    for (const told of [booked, { ...waiting, state: "checking" }, { ...waiting, state: "not_paid" }, { ok: false, reason: "not_found" }]) {
      const { pay, answer } = go([told]);
      expect(await answer).toEqual({ ok: true, look: KEY });
      expect(pay.open).not.toHaveBeenCalled();
    }
  });
});

describe("Back", () => {
  const stop = (answers: unknown[], pay = payOf(), standing: unknown[] = []) => {
    const d = doorsOf({ stop_booking_page_payment: answers, booking_page_standing: standing });
    return { d, pay, answer: stopPaying("bsr", KEY, depsOf(d.doors, pay)) };
  };
  it("the page is closed at the provider first, then the bike is free", async () => {
    const order: string[] = [];
    const pay = payOf({ close: async () => (order.push("close"), true) });
    const { d, answer } = stop([{ ok: false, reason: "open", page_id: PAGE }, { ok: true }], pay);
    expect(await answer).toBe("stopped");
    expect(order).toEqual(["close"]);
    expect(d.names()).toEqual(["stop_booking_page_payment", "stop_booking_page_payment"]);
  });
  it("nothing was open: free at once", async () => {
    const { answer, pay } = stop([{ ok: true }]);
    expect(await answer).toBe("stopped");
    expect(pay.close).not.toHaveBeenCalled();
  });
  it("paid, or the bank is at it: not stopped", async () => {
    expect(await stop([{ ok: false, reason: "paid" }]).answer).toBe("look");
    expect(await stop([{ ok: false, reason: "open", page_id: PAGE }, { ok: false, reason: "paid" }]).answer).toBe("look");
  });
  it("the provider doesn't answer: nothing is canceled, and never asked twice", async () => {
    const pay = payOf({ close: vi.fn(async () => false) });
    const { d, answer } = stop([{ ok: false, reason: "open", page_id: PAGE }], pay);
    expect(await answer).toBe("look");
    expect(d.names()).toHaveLength(1);
    expect(pay.close).toHaveBeenCalledTimes(1);
  });
  it("never known: nothing to stop", async () => {
    expect(await stop([{ ok: false, reason: "not_found" }]).answer).toBe("stopped");
  });
  it("the database is busy: once more, then look", async () => {
    const busy = { error: { code: "55P03", message: "" } };
    expect(await stop([busy, { ok: true }]).answer).toBe("stopped");
    expect(await stop([busy, busy]).answer).toBe("look");
  });
});
