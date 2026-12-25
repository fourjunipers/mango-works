/**
 * The payment engine's timer (lib/payments/work.ts) and its doors
 * (migration 20270101003950): which pages come up, two runs at once, a page
 * that hangs, what changed at the provider; and who may ask at all.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Payments } from "@mango/payments/types";
import { lookAtPage } from "@/lib/payments/look";
import { lookByRef } from "@/lib/payments/message";
import { readOrderPayments } from "@/lib/payments/order";
import { openPaymentPage } from "@/lib/payments/open";
import { runPaymentWork } from "@/lib/payments/work";
import { anonClient, createTenant, deleteTenant, serviceClient, sqlValue, type TestTenant } from "./helpers";
import { callPublic } from "./files";
import { booked, linesOf, onlineHold, openAccount, redLines, SECRET, statusOf, sumsOf, withPaymentsSecret } from "./payment-books";
import { all, engineOn, newWorld, opened, pagesOf, refOf, standingOf, wish, type TestEngine, type World } from "./payment-engine";

const THAI = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
let shop: TestTenant;
let account: string;
let world: World;
let engine: TestEngine;

withPaymentsSecret();
beforeAll(async () => {
  shop = await createTenant("engine-timer", THAI);
  account = openAccount(shop);
});
afterAll(async () => {
  await deleteTenant(shop);
});
beforeEach(() => {
  // Earlier tests' pages belong to a world that is gone: they are over.
  sqlValue(`update platform_private.payment_pages
      set state = 'canceled', provider_ref = coalesce(provider_ref, id::text), asked_at = coalesce(asked_at, now()), moved_at = null,
        tried_at = now(), not_understood_at = null
      where tenant_id = '${shop.id}';
    update platform_private.payment_accounts set changes_until = now(), changes_next_at = null, changes_stuck_at = null where account = '${account}';`);
  world = newWorld();
  engine = engineOn(world);
});

const set = (pageId: string, change: string) =>
  sqlValue(`update platform_private.payment_pages set ${change} where id = '${pageId}';`);
const payRef = async (pageId: string) => (await standingOf(engine, account, refOf(pageId))).payments[0].ref;
/** So many minutes go by for the timer: the account's next question, and every page's rest. */
const minutesPass = (minutes: number) =>
  sqlValue(`update platform_private.payment_accounts set changes_next_at = changes_next_at - interval '${minutes} minutes' where account = '${account}';
    update platform_private.payment_pages set tried_at = tried_at - interval '${minutes} minutes' where tenant_id = '${shop.id}';`);
/** This page's turn has come. */
const due = (pageId: string) => set(pageId, "tried_at = null");

describe("which pages come up", () => {
  const next = async () => {
    const seen: string[] = [];
    for (let id; (id = await engine.doors.nextPage()); ) seen.push(id);
    return seen;
  };

  it("one that waits, every four minutes; a paid one no more; a held one every six hours", async () => {
    const { pageId } = await opened(engine, all(shop, await booked(shop)));
    expect(await next()).toEqual([pageId]);
    expect(await next()).toEqual([]);
    set(pageId, "tried_at = now() - interval '3 minutes'");
    expect(await next()).toEqual([]);
    set(pageId, "tried_at = now() - interval '5 minutes'");
    expect(await next()).toEqual([pageId]);
    set(pageId, "kind = 'hold', state = 'held', tried_at = now() - interval '355 minutes'");
    expect(await next()).toEqual([]);
    set(pageId, "tried_at = now() - interval '361 minutes'");
    expect(await next()).toEqual([pageId]);
    set(pageId, "kind = 'payment', state = 'paid', tried_at = null");
    expect(await next()).toEqual([]);
  });

  it("a lost answer: not in its first minute, then yes, not after a day", async () => {
    const orderId = await booked(shop);
    world.faults.next("openPage", "line_cut_after");
    const lost = await openPaymentPage(engine, all(shop, orderId), { waitsMs: [] });
    const { pageId } = lost as { pageId: string };
    expect(await next()).toEqual([]);
    set(pageId, "created_at = now() - interval '2 minutes'");
    expect(await next()).toEqual([pageId]);
    set(pageId, "created_at = now() - interval '25 hours', tried_at = null");
    expect(await next()).toEqual([]);
  });

  it("the one looked at longest ago first", async () => {
    const pages = [];
    for (let i = 0; i < 3; i += 1) pages.push((await opened(engine, all(shop, await booked(shop)))).pageId);
    set(pages[0], "asked_at = now() - interval '5 minutes'");
    set(pages[1], "asked_at = now() - interval '9 minutes'");
    set(pages[2], "asked_at = now() - interval '7 minutes'");
    expect(await next()).toEqual([pages[1], pages[2], pages[0]]);
  });
});

describe("the run", () => {
  it("finds 1,050.00 nobody told us about, and the lost page that was paid", async () => {
    world.messages.next("never", "never", "never", "never");
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, wish(shop, orderId));
    world.customer.pays(refOf(page.pageId), { method: "promptpay" });

    const second = await booked(shop, 130_000);
    world.faults.next("openPage", "line_cut_after");
    const lost = (await openPaymentPage(engine, all(shop, second), { waitsMs: [] })) as { pageId: string };
    set(lost.pageId, "created_at = now() - interval '2 minutes'");
    // Its number is known at the provider only.
    const changed = await engine.paymentsFor({ provider: "pretend", account }).changedSince(new Date(Date.now() - 60_000).toISOString());
    if (!changed.ok) throw new Error(changed.code);
    world.customer.pays(changed.refs.find((r) => r !== refOf(page.pageId))!, { method: "card" });

    const report = await runPaymentWork(engine);
    expect(report).toMatchObject({ later: 0, trouble: 0, stopped: false });
    expect([sumsOf(orderId), statusOf(orderId)]).toEqual([[["payment", 105000]], "booked"]);
    expect(sumsOf(second)).toEqual([["payment", 130_000]]);
    expect(pagesOf(second)).toHaveLength(1);
  });

  it("two runs at once: no page is looked at twice, 1,050.00 once each", async () => {
    const made: { orderId: string; pageId: string }[] = [];
    for (let i = 0; i < 6; i += 1) {
      const { orderId } = await onlineHold(shop);
      const { pageId } = await opened(engine, wish(shop, orderId));
      world.customer.pays(refOf(pageId), { method: "card" });
      made.push({ orderId, pageId });
    }
    const counted: string[] = [];
    const counting = engineOn(world, {
      doors: {
        ...engine.doors,
        nextPage: async () => {
          const id = await engine.doors.nextPage();
          if (id) counted.push(id);
          return id;
        },
        // What changed is the other way in; here the pages' own turn counts.
        accounts: async () => {
          const { total, due } = await engine.doors.accounts();
          return { total, due: due.map((a) => ({ ...a, since: new Date().toISOString() })) };
        },
      },
    });
    const reports = await Promise.all([runPaymentWork(counting), runPaymentWork(counting)]);
    for (const { orderId } of made) {
      expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
      expect(statusOf(orderId)).toBe("booked");
      expect(redLines(orderId)).toEqual([]);
    }
    expect(reports.some((r) => r.stopped)).toBe(false);
    expect([...counted].sort()).toEqual(made.map((m) => m.pageId).sort());
  });

  it("one page hangs: the others are written, the run ends in time, and it comes again", async () => {
    const orderIds = [];
    let hangs = "";
    for (let i = 0; i < 4; i += 1) {
      const orderId = await booked(shop);
      const { pageId } = await opened(engine, all(shop, orderId));
      world.customer.pays(refOf(pageId), { method: "card" });
      orderIds.push(orderId);
      if (i === 0) {
        hangs = pageId;
        set(pageId, "asked_at = now() - interval '20 minutes'");
      }
    }
    const stuck = refOf(hangs);
    const slow = engineOn(world, {
      paymentsFor: (a) => {
        const payments = world.paymentsFor(a);
        return {
          ...payments,
          changedSince: async () => ({ ok: true, refs: [], until: new Date().toISOString() }),
          standing: (ref: string) => (ref === stuck ? new Promise(() => {}) : payments.standing(ref)),
        } as Payments;
      },
    });
    const began = Date.now();
    await runPaymentWork(slow, { budgetMs: 2500, startWithinMs: 2000, sideBySide: 2 });
    expect(Date.now() - began).toBeLessThan(4000);
    expect(orderIds.map((id) => sumsOf(id).length)).toEqual([0, 1, 1, 1]);
    due(hangs);
    await runPaymentWork(engine);
    expect(sumsOf(orderIds[0])).toEqual([["payment", 1_050_000]]);
  });

  it("a refund of 300.00 in the Dashboard, no message: found by what changed", async () => {
    const orderId = await booked(shop, 130_000);
    const { pageId } = await opened(engine, all(shop, orderId));
    world.customer.pays(refOf(pageId), { method: "card" });
    await lookAtPage(engine, pageId);
    await runPaymentWork(engine);
    world.dashboard.refund(await payRef(pageId), 30_000);
    minutesPass(61);
    await runPaymentWork(engine);
    expect(sumsOf(orderId)).toEqual([["payment", 130_000], ["refund", 30_000]]);
  });

  it("a page that expired and is paid all the same: found by what changed", async () => {
    const orderId = await booked(shop, 130_000);
    const { pageId } = await opened(engine, all(shop, orderId));
    const ref = refOf(pageId);
    await world.paymentsFor({ provider: "pretend", account }).closePage(ref);
    await lookAtPage(engine, pageId);
    expect(pagesOf(orderId)[0].state).toBe("canceled");
    world.customer.pays(ref, { method: "promptpay", allTheSame: true });
    await runPaymentWork(engine);
    expect(sumsOf(orderId)).toEqual([["payment", 130_000]]);
  });

  it("asked from three minutes before the last time; not moved on while the provider is silent", async () => {
    const until = () => Date.parse(sqlValue(`select to_json(changes_until) #>> '{}' from platform_private.payment_accounts where account = '${account}';`));
    const before = until();
    const mine = (await engine.doors.accounts()).due.find((a) => a.account === account)!;
    expect(before - Date.parse(mine.since)).toBe(3 * 60_000);
    minutesPass(61);
    world.faults.next("changedSince", "line_cut_before");
    expect((await runPaymentWork(engine)).silent).toBeGreaterThanOrEqual(1);
    expect(until()).toBe(before);
    minutesPass(61);
    await runPaymentWork(engine);
    expect(until()).toBeGreaterThan(before);
  });

  it("what changed is asked once an hour, by one of two runs; a page that waits every time, Check now at once", async () => {
    const { orderId } = await onlineHold(shop);
    const { pageId } = await opened(engine, wish(shop, orderId));
    const asked = { changes: 0, pages: 0 };
    const counting = engineOn(world, {
      paymentsFor: (a) => {
        const payments = world.paymentsFor(a);
        return {
          ...payments,
          changedSince: (since: string) => ((asked.changes += a.account === account ? 1 : 0), payments.changedSince(since)),
          standing: (ref: string) => ((asked.pages += 1), payments.standing(ref)),
        } as Payments;
      },
    });
    await Promise.all([runPaymentWork(counting), runPaymentWork(counting)]);
    expect(asked.changes).toBe(1);
    // Twelve runs in an hour: eleven more ask only for the page that waits.
    asked.pages = 0;
    for (let run = 1; run <= 11; run += 1) {
      minutesPass(5);
      await runPaymentWork(counting);
    }
    expect(asked).toEqual({ changes: 1, pages: 11 });
    world.messages.next("never");
    world.customer.pays(refOf(pageId), { method: "card" });
    expect(await lookAtPage(counting, pageId)).toMatchObject({ ok: true, state: "paid" });
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(asked.changes).toBe(1);
    minutesPass(5);
    await runPaymentWork(counting);
    expect(asked.changes).toBe(2);
  });

  it("other software's payments are left alone, and hold nothing up", async () => {
    world.otherSoftware.isPaid(account, { amount: 129_000, currency: "THB" });
    const before = sqlValue("select count(*) from platform.payments;");
    expect(await runPaymentWork(engine)).toMatchObject({ later: 0, trouble: 0 });
    expect(sqlValue("select count(*) from platform.payments;")).toBe(before);
    expect(engine.troubles).toEqual([]);
  });

  it("an answer that isn't ours is a red line, and doesn't come up for ever", async () => {
    const orderId = await booked(shop);
    const { pageId } = await opened(engine, all(shop, orderId));
    const strange = engineOn(world, {
      paymentsFor: (a) => {
        const payments = world.paymentsFor(a);
        return {
          ...payments,
          standing: async (ref: string) => {
            const answer = await payments.standing(ref);
            return answer.ok ? { ok: true, standing: { ...answer.standing, live: true } } : answer;
          },
        } as Payments;
      },
    });
    await runPaymentWork(strange);
    expect(redLines(orderId)).toEqual(["wrong_site"]);
    expect(pagesOf(orderId)[0]).toMatchObject({ id: pageId, state: "awaiting_customer" });
    expect(await engine.doors.nextPage()).toBeNull();
  });
});

describe("ten days without a timer", () => {
  it("a refund of 1,050.00 on day two is in the books after some runs, and none hangs", async () => {
    const orderId = await booked(shop, 105_000);
    const { pageId } = await opened(engine, all(shop, orderId));
    const ref = refOf(pageId);
    world.customer.pays(ref, { method: "card" });
    await lookAtPage(engine, pageId);
    world.dashboard.refund(await payRef(pageId), 105_000);
    sqlValue(`update platform_private.payment_accounts set changes_until = now() - interval '10 days', changes_next_at = null where account = '${account}';`);
    const refundAt = Date.now() - 8 * 24 * 60 * 60_000;
    const asked: { since: number; until: number }[] = [];
    // The provider tells six hours at a time, and takes 60 ms for it.
    const slow = engineOn(world, {
      paymentsFor: (a) => {
        const payments = world.paymentsFor(a);
        if (a.account !== account) return payments;
        return {
          ...payments,
          changedSince: async (from: string) => {
            await new Promise((go) => setTimeout(go, 60));
            const since = Date.parse(from);
            const until = Math.min(since + 6 * 60 * 60_000, Date.now());
            asked.push({ since, until });
            return { ok: true, refs: since <= refundAt && refundAt < until ? [ref] : [], until: new Date(until).toISOString() };
          },
        } as Payments;
      },
    });
    const now = () => asked.length > 0 && asked.at(-1)!.until > Date.now() - 60_000;
    let runs = 0;
    for (; runs < 60 && !now(); runs += 1) {
      const began = Date.now();
      await runPaymentWork(slow, { budgetMs: 5000, startWithinMs: 500 });
      expect(Date.now() - began).toBeLessThan(5000);
      if (runs === 0) expect(sumsOf(orderId)).toEqual([["payment", 105_000]]);
      minutesPass(5);
    }
    expect(runs).toBeGreaterThan(1);
    expect(runs).toBeLessThan(60);
    await runPaymentWork(slow);
    expect(sumsOf(orderId)).toEqual([["payment", 105_000], ["refund", 105_000]]);
    // Each question began at exactly the last "until", a run's first three
    // minutes before it: no hole, and it always gets on.
    const back = asked.slice(1).map(({ since }, i) => asked[i].until - since);
    expect(back.filter((ms) => ms !== 0)).toEqual(Array.from({ length: runs - 1 }, () => 3 * 60_000));
    // Now it has caught up: an hour's rest.
    const before = asked.length;
    minutesPass(50);
    await runPaymentWork(slow);
    expect(asked).toHaveLength(before);
    expect(slow.troubles).toEqual([]);
  });
});

describe("a gap of more than 29 days", () => {
  const heardUntil = (days: number) =>
    sqlValue(`update platform_private.payment_accounts set changes_until = now() - interval '${days} days', changes_next_at = null where account = '${account}';`);

  it("one error mail, not one with every run; the next gap has its own", async () => {
    heardUntil(28);
    await runPaymentWork(engine);
    expect(engine.troubles).toEqual([]);

    heardUntil(35);
    const day = sqlValue(`select to_char(changes_until at time zone 'UTC', 'YYYY-MM-DD') from platform_private.payment_accounts where account = '${account}';`);
    world.faults.next("changedSince", "error_before", "error_before");
    for (let run = 0; run < 3; run += 1) {
      await runPaymentWork(engine);
      minutesPass(61);
    }
    expect(engine.troubles).toEqual([`changes_gap:from ${day}`]);

    heardUntil(40);
    await runPaymentWork(engine);
    expect(engine.troubles).toHaveLength(2);
  });
});

describe("what the order says", () => {
  const read = async (orderId: string, who: "owner" | "staff" = "owner") => {
    const answer = await readOrderPayments(shop.members[who].db as never, shop.id, orderId);
    if (!answer || answer === "not_allowed") throw new Error("not read");
    return { states: answer.pages.map((p) => p.state), lines: answer.red_lines.length, ask: answer.ask_manager };
  };
  async function paidOnline(baht = 130_000) {
    const orderId = await booked(shop, baht);
    const { pageId } = await opened(engine, all(shop, orderId));
    world.customer.pays(refOf(pageId), { method: "card" });
    await lookAtPage(engine, pageId);
    return { orderId, pageId, ref: await payRef(pageId) };
  }

  it("1,300 paid, 300 refunded: paid; the other 1,000 too: refunded", async () => {
    const { orderId, pageId, ref } = await paidOnline();
    world.dashboard.refund(ref, 30_000);
    await lookAtPage(engine, pageId);
    expect(await read(orderId)).toEqual({ states: ["paid"], lines: 0, ask: false });
    world.dashboard.refund(ref, 100_000);
    await lookAtPage(engine, pageId);
    expect((await read(orderId)).states).toEqual(["refunded"]);
  });

  it("500 of 1,300 charged back: not paid; staff are sent to a manager until it is settled", async () => {
    const { orderId, pageId, ref } = await paidOnline();
    world.bank.dispute(ref, { amount: 50_000 });
    await lookAtPage(engine, pageId);
    expect(await read(orderId)).toEqual({ states: ["charged_back"], lines: 1, ask: false });
    expect(await read(orderId, "staff")).toEqual({ states: ["charged_back"], lines: 0, ask: true });
    sqlValue(`update platform.payment_red_lines set settled_at = now(), settled_by = '${shop.members.owner.id}' where order_id = '${orderId}';`);
    expect(await read(orderId, "staff")).toEqual({ states: ["charged_back"], lines: 0, ask: false });
  });

  it("a refund that didn't fit into the ledger is money gone all the same", async () => {
    const { orderId, pageId } = await paidOnline();
    sqlValue(`insert into platform.payment_red_lines (tenant_id, order_id, page_id, what, ref, amount, currency)
      values ('${shop.id}', '${orderId}', '${pageId}', 'refund_not_written', 'r1', 130000, 'THB');`);
    expect((await read(orderId)).states).toEqual(["refunded"]);
  });

  it("an answer we can't read, after 'expired' or 'paid': unread, until one can be read", async () => {
    const { orderId, pageId } = await paidOnline();
    for (const state of ["expired", "paid"]) {
      set(pageId, `state = '${state}', not_understood_at = clock_timestamp()`);
      expect((await read(orderId)).states).toEqual(["unread"]);
    }
    await lookAtPage(engine, pageId);
    expect((await read(orderId)).states).toEqual(["paid"]);
  });
});

describe("an answer that can't be read", () => {
  /** The provider's answers about these pages can't be read while `unread` is true. */
  function reader() {
    const is = { unread: true, asked: 0 };
    const reading = engineOn(world, {
      paymentsFor: (a) => {
        const payments = world.paymentsFor(a);
        return {
          ...payments,
          standing: async (ref: string) => {
            is.asked += 1;
            return is.unread ? { ok: false, code: "not_understood" } : payments.standing(ref);
          },
        } as unknown as Payments;
      },
    });
    return { is, reading };
  }

  it("one red line at once, one mail, asked once an hour; then readable: 1,050.00 is in the books", async () => {
    const { orderId } = await onlineHold(shop);
    const { pageId } = await opened(engine, wish(shop, orderId));
    world.messages.next("never");
    world.customer.pays(refOf(pageId), { method: "card" });
    const { is, reading } = reader();
    // The changes' own question is left out: here the page's turn counts.
    reading.doors = { ...reading.doors, accounts: async () => ({ total: 1, due: [] }) };
    await runPaymentWork(reading);
    expect(linesOf(orderId)).toMatchObject([{ what: "not_understood", amount: 105_000, settled: false }]);
    expect(reading.troubles).toEqual(["not_understood"]);
    for (let run = 1; run <= 11; run += 1) {
      minutesPass(5);
      await runPaymentWork(reading);
    }
    expect(is.asked).toBe(1);
    minutesPass(6);
    await runPaymentWork(reading);
    expect(is.asked).toBe(2);
    expect(redLines(orderId)).toEqual(["not_understood"]);
    expect(reading.troubles).toEqual(["not_understood"]);
    expect(sumsOf(orderId)).toEqual([]);

    is.unread = false;
    minutesPass(61);
    await runPaymentWork(reading);
    expect([sumsOf(orderId), statusOf(orderId)]).toEqual([[["payment", 105_000]], "booked"]);
    expect(redLines(orderId)).toEqual(["not_understood"]);
  });

  it("settled by a person: it doesn't come back, and nobody is mailed again", async () => {
    const orderId = await booked(shop);
    const { pageId } = await opened(engine, wish(shop, orderId));
    const { reading } = reader();
    await lookAtPage(reading, pageId);
    sqlValue(`update platform.payment_red_lines set settled_at = now(), settled_by = '${shop.members.owner.id}' where page_id = '${pageId}';`);
    await lookAtPage(reading, pageId);
    expect(linesOf(orderId)).toMatchObject([{ what: "not_understood", settled: true }]);
    expect(reading.troubles).toEqual(["not_understood"]);
  });

  it("a paid page whose refund can't be read comes up once an hour until it can", async () => {
    const orderId = await booked(shop, 130_000);
    const { pageId } = await opened(engine, all(shop, orderId));
    const ref = refOf(pageId);
    world.customer.pays(ref, { method: "card" });
    await lookAtPage(engine, pageId);
    world.dashboard.refund(await payRef(pageId), 30_000);
    const { reading } = reader();
    // By a message, which knows only the provider's number.
    expect(await lookByRef(reading, { provider: "pretend", account }, ref)).toBe("done");
    expect(redLines(orderId)).toEqual(["not_understood"]);
    expect(await engine.doors.nextPage()).toBeNull();
    minutesPass(61);
    expect(await engine.doors.nextPage()).toBe(pageId);
    await lookAtPage(engine, pageId);
    expect(sumsOf(orderId)).toEqual([["payment", 130_000], ["refund", 30_000]]);
    minutesPass(61);
    expect(await engine.doors.nextPage()).toBeNull();
  });

  it("an unreadable answer that comes in after a newer readable one says nothing", async () => {
    const orderId = await booked(shop);
    const { pageId } = await opened(engine, wish(shop, orderId));
    const early = await engine.doors.look(pageId);
    if (!early.ok) throw new Error("no page");
    await lookAtPage(engine, pageId);
    expect(await engine.doors.notUnderstood({ pageId, askedAt: early.asked_at })).toEqual({ ok: true, first: false });
    expect(redLines(orderId)).toEqual([]);
  });

  it("a number that can't be read and is no page of ours: left alone", async () => {
    const { reading } = reader();
    const before = sqlValue("select count(*) from platform.payment_red_lines;");
    expect(await lookByRef(reading, { provider: "pretend", account }, "somebody-elses")).toBe("done");
    expect(sqlValue("select count(*) from platform.payment_red_lines;")).toBe(before);
    expect(reading.troubles).toEqual([]);
  });
});

describe("the doors", () => {
  const calls: [string, object][] = [
    ["payment_look", { p_page_id: "00000000-0000-4000-8000-000000000000" }],
    ["open_payment_page", { p_tenant_id: "00000000-0000-4000-8000-000000000000", p_order_id: "00000000-0000-4000-8000-000000000000", p_ask: {} }],
    ["payment_open_pages", { p_tenant_id: "00000000-0000-4000-8000-000000000000", p_order_id: "00000000-0000-4000-8000-000000000000" }],
    ["payment_looked", { p_page_id: "00000000-0000-4000-8000-000000000000", p_asked_at: "2026-12-01T00:00:00Z" }],
    ["payment_pages_to_look_at", {}],
    ["payment_accounts_to_ask", {}],
    ["payment_not_understood", {}],
    ["payment_changes_heard", { p_account_id: "00000000-0000-4000-8000-000000000000", p_refs: [] }],
  ];
  it.each(calls)("%s: only with the secret, and only for our server", async (fn, args) => {
    for (const secret of [null, "", "0".repeat(64)]) {
      const { error } = await callPublic(anonClient(), fn, { p_secret: secret, ...args });
      expect(error).toMatchObject({ code: "42501" });
    }
    expect((await callPublic(anonClient(), fn, { p_secret: SECRET, ...args })).error).toBeNull();
    for (const client of [shop.members.owner.db, serviceClient()])
      expect((await callPublic(client, fn, { p_secret: SECRET, ...args })).error).toMatchObject({ code: "42501" });
  });
});

describe("what the order page reads", () => {
  it("pages for who sees orders; red lines for owner and manager only; nothing for another shop", async () => {
    const orderId = await booked(shop, 130_000);
    const { pageId } = await opened(engine, all(shop, orderId));
    world.customer.pays(refOf(pageId), { method: "card", amount: 10_000 });
    await lookAtPage(engine, pageId);
    const read = async (who: TestTenant["members"]["owner"]) =>
      (await who.db.rpc("order_payment_pages" as never, { p_tenant_id: shop.id, p_order_id: orderId } as never)).data as unknown;
    const { owner, manager, staff, mechanic, driver } = shop.members;
    const pages = [{ id: pageId, kind: "payment", state: "paid", amount: 130_000, currency: "THB" }];
    for (const who of [owner, manager])
      expect(await read(who)).toMatchObject({ ok: true, pages, red_lines: [{ what: "wrong_amount", amount: 130_000 }] });
    expect(await read(staff)).toMatchObject({ ok: true, pages, red_lines: [] });
    for (const who of [mechanic, driver]) expect(await read(who)).toEqual({ ok: false, reason: "not_allowed" });
    const stranger = await createTenant("engine-stranger", THAI);
    try {
      expect(await read(stranger.members.owner)).toEqual({ ok: false, reason: "not_allowed" });
    } finally {
      await deleteTenant(stranger);
    }
  });
});

vi.setConfig({ testTimeout: 60_000 });
