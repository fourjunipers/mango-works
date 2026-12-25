/**
 * The payment engine's timer (lib/payments/work.ts) and its doors
 * (migration 20270101003950): which pages come up, two runs at once, a page
 * that hangs, what changed at the provider; and who may ask at all.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Payments } from "@mango/payments/types";
import { lookAtPage } from "@/lib/payments/look";
import { openPaymentPage } from "@/lib/payments/open";
import { runPaymentWork } from "@/lib/payments/work";
import { anonClient, createTenant, deleteTenant, serviceClient, sqlValue, type TestTenant } from "./helpers";
import { callPublic } from "./files";
import { booked, onlineHold, openAccount, redLines, SECRET, statusOf, sumsOf, withPaymentsSecret } from "./payment-books";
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
        tried_at = now()
      where tenant_id = '${shop.id}';
    update platform_private.payment_accounts set changes_until = now(), changes_asked_at = null where account = '${account}';`);
  world = newWorld();
  engine = engineOn(world);
});

const set = (pageId: string, change: string) =>
  sqlValue(`update platform_private.payment_pages set ${change} where id = '${pageId}';`);
const payRef = async (pageId: string) => (await standingOf(engine, account, refOf(pageId))).payments[0].ref;
/** When this account was last asked what changed. */
const askedAgo = (minutes: number) =>
  sqlValue(`update platform_private.payment_accounts set changes_asked_at = now() - interval '${minutes} minutes' where account = '${account}';`);
/** This page's turn has come. */
const due = (pageId: string) => set(pageId, "tried_at = null");

describe("which pages come up", () => {
  const next = async () => {
    const seen: string[] = [];
    for (let id; (id = await engine.doors.nextPage()); ) seen.push(id);
    return seen;
  };

  it("one that waits, every four minutes; a paid one no more; a held one every hour", async () => {
    const { pageId } = await opened(engine, all(shop, await booked(shop)));
    expect(await next()).toEqual([pageId]);
    expect(await next()).toEqual([]);
    set(pageId, "tried_at = now() - interval '3 minutes'");
    expect(await next()).toEqual([]);
    set(pageId, "tried_at = now() - interval '5 minutes'");
    expect(await next()).toEqual([pageId]);
    set(pageId, "kind = 'hold', state = 'held', tried_at = now() - interval '50 minutes'");
    expect(await next()).toEqual([]);
    set(pageId, "tried_at = now() - interval '61 minutes'");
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
    askedAgo(61);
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

  it("asked from ten minutes before the last time; not moved on while the provider is silent", async () => {
    const until = () => Date.parse(sqlValue(`select to_json(changes_until) #>> '{}' from platform_private.payment_accounts where account = '${account}';`));
    const before = until();
    const mine = (await engine.doors.accounts()).due.find((a) => a.account === account)!;
    expect(before - Date.parse(mine.since)).toBe(10 * 60_000);
    askedAgo(61);
    world.faults.next("changedSince", "line_cut_before");
    expect((await runPaymentWork(engine)).silent).toBeGreaterThanOrEqual(1);
    expect(until()).toBe(before);
    askedAgo(61);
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
      askedAgo(run * 5);
      due(pageId);
      await runPaymentWork(counting);
    }
    expect(asked).toEqual({ changes: 1, pages: 11 });
    world.messages.next("never");
    world.customer.pays(refOf(pageId), { method: "card" });
    expect(await lookAtPage(counting, pageId)).toMatchObject({ ok: true, state: "paid" });
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(asked.changes).toBe(1);
    askedAgo(60);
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

describe("the doors", () => {
  const calls: [string, object][] = [
    ["payment_look", { p_page_id: "00000000-0000-4000-8000-000000000000" }],
    ["open_payment_page", { p_tenant_id: "00000000-0000-4000-8000-000000000000", p_order_id: "00000000-0000-4000-8000-000000000000", p_ask: {} }],
    ["payment_looked", { p_page_id: "00000000-0000-4000-8000-000000000000", p_asked_at: "2026-12-01T00:00:00Z" }],
    ["payment_pages_to_look_at", {}],
    ["payment_accounts_to_ask", {}],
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
