/**
 * Payment books, the routine for payments (migration 20270101003760;
 * card-payments.md §7, payments-states.md §3 and §4): whatever the provider
 * says, however often and in whatever order, the ledger ends the same.
 * Amounts in satang: 105000 is 1,050.00 baht.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compare, type Standing } from "@mango/payments";
import { answerOf, call } from "./files";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { addCharge, money } from "./ledger";
import { cancel } from "./order-status";
import {
  at,
  booked,
  held,
  holdEnded,
  level,
  linesOf,
  onlineHold,
  openAccount,
  orders,
  type Page,
  pageOf,
  paid,
  picture,
  pretend,
  redLines,
  rowsOf,
  standing,
  startPage,
  statusOf,
  sumsOf,
  withPaymentsSecret,
} from "./payment-books";

const THAI = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
let shop: TestTenant;
let other: TestTenant;
let account: string;
let otherAccount: string;

withPaymentsSecret();
beforeAll(async () => {
  [shop, other] = await Promise.all([
    createTenant("books-pay", THAI),
    createTenant("books-pay-other", THAI),
  ]);
  account = openAccount(shop);
  otherAccount = openAccount(other);
});
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
});

const pageFor = async (total = 1_050_000, amount = 105000) => startPage(shop, await booked(shop, total), { amount });
const stateOf = (page: Page) =>
  sqlValue(`select state from platform_private.payment_pages where id = '${page.page_id}';`);

describe("paid", () => {
  it("once: 1,050.00 is written, with the provider's number and time", async () => {
    const page = await pageFor();
    const payment = paid(105000, { method: "promptpay", paidAt: at(-7) });
    const answer = await level(page, standing(page, { payments: [payment] }));
    expect(answer).toMatchObject({ ok: true, state: "paid", wrong: [], order_status: "booked" });
    expect(rowsOf(page.order_id)).toEqual([["payment", 105000, payment.ref, "promptpay", "provider"]]);
    const [row] = JSON.parse(
      sqlValue(`select jsonb_agg(to_jsonb(p)) from platform.payments p where p.order_id = '${page.order_id}';`),
    );
    expect(Date.parse(row.received_at)).toBe(Date.parse(payment.paidAt));
    expect(row).toMatchObject({ provider: "pretend", recorded_by: null });
    expect(await money(shop, page.order_id)).toMatchObject({ paid: 105000, balance: 945000, credit: 0 });
    expect(redLines(page.order_id)).toEqual([]);
  });

  it("the same answer ten times: one row", async () => {
    const page = await pageFor();
    const answer = standing(page, { payments: [paid(105000)] });
    await level(page, answer);
    const first = await picture(shop, page.order_id);
    for (let i = 0; i < 9; i++) await level(page, answer);
    expect(await picture(shop, page.order_id)).toEqual(first);
  });

  it("not paid yet, refused, closed: the state only", async () => {
    const page = await pageFor();
    for (const state of ["awaiting_customer", "processing", "failed", "canceled", "expired"]) {
      await level(page, standing(page, { state }));
      expect(stateOf(page)).toBe(state);
    }
    expect(rowsOf(page.order_id)).toEqual([]);
    expect(redLines(page.order_id)).toEqual([]);
  });

  it.each(["canceled", "expired", "failed"])("%s, and paid after all: written", async (state) => {
    const page = await pageFor();
    await level(page, standing(page, { state }));
    await level(page, standing(page, { payments: [paid(105000)] }));
    expect(sumsOf(page.order_id)).toEqual([["payment", 105000]]);
    expect(stateOf(page)).toBe("paid");
  });

  it("an answer asked for earlier than the one written is dropped", async () => {
    const page = await pageFor();
    const early = page.asked_at;
    const answer = standing(page, { payments: [paid(105000)] });
    await level(page, answer);
    const before = await picture(shop, page.order_id);
    const late = await level(page, standing(page, { state: "expired" }), early);
    expect(late).toMatchObject({ ok: true, dropped: true, state: "paid" });
    // Dropped whole: money in it too, for the newer answer had it.
    await level(page, standing(page, { payments: [...answer.payments, paid(1)] }), early);
    expect((await picture(shop, page.order_id)).rows).toEqual(before.rows);
    expect(stateOf(page)).toBe("paid");
  });

  it("twice: 1,050.00 and 1,050.00, the second is credit and a red line", async () => {
    const page = await pageFor(105000);
    const [first, second] = [paid(105000, { paidAt: at(-9) }), paid(105000, { paidAt: at(-2) })];
    await level(page, standing(page, { payments: [second, first] }));
    expect(sumsOf(page.order_id)).toEqual([["payment", 105000], ["payment", 105000]]);
    expect(linesOf(page.order_id)).toEqual([
      { what: "paid_twice", ref: second.ref, amount: 105000, settled: false },
    ]);
    expect(await money(shop, page.order_id)).toMatchObject({ open: 0, credit: 105000, balance: -105000 });
  });

  it("every order of the answers, each twice, ends with the same books", async () => {
    const [first, second] = [paid(105000, { paidAt: at(-9) }), paid(105000, { paidAt: at(-2) })];
    const pictures = [];
    for (const order of orders([0, 1, 2, 3])) {
      const page = await pageFor(105000);
      const own = (p: typeof first) => ({ ...p, ref: `${p.ref}-${page.page_id}` });
      const [a, b] = [own(first), own(second)];
      const answers = [
        standing(page),
        standing(page, { state: "expired" }),
        standing(page, { payments: [a] }),
        standing(page, { payments: [a, b] }),
      ];
      // Asked for in the order things happened, heard in every order.
      const asked: string[] = [];
      for (let i = 0; i < 4; i++) asked.push((await pageOf(page.page_id)).asked_at);
      for (const i of order) {
        await level(page, answers[i], asked[i]);
        await level(page, answers[i], asked[i]);
      }
      const seen = await picture(shop, page.order_id);
      pictures.push(JSON.parse(JSON.stringify(seen).replaceAll(`-${page.page_id}`, "")));
    }
    expect(pictures).toHaveLength(24);
    for (const seen of pictures) expect(seen).toEqual(pictures[0]);
    expect(pictures[0]).toMatchObject({ broken: [], money: { credit: 105000 } });
  }, 120_000);
});

describe("paid twice over two pages of one order", () => {
  /** Two pages, the second opened before anything was paid. */
  const twoPages = async (total = 105000) => {
    const one = await pageFor(total);
    await level(one, standing(one, { state: "expired" }));
    return [one, await startPage(shop, one.order_id)];
  };

  it("the first expires, 1,050.00 on the second, and the first is paid after all: credit, a red line", async () => {
    const [one, two] = await twoPages();
    const [late, early] = [paid(105000, { paidAt: at(-2) }), paid(105000, { paidAt: at(-9) })];
    await level(two, standing(two, { payments: [early] }));
    expect(redLines(one.order_id)).toEqual([]);
    for (let i = 0; i < 3; i++) await level(one, standing(one, { payments: [late] }));
    expect(sumsOf(one.order_id)).toEqual([["payment", 105000], ["payment", 105000]]);
    expect(linesOf(one.order_id)).toEqual([
      { what: "paid_twice", ref: late.ref, amount: 105000, settled: false },
    ]);
    expect(await money(shop, one.order_id)).toMatchObject({ open: 0, credit: 105000, balance: -105000 });
  });

  it("whichever page is heard first, the line is about the later payment", async () => {
    for (const firstHeard of [0, 1]) {
      const pages = await twoPages();
      const payments = [paid(105000, { paidAt: at(-2) }), paid(105000, { paidAt: at(-9) })];
      for (const i of [firstHeard, 1 - firstHeard, firstHeard])
        await level(pages[i], standing(pages[i], { payments: [payments[i]] }));
      expect(linesOf(pages[0].order_id)).toEqual([
        { what: "paid_twice", ref: payments[0].ref, amount: 105000, settled: false },
      ]);
    }
  });

  it("three pages, all paid: two lines", async () => {
    const [one, two] = await twoPages();
    const three = await startPage(shop, one.order_id);
    const said = [one, two, three].map((page, i) => ({ page, payment: paid(105000, { paidAt: at(-9 + i) }) }));
    for (const { page, payment } of said) await level(page, standing(page, { payments: [payment] }));
    expect(linesOf(one.order_id).map((l) => [l.what, l.ref])).toEqual(
      [said[1].payment.ref, said[2].payment.ref].sort().map((ref) => ["paid_twice", ref]),
    );
  });

  it("the booking money, then a page for the rest: no red line, on any later answer", async () => {
    const one = await pageFor(1_050_000);
    const first = standing(one, { payments: [paid(105000, { paidAt: at(-9) })] });
    await level(one, first);
    const two = await startPage(shop, one.order_id, { amount: 945000 });
    await level(two, standing(two, { payments: [paid(945000)] }));
    await level(one, first);
    expect(await money(shop, one.order_id)).toMatchObject({ balance: 0, credit: 0 });
    expect(redLines(one.order_id)).toEqual([]);
  });

  it("paid before the second page was opened, but heard only after: a red line", async () => {
    const one = await pageFor(105000);
    const payment = paid(105000, { paidAt: at(-9) });
    const two = await startPage(shop, one.order_id);
    await level(one, standing(one, { payments: [payment] }));
    await level(two, standing(two, { payments: [paid(105000)] }));
    expect(redLines(one.order_id)).toEqual(["paid_twice"]);
  });
});

describe("another amount", () => {
  it("the page asked 130, the order changed meanwhile, 130 arrives: no red line", async () => {
    const page = await pageFor(130000, 13000);
    await addCharge(shop, page.order_id, { total: 26000 });
    expect((await level(page, standing(page, { payments: [paid(13000)] }))).wrong).toEqual([]);
    expect(sumsOf(page.order_id)).toEqual([["payment", 13000]]);
    expect(redLines(page.order_id)).toEqual([]);
  });

  it("100 arrives where the page asked 130: 100 is written, red line", async () => {
    const page = await pageFor(130000, 13000);
    const answer = await level(page, standing(page, { payments: [paid(10000)] }));
    expect(answer).toMatchObject({ ok: true, wrong: ["wrong_amount"] });
    expect(sumsOf(page.order_id)).toEqual([["payment", 10000]]);
    expect(redLines(page.order_id)).toEqual(["wrong_amount"]);
  });
});

describe("what isn't ours is not written, and is a red line", () => {
  const cases: [string, (page: Page) => Record<string, unknown>][] = [
    ["wrong_account", () => ({ account: otherAccount })],
    ["wrong_reference", () => ({ reference: randomUUID() })],
    ["wrong_site", () => ({ live: true })],
    ["wrong_kind", () => ({ kind: "hold", hold: held(105000), payments: [] })],
    ["wrong_currency", () => ({ payments: [paid(105000, { currency: "USD" })] })],
  ];
  it.each(cases)("%s", async (what, change) => {
    const page = await pageFor();
    const answer = await level(page, standing(page, { payments: [paid(105000)], ...change(page) }));
    expect(answer).toMatchObject({ ok: true, written: false, wrong: [what] });
    expect(rowsOf(page.order_id)).toEqual([]);
    expect(linesOf(page.order_id)).toEqual([{ what, ref: "", amount: 105000, settled: false }]);
    expect(stateOf(page)).toBe("");
    // The honest answer afterwards is written.
    await level(page, standing(page, { payments: [paid(105000)] }));
    expect(sumsOf(page.order_id)).toEqual([["payment", 105000]]);
  });

  it("the line says what our page asked for, never a foreign amount as baht", async () => {
    const page = await pageFor();
    await level(page, standing(page, { asked: { amount: 3300, currency: "USD" } }));
    expect(linesOf(page.order_id).map((l) => [l.what, l.amount])).toEqual([
      ["wrong_amount", 105000],
      ["wrong_currency", 105000],
    ]);
  });

  it("another shop's page: its answer for our row changes neither shop", async () => {
    const mine = await pageFor();
    const theirs = await startPage(other, await booked(other));
    const answer = await level(mine, standing(theirs, { payments: [paid(105000)] }));
    expect(answer).toMatchObject({ written: false, wrong: ["wrong_account", "wrong_reference"] });
    expect(rowsOf(mine.order_id)).toEqual([]);
    expect(rowsOf(theirs.order_id)).toEqual([]);
    expect(redLines(theirs.order_id)).toEqual([]);
  });

  it("the same judgement as the package's compare(), over every mix of faults", async () => {
    const page = await pageFor();
    const faults: ((s: Standing) => Standing)[] = [
      (s) => ({ ...s, account: "acct_x" }),
      (s) => ({ ...s, reference: "other" }),
      (s) => ({ ...s, live: true }),
      (s) => ({ ...s, asked: { ...s.asked, currency: "USD" } }),
      (s) => ({ ...s, payments: s.payments.map((p) => ({ ...p, currency: "USD" })) }),
      (s) => ({ ...s, asked: { ...s.asked, amount: 1 } }),
      (s) => ({ ...s, payments: s.payments.map((p) => ({ ...p, amount: 7 })) }),
    ];
    const good = standing(page, { payments: [paid(105000)] });
    const mixes = Array.from({ length: 2 ** faults.length }, (_, mix) =>
      faults.reduce((s, fault, i) => (mix & (1 << i) ? fault(s) : s), good),
    );
    const values = mixes
      .map((s, i) => `(${i}, '${JSON.stringify(s).replaceAll("'", "''")}'::jsonb)`)
      .join(",");
    const said = JSON.parse(
      sqlValue(`select jsonb_agg(to_jsonb(platform_private.compare_standing('${page.page_id}', v.s)) order by v.i)
        from (values ${values}) v(i, s);`),
    );
    const expected = { ...page, reference: page.page_id } as never;
    expect(said).toEqual(mixes.map((s) => compare(s, expected).wrong));
  });
});

describe("a held online order: confirming and paying are one step", () => {
  it("confirmed, then paid", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    const answer = await level(page, standing(page, { payments: [paid(105000)] }));
    expect(answer).toMatchObject({ ok: true, order_status: "booked" });
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(redLines(orderId)).toEqual([]);
    expect(await money(shop, orderId)).toMatchObject({ balance: 945000, credit: 0 });
    expect(
      sqlValue(`select string_agg(distinct state::text, ',') from platform.reservations where booking_id = '${orderId}';`),
    ).toBe("reserved");
  });

  it("the payment can't be written: the order isn't confirmed either", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    const payment = paid(105000);
    // The ledger refuses rows of this one order, for as long as the test runs.
    sqlValue(`create function platform_private.test_refuse() returns trigger language plpgsql as
      $$ begin if new.order_id = '${orderId}' then raise exception 'test_refused'; end if; return new; end $$;
      create trigger test_refuse before insert on platform.payments
      for each row execute function platform_private.test_refuse();`);
    try {
      await expect(level(page, standing(page, { payments: [payment] }))).rejects.toThrow("test_refused");
      expect(statusOf(orderId)).toBe("new");
      expect(rowsOf(orderId)).toEqual([]);
      expect(stateOf(page)).toBe("");
    } finally {
      sqlValue(`drop trigger test_refuse on platform.payments; drop function platform_private.test_refuse();`);
    }
    await level(page, standing(page, { payments: [payment] }));
    expect(statusOf(orderId)).toBe("booked");
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
  });

  it("100 arrives where the page asked 130: written, confirmed all the same, red line", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId, { amount: 13000 });
    await level(page, standing(page, { payments: [paid(10000)] }));
    expect(statusOf(orderId)).toBe("booked");
    expect(sumsOf(orderId)).toEqual([["payment", 10000]]);
    expect(redLines(orderId)).toEqual(["wrong_amount"]);
  });

  it("not paid: the order stays held", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    await level(page, standing(page, { state: "processing" }));
    expect(statusOf(orderId)).toBe("new");
  });

  it("an answer that isn't ours confirms nothing", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    await level(page, standing(page, { payments: [paid(105000)], live: true }));
    expect(statusOf(orderId)).toBe("new");
  });

  it("the hold ended before the payment: credit, the order stays canceled, red line", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    holdEnded(orderId, 5);
    const payment = paid(105000, { paidAt: at(-2) });
    const answer = await level(page, standing(page, { payments: [payment] }));
    expect(answer).toMatchObject({ ok: true, order_status: "canceled" });
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(await money(shop, orderId)).toMatchObject({ open: 0, credit: 105000, balance: -105000 });
    expect(linesOf(orderId)).toEqual([
      { what: "paid_too_late", ref: payment.ref, amount: 105000, settled: false },
    ]);
  });

  it("paid in time, heard too late: credit, and a red line of its own", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    holdEnded(orderId, 2);
    await level(page, standing(page, { payments: [paid(105000, { paidAt: at(-9) })] }));
    expect(statusOf(orderId)).toBe("canceled");
    expect(await money(shop, orderId)).toMatchObject({ credit: 105000 });
    expect(redLines(orderId)).toEqual(["heard_too_late"]);
  });

  it("canceled by a person, then paid: credit, red line, still canceled", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    await cancel(shop.members.owner.db, shop, orderId);
    await level(page, standing(page, { payments: [paid(105000)] }));
    expect(statusOf(orderId)).toBe("canceled");
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
    expect(redLines(orderId)).toEqual(["order_canceled"]);
  });

  it("an archived order comes back into sight with its payment", async () => {
    const orderId = await booked(shop, 0);
    const page = await startPage(shop, orderId);
    sqlValue(`update platform.orders set status = 'archived', archived_at = now() where id = '${orderId}';`);
    await level(page, standing(page, { payments: [paid(105000)] }));
    expect(statusOf(orderId)).toBe("booked");
    expect(sumsOf(orderId)).toEqual([["payment", 105000]]);
  });
});

describe("other red lines", () => {
  it("heard more than a day after the money came", async () => {
    const page = await pageFor();
    await level(page, standing(page, { payments: [paid(105000, { paidAt: at(-25 * 60) })] }));
    expect(redLines(page.order_id)).toEqual(["heard_after_a_day"]);
    expect(sumsOf(page.order_id)).toEqual([["payment", 105000]]);
  });

  it("a second page at the provider for our one row: its money is written, the row stays the first page's", async () => {
    const page = await pageFor(105000);
    await level(page, standing(page, { payments: [paid(105000)] }));
    const second = standing(page, { ref: "page_second", state: "paid", payments: [paid(105000)] });
    await level(page, second);
    expect(sumsOf(page.order_id)).toHaveLength(2);
    expect(redLines(page.order_id)).toContain("second_page");
    expect(
      sqlValue(`select provider_ref <> 'page_second' from platform_private.payment_pages where id = '${page.page_id}';`),
    ).toBe("t");
  });

  it("a paper that can't be made never stops a payment", async () => {
    const page = await pageFor();
    sqlValue(`create function platform_private.test_no_paper() returns trigger language plpgsql as
      $$ begin raise exception 'no paper'; end $$;
      create trigger test_no_paper before insert on platform.documents
      for each row execute function platform_private.test_no_paper();`);
    try {
      expect((await level(page, standing(page, { payments: [paid(105000)] }))).ok).toBe(true);
    } finally {
      sqlValue(`drop trigger test_no_paper on platform.documents; drop function platform_private.test_no_paper();`);
    }
    expect(sumsOf(page.order_id)).toEqual([["payment", 105000]]);
  });
});

describe("a red line is read and settled by owners and managers", () => {
  const lineOf = (orderId: string) =>
    sqlValue(`select id from platform.payment_red_lines where order_id = '${orderId}';`);
  const settle = (who: TestTenant["members"]["owner"], id: string, note?: string | null) =>
    call(who.db, "settle_payment_red_line", { p_tenant_id: shop.id, p_id: id, p_note: note ?? null });

  it("who may read", async () => {
    const page = await pageFor(130000, 13000);
    await level(page, standing(page, { payments: [paid(10000)] }));
    const seen = async (who: TestTenant["members"]["owner"]) => {
      const { data } = await who.db
        .from("payment_red_lines" as never)
        .select("id" as never)
        .eq("order_id" as never, page.order_id as never);
      return data?.length;
    };
    const { owner, manager, staff, mechanic, driver } = shop.members;
    expect(await seen(owner)).toBe(1);
    expect(await seen(manager)).toBe(1);
    for (const who of [staff, mechanic, driver, other.members.owner]) expect(await seen(who)).toBe(0);
  });

  it("settled once, by whom and when, and it does not come back", async () => {
    const page = await pageFor(130000, 13000);
    const answer = standing(page, { payments: [paid(10000)] });
    await level(page, answer);
    const id = lineOf(page.order_id);
    for (const who of [shop.members.staff, shop.members.mechanic, other.members.owner])
      expect(answerOf(await settle(who, id))).toEqual({ ok: false, reason: "not_allowed" });
    expect(answerOf(await settle(shop.members.owner, randomUUID()))).toEqual({ ok: false, reason: "not_found" });
    expect(answerOf(await settle(shop.members.owner, id, ""))).toEqual({ ok: false, reason: "bad_input" });
    const done = answerOf(await settle(shop.members.manager, id, "Called the customer"));
    expect(done).toMatchObject({ ok: true, settled_by: shop.members.manager.id });
    expect(answerOf(await settle(shop.members.owner, id, "Me too"))).toEqual(done);
    await level(page, answer);
    expect(linesOf(page.order_id)).toMatchObject([{ what: "wrong_amount", settled: true }]);
  });

  it("nobody writes the table", async () => {
    for (const role of ["anon", "authenticated", "service_role"])
      expect(sql(`set role ${role}; delete from platform.payment_red_lines;`).failed).toContain("permission denied");
  });
});

describe("the pretend provider drives it", () => {
  it("opened, closed, paid all the same, paid twice", async () => {
    const { world, open, ask } = pretend(account);
    const page = await pageFor(105000);
    const opened = await open(page);
    await level(page, opened);
    expect(stateOf(page)).toBe("awaiting_customer");
    world.customer.pays(opened.ref, { method: "promptpay" });
    world.customer.pays(opened.ref, { method: "promptpay", allTheSame: true });
    await new Promise((done) => setTimeout(done, 20));
    for (let i = 0; i < 2; i++) await level(page, await ask(opened.ref));
    expect(sumsOf(page.order_id)).toEqual([["payment", 105000], ["payment", 105000]]);
    expect(redLines(page.order_id)).toEqual(["paid_twice"]);
  });
});
