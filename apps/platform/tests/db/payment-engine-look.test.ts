/**
 * The payment engine: look and level, and the messages (lib/payments/look.ts,
 * message.ts). Paid around the end of the hold; every order of the messages,
 * each twice, and none at all; what isn't ours; money the ledger refuses.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Payments, Standing } from "@mango/payments/types";
import { lookAtPage } from "@/lib/payments/look";
import { hearMessage } from "@/lib/payments/message";
import { runPaymentWork } from "@/lib/payments/work";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { brokenInvariants, makeOrder, addCharge, money } from "./ledger";
import {
  booked,
  linesOf,
  onlineHold,
  openAccount,
  orders,
  picture,
  redLines,
  refusing,
  rowsOf,
  statusOf,
  sumsOf,
  withPaymentsSecret,
} from "./payment-books";
import {
  all,
  deposit,
  engineOn,
  newWorld,
  opened,
  pagesOf,
  refOf,
  rested,
  standingOf,
  wish,
  type TestEngine,
  type World,
} from "./payment-engine";

const THAI = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
let shop: TestTenant;
let other: TestTenant;
let account: string;
let otherAccount: string;
let world: World;
let engine: TestEngine;

withPaymentsSecret();
beforeAll(async () => {
  [shop, other] = await Promise.all([createTenant("engine-look", THAI), createTenant("engine-look-2", THAI)]);
  account = openAccount(shop);
  otherAccount = openAccount(other);
});
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
});
beforeEach(() => {
  world = newWorld();
  engine = engineOn(world);
});

const ACCOUNT = () => ({ provider: "pretend" as const, account });
/** Everything that has arrived is heard, as the address would. */
async function hearAll(messages = world.messages.arrived()) {
  const heard = [];
  for (const m of messages)
    heard.push(await hearMessage(engine, { provider: "pretend", account: m.account }, m.body, m.headers));
  return heard;
}

describe("paid around the end of the hold (row 2)", () => {
  /** Paid; and the bike's hold ends `after` seconds after that moment. */
  async function paidWithHoldEnding(after: number) {
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, wish(shop, orderId));
    const ref = refOf(page.pageId);
    world.customer.pays(ref, { method: "promptpay" });
    const { paidAt } = (await standingOf(engine, account, ref)).payments[0];
    const ends = `'${paidAt}'::timestamptz + interval '${after} seconds'`;
    sqlValue(`
      update platform.orders set hold_expires_at = ${ends} where id = '${orderId}';
      update platform.reservations set hold_expires_at = ${ends} where booking_id = '${orderId}' and state = 'held';
      update platform_private.payment_pages set held_until = ${ends} where order_id = '${orderId}';`);
    return { orderId, pageId: page.pageId };
  }
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

  it("before the end, and heard before it: booked, 1,050.00 paid, nothing red", async () => {
    const { orderId, pageId } = await paidWithHoldEnding(30);
    expect(await lookAtPage(engine, pageId)).toMatchObject({ ok: true, state: "paid", orderStatus: "booked" });
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(await money(shop, orderId)).toMatchObject({ paid: 105000, credit: 0, open: 945000 });
    expect(redLines(orderId)).toEqual([]);
  });

  it("one second before the end, heard after it: 1,050.00 is credit, the order stays canceled, a red line", async () => {
    const { orderId, pageId } = await paidWithHoldEnding(1);
    await pause(1200);
    expect(await lookAtPage(engine, pageId)).toMatchObject({ ok: true, state: "paid", orderStatus: "canceled" });
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(await money(shop, orderId)).toMatchObject({ paid: 105000, credit: 105000, open: 0 });
    expect(redLines(orderId)).toEqual(["heard_too_late"]);
  });

  it("one second after the end: 1,050.00 is credit, the order stays canceled, a red line", async () => {
    const { orderId, pageId } = await paidWithHoldEnding(-1);
    expect(await lookAtPage(engine, pageId)).toMatchObject({ ok: true, state: "paid", orderStatus: "canceled" });
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(await money(shop, orderId)).toMatchObject({ paid: 105000, credit: 105000, open: 0 });
    expect(redLines(orderId)).toEqual(["paid_too_late"]);
  });

  it("the page closes ten minutes before the hold ends", async () => {
    const { orderId } = await onlineHold(shop);
    const { closesAt } = await opened(engine, wish(shop, orderId));
    const ends = sqlValue(`select extract(epoch from hold_expires_at) * 1000 from platform.orders where id = '${orderId}';`);
    expect(Number(ends) - Date.parse(closesAt)).toBeGreaterThan(10 * 60_000);
  });
});

describe("messages: every order, each twice, and none (row 3)", () => {
  /**
   * 10,500.00 paid, 2,000.00 given back in the Dashboard, 500.00 charged
   * back by the bank. Four messages, the first from opening the page.
   */
  async function story() {
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, all(shop, orderId));
    const ref = refOf(page.pageId);
    const steps = [
      () => world.customer.pays(ref, { method: "card" }),
      async () => world.dashboard.refund((await standingOf(engine, account, ref)).payments[0].ref, 200_000),
      async () => void world.bank.dispute((await standingOf(engine, account, ref)).payments[0].ref, { amount: 50_000 }),
    ];
    return { orderId, page, steps };
  }
  /** The books without the numbers, which differ from story to story. */
  async function books(orderId: string) {
    const { rows, lines, ...rest } = await picture(shop, orderId);
    return {
      rows: rows.map(([kind, amount, , method, source]) => [kind, amount, method, source]),
      lines: lines.map(({ what, amount }) => [what, amount]),
      ...rest,
    };
  }

  it("the same books, to the satang", async () => {
    // Heard one by one, as they happen.
    const live = await story();
    for (const step of live.steps) {
      await step();
      expect(await hearAll()).toContain("done");
    }
    const right = await books(live.orderId);
    expect(right).toMatchObject({
      rows: [
        ["chargeback", 50_000, null, "provider"],
        ["payment", 1_050_000, "card", "provider"],
        ["refund", 200_000, "card", "provider"],
      ],
      lines: [["chargeback", 50_000]],
      status: "booked",
      broken: [],
    });

    // All of them afterwards, in every order, each twice.
    const { length } = orders([0, 1, 2, 3]);
    for (let i = 0; i < length; i += 1) {
      world = newWorld();
      engine = engineOn(world);
      const late = await story();
      for (const step of late.steps) await step();
      const messages = world.messages.arrived();
      expect(messages).toHaveLength(4);
      const order = orders(messages)[i];
      await hearAll(i % 2 ? [...order, ...order] : order.flatMap((m) => [m, m]));
      expect(await books(late.orderId), `order ${i}`).toEqual(right);
    }

    // Not one arrives: the timer alone.
    world = newWorld();
    engine = engineOn(world);
    world.messages.next("never", "never", "never", "never");
    const silent = await story();
    for (const step of silent.steps) {
      await step();
      rested();
      // And the hour is over in which the account isn't asked what changed.
      sqlValue(`update platform_private.payment_accounts set changes_next_at = null where account = '${account}';`);
      await runPaymentWork(engine);
    }
    expect(world.messages.arrived()).toEqual([]);
    expect(await books(silent.orderId)).toEqual(right);
  }, 180_000);

  it("the same message six times at the same moment: one row of 1,050.00, booked once", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, wish(shop, orderId));
    world.messages.arrived();
    world.customer.pays(refOf(page.pageId), { method: "card" });
    const [message] = world.messages.arrived();
    await Promise.all(Array.from({ length: 6 }, () => hearAll([message])));
    // Whoever found the books busy left it to the timer: once more is enough.
    await hearAll([message]);
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(statusOf(orderId)).toBe("booked");
  });

  it("a deposit of 5,000.00: 2,900.00 taken, the rest let go, every order of the messages", async () => {
    const wanted = [
      ["deposit_capture", 290_000],
      ["deposit_hold", 500_000],
      ["deposit_release", 210_000],
      ["payment", 290_000],
    ];
    for (let i = 0; i < 6; i += 1) {
      const orderId = await makeOrder(shop);
      await addCharge(shop, orderId, { total: 1_050_000, deposit: 500_000 });
      const page = await opened(engine, deposit(shop, orderId));
      const ref = refOf(page.pageId);
      world.customer.pays(ref, { method: "card" });
      world.dashboard.takeFromHold(ref, 290_000);
      const messages = world.messages.arrived();
      expect(messages).toHaveLength(3);
      await hearAll(orders(messages)[i].flatMap((m) => [m, m]));
      expect(rowsOf(orderId).map(([kind, amount]) => [kind, amount]).sort()).toEqual(wanted);
    }
  });
});

describe("whose payment is it? (row 9)", () => {
  it("other software's payment on the same account: left alone, no line, no report", async () => {
    const before = sqlValue("select count(*) from platform.payment_red_lines;");
    world.otherSoftware.isPaid(account, { amount: 129_000, currency: "THB" });
    expect(await hearAll()).toEqual(["done", "done"]);
    expect(sqlValue("select count(*) from platform.payment_red_lines;")).toBe(before);
    expect(engine.troubles).toEqual([]);
  });

  it("another shop's payment that names our page: nothing is written to either, one red line", async () => {
    const orderId = await booked(shop);
    const page = await opened(engine, wish(shop, orderId));
    world.messages.arrived();
    const theirs = await world.paymentsFor({ provider: "pretend", account: otherAccount }).openPage({
      key: "theirs",
      reference: page.pageId,
      kind: "payment",
      amount: 105000,
      currency: "THB",
      methods: ["card"],
      closesAt: new Date(Date.now() + 40 * 60_000).toISOString(),
      title: "Theirs",
      returnTo: "https://other.example/done",
      backTo: "https://other.example/back",
      locale: "en",
    });
    if (!theirs.ok) throw new Error(theirs.code);
    world.customer.pays(theirs.standing.ref, { method: "card" });
    expect(await hearAll()).toEqual(["done", "done"]);
    expect(rowsOf(orderId)).toEqual([]);
    expect(redLines(orderId)).toEqual(["wrong_account"]);
    expect(sqlValue(`select count(*) from platform.payments where tenant_id = '${other.id}';`)).toBe("0");
    // Our own page goes on as if nothing had been.
    world.customer.pays(refOf(page.pageId), { method: "card" });
    await hearAll();
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
  });

  it("100.00 arrives where 1,050.00 was asked: 100.00 is written, a red line", async () => {
    const orderId = await booked(shop);
    const page = await opened(engine, wish(shop, orderId));
    world.customer.pays(refOf(page.pageId), { method: "card", amount: 10_000 });
    await hearAll();
    expect(sumsOf(orderId)).toEqual([["payment", 10_000]]);
    expect(linesOf(orderId)).toMatchObject([{ what: "wrong_amount", amount: 105_000 }]);
    expect(await money(shop, orderId)).toMatchObject({ paid: 10_000, open: 1_040_000 });
  });

  it("a test shop's page on the real site: not asked, not written, reported", async () => {
    const orderId = await booked(shop);
    const page = await opened(engine, wish(shop, orderId));
    world.customer.pays(refOf(page.pageId), { method: "card" });
    let asked = 0;
    const real = engineOn(world, {
      config: { ...engine.config, live: true },
      paymentsFor: (a) => ((asked += 1), world.paymentsFor(a)),
    });
    expect(await lookAtPage(real, page.pageId)).toMatchObject({ ok: false, reason: "failed" });
    expect([asked, real.troubles, rowsOf(orderId)]).toEqual([0, ["wrong_site"], []]);
  });

  it("test money for a page that asks for real money: not written, a red line", async () => {
    // A real account, played by the pretend provider, whose money is a test's.
    const real = await createTenant("engine-real", THAI);
    try {
      const name = openAccount(real, { provider: "stripe", live: true });
      const orderId = await booked(real);
      const live = engineOn(world, {
        config: { ...engine.config, live: true },
        paymentsFor: () => world.paymentsFor({ provider: "pretend", account: name }) as Payments,
      });
      const first = await import("@/lib/payments/open").then((m) =>
        m.openPaymentPage(live, all(real, orderId), { waitsMs: [] }),
      );
      expect(first.ok).toBe(false);
      expect(rowsOf(orderId)).toEqual([]);
      expect(redLines(orderId)).toEqual(["wrong_site"]);
    } finally {
      await deleteTenant(real);
    }
  });
});

describe("a stranger at the address", () => {
  it("no signature, a wrong one, another account's: the same answer, and nobody is asked", async () => {
    const orderId = await booked(shop);
    await opened(engine, wish(shop, orderId));
    const [real] = world.messages.arrived();
    let asked = 0;
    const listening = engineOn(world, {
      doors: new Proxy(engine.doors, { get: () => () => { throw new Error("a door was opened"); } }),
      paymentsFor: (a) => {
        const payments = world.paymentsFor(a);
        return { ...payments, readMessage: payments.readMessage, standing: async (ref: string): Promise<never> => {
          asked += 1;
          throw new Error(ref);
        } } as unknown as Payments;
      },
    });
    const wrong = [
      new Headers(),
      new Headers({ "pretend-signature": randomBytes(32).toString("hex") }),
      new Headers({ "pretend-signature": "x" }),
    ];
    for (const headers of wrong)
      expect(await hearMessage(listening, ACCOUNT(), real.body, headers)).toBe("nothing_here");
    expect(
      await hearMessage(listening, { provider: "pretend", account: otherAccount }, real.body, real.headers),
    ).toBe("nothing_here");
    expect(asked).toBe(0);
  });
});

describe("look and level", () => {
  it("money the ledger refuses: reported, not lost, written as soon as it can be", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, wish(shop, orderId));
    world.customer.pays(refOf(page.pageId), { method: "card" });
    const [, message] = world.messages.arrived();
    await refusing(orderId, "payment", async () => {
      expect(await lookAtPage(engine, page.pageId)).toMatchObject({ ok: false, reason: "not_written" });
      expect(await hearAll([message])).toEqual(["later"]);
    });
    expect(engine.troubles).toEqual(["payment_not_written:P0001", "payment_not_written:P0001"]);
    expect([rowsOf(orderId), statusOf(orderId)]).toEqual([[], "new"]);
    rested();
    await runPaymentWork(engine);
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(statusOf(orderId)).toBe("booked");
  });

  it("the books are busy once: asked again, and written; busy twice: try_again, nothing written", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, wish(shop, orderId));
    world.customer.pays(refOf(page.pageId), { method: "card" });
    let busy = 2;
    let asked = 0;
    const slow = engineOn(world, {
      doors: {
        ...engine.doors,
        level: async (...args) => ((busy -= 1) >= 0 ? { ok: false, reason: "try_again" } : engine.doors.level(...args)),
      },
      paymentsFor: (a) => {
        const payments = world.paymentsFor(a);
        return { ...payments, standing: (ref: string) => ((asked += 1), payments.standing(ref)) } as Payments;
      },
    });
    expect(await lookAtPage(slow, page.pageId)).toMatchObject({ ok: false, reason: "try_again" });
    expect([asked, rowsOf(orderId)]).toEqual([2, []]);
    busy = 1;
    expect(await lookAtPage(slow, page.pageId)).toMatchObject({ ok: true, state: "paid" });
    expect(asked).toBe(4);
    expect(slow.troubles).toEqual([]);
  });

  it("an older answer that arrives last changes nothing", async () => {
    const orderId = await booked(shop);
    const page = await opened(engine, wish(shop, orderId));
    const ref = refOf(page.pageId);
    let old: Standing | undefined;
    const slow = engineOn(world, {
      paymentsFor: (a) => {
        const payments = world.paymentsFor(a);
        return {
          ...payments,
          standing: async (r: string) => {
            const answer = await payments.standing(r);
            if (answer.ok) old = answer.standing;
            // Meanwhile the customer pays, and somebody else has looked.
            world.customer.pays(ref, { method: "card" });
            await lookAtPage(engine, page.pageId);
            return answer;
          },
        } as Payments;
      },
    });
    expect(await lookAtPage(slow, page.pageId)).toMatchObject({ ok: true, state: "paid" });
    expect(old?.state).toBe("awaiting_customer");
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(pagesOf(orderId)[0].state).toBe("paid");
  });
});
