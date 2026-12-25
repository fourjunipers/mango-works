/**
 * The payment engine: opening a page (lib/payments/open.ts and
 * public.open_payment_page()). How much, once, and never two at a time;
 * and a line that is cut before and after the provider acted.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lookAtPage } from "@/lib/payments/look";
import { closeOrderPages } from "@/lib/payments/close";
import { openPaymentPage } from "@/lib/payments/open";
import { createTenant, deleteTenant, sql, sqlBackground, sqlValue, type TestTenant } from "./helpers";
import { addCharge, makeOrder, money, serverPays } from "./ledger";
import { booked, holdFor, linesOf, onlineHold, openAccount, redLines, rowsOf, statusOf, sumsOf, withPaymentsSecret } from "./payment-books";
import { all, deposit, engineOn, newWorld, opened, pagesOf, refOf, standingOf, wish, type TestEngine, type World } from "./payment-engine";

const THAI = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
let shop: TestTenant;
let other: TestTenant;
let account: string;
let world: World;
let engine: TestEngine;

withPaymentsSecret();
beforeAll(async () => {
  [shop, other] = await Promise.all([createTenant("engine-open", THAI), createTenant("engine-none", THAI)]);
  account = openAccount(shop);
});
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
});
beforeEach(() => {
  world = newWorld();
  engine = engineOn(world);
});
const open = (what: Parameters<typeof openPaymentPage>[1]) => openPaymentPage(engine, what, { waitsMs: [] });

describe("how much", () => {
  it("10% of 10,500.00 is 1,050.00, for 31 minutes, on the provider's own page", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, wish(shop, orderId));
    expect(page).toMatchObject({ amount: 105000, currency: "THB" });
    expect(page.address).toContain("https://pretend.invalid/");
    const left = Date.parse(page.closesAt) - Date.now();
    expect(left).toBeGreaterThan(30 * 60_000);
    expect(left).toBeLessThanOrEqual(31 * 60_000);
    expect(pagesOf(orderId)).toMatchObject([{ id: page.pageId, amount: 105000, state: "awaiting_customer" }]);
  });

  it("the share is of the order's price, less what is paid, never more than is open", async () => {
    const orderId = await booked(shop, 130000);
    expect((await opened(engine, wish(shop, orderId))).amount).toBe(13000);
    await serverPays(shop, orderId, 13000);
    // 10% is paid; half is 650.00, so 520.00 are left of it.
    expect(await open(wish(shop, orderId))).toEqual({ ok: false, reason: "nothing_to_pay" });
    expect((await opened(engine, wish(shop, orderId, { share_bp: 5000 } as never))).amount).toBe(52000);
    expect((await opened(engine, all(shop, orderId))).amount).toBe(117000);
  });

  it("the share is of everything on the order, without the deposit: Click 1,300, cover 100, delivery 200: 160", async () => {
    const orderId = await makeOrder(shop);
    await addCharge(shop, orderId, { total: 130_000, deposit: 500_000 });
    await addCharge(shop, orderId, { kind: "addition", total: 10_000 });
    await addCharge(shop, orderId, { kind: "addition", total: 20_000 });
    expect((await opened(engine, wish(shop, orderId))).amount).toBe(16_000);
  });

  it("in whole baht, half a baht up: 10% of 1,555 is 156, of 1,554 is 155; then less what is paid", async () => {
    const orderId = await booked(shop, 155_500);
    expect((await opened(engine, wish(shop, orderId))).amount).toBe(15_600);
    expect((await opened(engine, wish(shop, await booked(shop, 155_400)))).amount).toBe(15_500);
    await serverPays(shop, orderId, 5_050);
    expect((await opened(engine, wish(shop, orderId))).amount).toBe(10_550);
  });

  it("rounded up, but never more than is open: 100% of 1,300.50 is 1,300.50", async () => {
    const orderId = await booked(shop, 130_050);
    expect((await opened(engine, wish(shop, orderId, { share_bp: 10_000 } as never))).amount).toBe(130_050);
  });

  it("a currency without small units: 10% of 1,555 yen is 156", async () => {
    const japan = await createTenant("engine-jpy", { country: "JP", currency: "JPY", locale: "ja-JP", timezone: "Asia/Tokyo" });
    try {
      openAccount(japan);
      const page = await opened(engine, wish(japan, await booked(japan, 1_555), { methods: ["card"] }));
      expect([page.amount, page.currency]).toEqual([156, "JPY"]);
    } finally {
      await deleteTenant(japan);
    }
  });

  it("the deposit is what is asked, less what is held", async () => {
    const orderId = await makeOrder(shop);
    await addCharge(shop, orderId, { total: 1_050_000, deposit: 500_000 });
    const page = await opened(engine, deposit(shop, orderId));
    expect(page.amount).toBe(500_000);
    world.customer.pays(refOf(page.pageId), { method: "card" });
    expect(await lookAtPage(engine, page.pageId)).toMatchObject({ ok: true, state: "held" });
    expect(sumsOf(orderId)).toEqual([["deposit_hold", 500_000]]);
    expect(await open(deposit(shop, orderId))).toEqual({ ok: false, reason: "nothing_to_pay" });
  });

  it("not for another shop's order, a closed one, or a shop with no account; nor to an address elsewhere", async () => {
    const orderId = await booked(shop);
    expect(await open({ ...all(shop, orderId), tenantId: other.id })).toEqual({ ok: false, reason: "not_found" });
    expect(await open(all(shop, randomUUID()))).toEqual({ ok: false, reason: "not_found" });
    expect(await open(all(shop, await makeOrder(shop, "canceled")))).toEqual({ ok: false, reason: "order_closed" });
    expect(await open(all(other, await booked(other)))).toEqual({ ok: false, reason: "no_account" });
    for (const path of ["https://evil.example", "//evil.example", "/\\evil.example", ""])
      expect(await open({ ...all(shop, orderId), returnPath: path })).toEqual({ ok: false, reason: "bad_input" });
    expect(pagesOf(orderId)).toEqual([]);
  });
});

describe("a held bike", () => {
  it("a hold of 40 minutes is too short for a page of 31, and stays as it is; 42 is enough", async () => {
    const { orderId } = await onlineHold(shop);
    holdFor(orderId, 40);
    const ends = () => sqlValue(`select hold_expires_at from platform.orders where id = '${orderId}';`);
    const before = ends();
    expect(await open(wish(shop, orderId))).toEqual({ ok: false, reason: "hold_too_short" });
    expect(ends()).toBe(before);
    expect(pagesOf(orderId)).toEqual([]);
    holdFor(orderId, 42);
    expect((await opened(engine, wish(shop, orderId))).amount).toBe(105000);
  });

  it("late in the hold the page that is open is still the same, and is not closed for one that can't be opened", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, wish(shop, orderId));
    holdFor(orderId, 20);
    expect((await opened(engine, wish(shop, orderId))).pageId).toBe(page.pageId);
    expect(await open(all(shop, orderId))).toEqual({ ok: false, reason: "hold_too_short" });
    expect((await standingOf(engine, account, refOf(page.pageId))).state).toBe("awaiting_customer");
  });
});

describe("once, and never two at a time (row 1)", () => {
  it("two tabs, two phones, the same moment: one page of 1,050.00; paid once", async () => {
    const { orderId } = await onlineHold(shop);
    const tabs = await Promise.all(
      Array.from({ length: 4 }, () => openPaymentPage(engine, wish(shop, orderId), { waitsMs: [50, 200] })),
    );
    for (const tab of tabs) expect(tab).toEqual(tabs[0]);
    expect(tabs[0].ok).toBe(true);
    expect(pagesOf(orderId)).toHaveLength(1);
    const { pageId } = tabs[0] as { pageId: string };
    world.customer.pays(refOf(pageId), { method: "promptpay" });
    await Promise.all(Array.from({ length: 4 }, () => lookAtPage(engine, pageId)));
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(statusOf(orderId)).toBe("booked");
    expect(redLines(orderId)).toEqual([]);
  });

  it("the second press while the first is on its way waits for it, and gets the same page", async () => {
    const { orderId } = await onlineHold(shop);
    world.faults.next("openPage", { whileOnItsWay: () => new Promise((done) => setTimeout(done, 150)) });
    const first = openPaymentPage(engine, wish(shop, orderId), { waitsMs: [] });
    await expect.poll(() => pagesOf(orderId).length).toBe(1);
    const second = await openPaymentPage(engine, wish(shop, orderId), { waitsMs: [100, 300] });
    expect(second).toEqual(await first);
    expect(second.ok).toBe(true);
  });

  it("the provider takes 10,500.00 twice: both are written, the second is credit, one red line", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, all(shop, orderId));
    const ref = refOf(page.pageId);
    world.customer.pays(ref, { method: "promptpay" });
    world.customer.pays(ref, { method: "promptpay", allTheSame: true });
    await lookAtPage(engine, page.pageId);
    await lookAtPage(engine, page.pageId);
    expect(sumsOf(orderId)).toEqual([["payment", 1_050_000], ["payment", 1_050_000]]);
    expect(redLines(orderId)).toEqual(["paid_twice"]);
    expect(await money(shop, orderId)).toMatchObject({ paid: 2_100_000, credit: 1_050_000, open: 0 });
  });

  it("the price changed: the page over 1,050.00 is closed first, then one over 1,071.00 opens", async () => {
    const { orderId } = await onlineHold(shop);
    const old = await opened(engine, wish(shop, orderId));
    await addCharge(shop, orderId, { total: 21_000 });
    const next = await opened(engine, wish(shop, orderId));
    expect(next.amount).toBe(107_100);
    expect(next.pageId).not.toBe(old.pageId);
    expect((await standingOf(engine, account, refOf(old.pageId))).state).toBe("canceled");
    expect(pagesOf(orderId).map((p) => p.state)).toEqual(["canceled", "awaiting_customer"]);
  });

  it("another kind closes the first page too", async () => {
    const orderId = await makeOrder(shop);
    await addCharge(shop, orderId, { total: 1_050_000, deposit: 500_000 });
    await opened(engine, deposit(shop, orderId));
    await opened(engine, all(shop, orderId));
    expect(pagesOf(orderId).map((p) => [p.kind, p.state])).toEqual([
      ["hold", "canceled"],
      ["payment", "awaiting_customer"],
    ]);
  });

  it("paid in the moment it is closed: look, no second page, and the 1,050.00 are in the books", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, wish(shop, orderId));
    await addCharge(shop, orderId, { total: 21_000 });
    const ref = refOf(page.pageId);
    world.faults.next("closePage", { meanwhile: () => world.customer.pays(ref, { method: "card" }) });
    expect(await open(wish(shop, orderId))).toEqual({ ok: false, reason: "already_paid", pageId: page.pageId });
    expect(pagesOf(orderId)).toHaveLength(1);
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(statusOf(orderId)).toBe("booked");
  });

  it("paid, and pressed again before we heard of it: already paid; after it nothing is left to pay", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, wish(shop, orderId));
    world.customer.pays(refOf(page.pageId), { method: "card" });
    expect(await open(wish(shop, orderId))).toEqual({ ok: false, reason: "already_paid", pageId: page.pageId });
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(await open(wish(shop, orderId))).toEqual({ ok: false, reason: "nothing_to_pay" });
  });

  it("the bank is at it: no other page, whatever is asked for", async () => {
    const orderId = await booked(shop, 130000);
    const page = await opened(engine, wish(shop, orderId));
    world.customer.paysSlowly(refOf(page.pageId), "promptpay");
    const busy = { ok: false, reason: "being_paid", pageId: page.pageId };
    expect(await open(wish(shop, orderId))).toEqual(busy);
    expect(await open(all(shop, orderId))).toEqual(busy);
    expect(pagesOf(orderId)).toHaveLength(1);
  });

  it("paid in cash meanwhile: the page is closed, and nothing is left to pay", async () => {
    const orderId = await booked(shop, 130000);
    const page = await opened(engine, all(shop, orderId));
    await serverPays(shop, orderId, 130000);
    expect(await open(all(shop, orderId))).toEqual({ ok: false, reason: "nothing_to_pay" });
    expect((await standingOf(engine, account, refOf(page.pageId))).state).toBe("canceled");
  });

  it("a page that closed by itself makes room for a new one", async () => {
    const orderId = await booked(shop, 130000);
    const page = await opened(engine, all(shop, orderId));
    await world.paymentsFor({ provider: "pretend", account }).closePage(refOf(page.pageId));
    const next = await opened(engine, all(shop, orderId));
    expect(next.pageId).not.toBe(page.pageId);
  });
});

describe("close this order's open pages", () => {
  const close = (orderId: string, tenant = shop) => closeOrderPages(engine, { tenantId: tenant.id, orderId });

  it("the page is closed at the provider and nobody can pay there; nothing open: nothing to do", async () => {
    const orderId = await booked(shop, 130_000);
    expect(await close(orderId)).toEqual({ ok: true, closed: 0 });
    const page = await opened(engine, all(shop, orderId));
    expect(await close(orderId, other)).toEqual({ ok: true, closed: 0 });
    expect(await close(orderId)).toEqual({ ok: true, closed: 1 });
    expect((await standingOf(engine, account, refOf(page.pageId))).state).toBe("canceled");
    expect(pagesOf(orderId).map((p) => p.state)).toEqual(["canceled"]);
    expect(await close(orderId)).toEqual({ ok: true, closed: 0 });
  });

  it("paid in that moment: it says so, and the 1,300 are in the books", async () => {
    const orderId = await booked(shop, 130_000);
    const page = await opened(engine, all(shop, orderId));
    world.customer.pays(refOf(page.pageId), { method: "card" });
    expect(await close(orderId)).toEqual({ ok: false, reason: "already_paid", pageId: page.pageId });
    expect(sumsOf(orderId)).toEqual([["payment", 130_000]]);
  });

  it("the bank is at it: being paid, and still open", async () => {
    const orderId = await booked(shop, 130_000);
    const page = await opened(engine, all(shop, orderId));
    world.customer.paysSlowly(refOf(page.pageId), "promptpay");
    expect(await close(orderId)).toEqual({ ok: false, reason: "being_paid", pageId: page.pageId });
  });

  it("no answer: we don't know, and say so; asked again: closed", async () => {
    const orderId = await booked(shop, 130_000);
    const page = await opened(engine, all(shop, orderId));
    world.faults.next("closePage", "line_cut_before");
    expect(await close(orderId)).toEqual({ ok: false, reason: "no_answer", pageId: page.pageId });
    expect(await close(orderId)).toEqual({ ok: true, closed: 1 });
  });

  it.each([false, true])("a page whose answer was lost (paid: %s)", async (paid) => {
    const orderId = await booked(shop, 130_000);
    world.faults.next("openPage", "line_cut_after");
    await open(all(shop, orderId));
    const [{ id }] = pagesOf(orderId);
    if (paid) {
      // The customer had it all the same: the same key opens the same page.
      const row = await engine.doors.look(id);
      if (!row.ok) throw new Error("no page");
      const same = await world.paymentsFor({ provider: "pretend", account }).openPage({
        key: id, reference: id, kind: row.kind, amount: row.amount, currency: row.currency, closesAt: row.closes_at,
        methods: row.sent!.methods, title: row.sent!.title, returnTo: row.sent!.return_to, backTo: row.sent!.back_to,
        locale: row.sent!.locale,
      });
      if (!same.ok) throw new Error(same.code);
      world.customer.pays(same.standing.ref, { method: "card" });
    }
    expect(await close(orderId)).toEqual(paid ? { ok: false, reason: "already_paid", pageId: id } : { ok: true, closed: 1 });
    expect(sumsOf(orderId)).toEqual(paid ? [["payment", 130_000]] : []);
  });

  it("a hold that is held is no open page: it stays", async () => {
    const orderId = await makeOrder(shop);
    await addCharge(shop, orderId, { total: 1_050_000, deposit: 500_000 });
    const page = await opened(engine, deposit(shop, orderId));
    world.customer.pays(refOf(page.pageId), { method: "card" });
    await lookAtPage(engine, page.pageId);
    expect(await close(orderId)).toEqual({ ok: true, closed: 0 });
    expect(pagesOf(orderId).map((p) => p.state)).toEqual(["held"]);
  });
});

describe("the counter and the page both paid", () => {
  /** The page is open, `counter` is noted at the counter, then the customer pays online. */
  async function both(total: number, wishFor: "all" | "share", counter: number, more: Record<string, unknown> = {}) {
    const orderId = await booked(shop, total);
    const page = await opened(engine, wishFor === "all" ? all(shop, orderId) : wish(shop, orderId));
    if (counter) await serverPays(shop, orderId, counter, more);
    world.customer.pays(refOf(page.pageId), { method: "card" });
    await lookAtPage(engine, page.pageId);
    return { orderId, page };
  }
  const lines = (orderId: string) => linesOf(orderId).map(({ what, amount }) => [what, amount]);

  it("1,300 in cash and 1,300 online: credit, and paid twice", async () => {
    const { orderId, page } = await both(130_000, "all", 130_000, { method: "cash" });
    expect((await money(shop, orderId)).credit).toBe(130_000);
    expect(lines(orderId)).toEqual([["paid_twice", 130_000]]);
    await lookAtPage(engine, page.pageId);
    expect(lines(orderId)).toEqual([["paid_twice", 130_000]]);
  });

  it("500 in cash, then 1,300 online: 500 too much", async () => {
    expect(lines((await both(130_000, "all", 50_000)).orderId)).toEqual([["paid_twice", 50_000]]);
  });

  it("the booking money of 130 at the counter and online: paid twice, though 1,040 are open", async () => {
    const { orderId } = await both(130_000, "share", 13_000);
    expect((await money(shop, orderId)).open).toBe(104_000);
    expect(lines(orderId)).toEqual([["paid_twice", 13_000]]);
  });

  it("130 online and the other 1,170 at the counter: right, no line", async () => {
    const { orderId } = await both(130_000, "share", 117_000);
    expect([(await money(shop, orderId)).open, lines(orderId)]).toEqual([0, []]);
  });

  it("noted before the page was opened: the page asked for the rest, no line", async () => {
    const orderId = await booked(shop, 130_000);
    await serverPays(shop, orderId, 65_000);
    const page = await opened(engine, all(shop, orderId));
    world.customer.pays(refOf(page.pageId), { method: "card" });
    await lookAtPage(engine, page.pageId);
    expect(lines(orderId)).toEqual([]);
  });
});

describe("the shop's account while something is open there", () => {
  const change = (tenant: TestTenant) =>
    sql(`select platform_private.set_payment_account('${tenant.id}', 'pretend', '${randomUUID()}', false);`).failed;
  const end = (name: string) =>
    sql(`update platform_private.payment_accounts set ended_at = now() where account = '${name}';`).failed;

  it("is not ended or changed: a page open, lost, being paid, or a hold held; afterwards it is", async () => {
    const lone = await createTenant("engine-account", THAI);
    try {
      const name = openAccount(lone);
      const orderId = await booked(lone, 130_000);
      const page = await opened(engineOn(world), all(lone, orderId));
      const state = (to: string) =>
        sqlValue(`update platform_private.payment_pages set ${to} where id = '${page.pageId}';`);
      for (const to of [
        "state = 'awaiting_customer'",
        "state = 'processing'",
        "kind = 'hold', state = 'held'",
        "kind = 'payment', state = null, asked_at = null, provider_ref = null",
      ]) {
        state(to);
        expect(change(lone), to).toContain("payment_account_in_use");
        expect(end(name), to).toContain("payment_account_in_use");
      }
      expect(sql(`update platform_private.payment_accounts set account = 'another' where account = '${name}';`).failed).toContain(
        "payment_account_in_use",
      );
      // The same account again changes nothing, and is allowed.
      expect(sql(`select platform_private.set_payment_account('${lone.id}', 'pretend', '${name}', false);`).failed).toBe("");
      state("state = 'expired', asked_at = now(), provider_ref = 'x'");
      expect(change(lone)).toBe("");
    } finally {
      await deleteTenant(lone);
    }
  });

  it("a page opened in the same moment: one waits for the other, never both", async () => {
    const lone = await createTenant("engine-account-race", THAI);
    try {
      const name = openAccount(lone);
      const orderId = await booked(lone, 130_000);
      const ending = sqlBackground(
        `begin; update platform_private.payment_accounts set ended_at = now() where account = '${name}'; select pg_sleep(1.5); commit;`,
      );
      await new Promise((go) => setTimeout(go, 600));
      expect(await open(all(lone, orderId))).toEqual({ ok: false, reason: "no_account" });
      await ending;
      expect(pagesOf(orderId)).toEqual([]);
    } finally {
      await deleteTenant(lone);
    }
  });
});

describe("the line is cut (row 4)", () => {
  it.each(["line_cut_before", "line_cut_after", "error_before", "error_after"] as const)(
    "opening, %s: 'we don't know yet'; pressed again: the same key, one page, 1,050.00 once",
    async (fault) => {
      const { orderId } = await onlineHold(shop);
      world.faults.next("openPage", fault);
      const first = await open(wish(shop, orderId));
      expect(first).toMatchObject({ ok: false, reason: "no_answer" });
      const page = await opened(engine, wish(shop, orderId, { title: "Other words", locale: "en" }));
      expect(page.pageId).toBe((first as { pageId: string }).pageId);
      expect(pagesOf(orderId)).toHaveLength(1);
      world.customer.pays(refOf(page.pageId), { method: "card" });
      await lookAtPage(engine, page.pageId);
      expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
      expect(engine.troubles).toEqual([]);
    },
  );

  it.each(["line_cut_before", "line_cut_after"] as const)(
    "closing, %s: nothing new is opened until we know",
    async (fault) => {
      const orderId = await booked(shop, 130000);
      const page = await opened(engine, wish(shop, orderId));
      world.faults.next("closePage", fault);
      expect(await open(all(shop, orderId))).toEqual({ ok: false, reason: "no_answer", pageId: page.pageId });
      expect(pagesOf(orderId)).toHaveLength(1);
      expect((await opened(engine, all(shop, orderId))).amount).toBe(130000);
      expect(pagesOf(orderId).map((p) => p.state)).toEqual(["canceled", "awaiting_customer"]);
    },
  );

  it("asking, cut: nothing is written; asked again: paid", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await opened(engine, wish(shop, orderId));
    world.customer.pays(refOf(page.pageId), { method: "card" });
    world.faults.next("standing", "line_cut_before");
    expect(await lookAtPage(engine, page.pageId)).toMatchObject({ ok: false, reason: "no_answer" });
    expect([rowsOf(orderId), statusOf(orderId)]).toEqual([[], "new"]);
    expect(await lookAtPage(engine, page.pageId)).toMatchObject({ ok: true, state: "paid", orderStatus: "booked" });
  });

  it("a lost page too old to be opened any more was never opened: a new one, with a new key", async () => {
    const orderId = await booked(shop, 130000);
    world.faults.next("openPage", "line_cut_before");
    await open(all(shop, orderId));
    sqlValue(`update platform_private.payment_pages set closes_at = now() + interval '26 minutes' where order_id = '${orderId}';`);
    const page = await opened(engine, all(shop, orderId));
    const rows = pagesOf(orderId);
    expect(rows).toHaveLength(2);
    expect(rows[0].never_opened_at).not.toBeNull();
    expect(rows[1]).toMatchObject({ id: page.pageId, state: "awaiting_customer" });
  });

  it("a real no: reported, and the next press has a new key", async () => {
    const orderId = await booked(shop, 130000);
    world.faults.next("openPage", { refuse: "not_allowed" });
    expect(await open(all(shop, orderId))).toMatchObject({ ok: false, reason: "failed" });
    expect(engine.troubles).toEqual(["page_refused:not_allowed"]);
    await opened(engine, all(shop, orderId));
    expect(pagesOf(orderId).map((p) => [p.state, p.never_opened_at !== null])).toEqual([
      [null, true],
      ["awaiting_customer", false],
    ]);
  });
});
