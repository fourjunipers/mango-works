/**
 * Payment books, the tables and the doors (migration 20270101003760): the
 * server's secret, the shop's account, a payment page's own row, and what
 * must never get in.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, callPublic, newSecret, sha256 } from "./files";
import {
  anonClient,
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { makeOrder } from "./ledger";
import { runOut } from "./order-status";
import {
  at,
  booked,
  holdFor,
  level,
  linesOf,
  onlineHold,
  openAccount,
  type Page,
  pageInput,
  pageOf,
  paid,
  putPaymentsSecret,
  rowsOf,
  SECRET,
  server,
  standing,
  startPage,
  withPaymentsSecret,
} from "./payment-books";

const THAI = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
let shop: TestTenant;
let other: TestTenant;
let account: string;

withPaymentsSecret();
beforeAll(async () => {
  [shop, other] = await Promise.all([
    createTenant("books-doors", THAI),
    createTenant("books-other", THAI),
  ]);
  account = openAccount(shop);
  openAccount(other);
});
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
});

describe("the secret", () => {
  const FILES = newSecret();
  beforeAll(
    () =>
      void sqlValue(`insert into platform_private.server_secrets (name, slot, secret_hash)
        values ('files', 2, decode('${sha256(FILES)}', 'hex'))
        on conflict (name, slot) do update set secret_hash = excluded.secret_hash;`),
  );
  afterAll(
    () => void sqlValue(`delete from platform_private.server_secrets where name = 'files' and slot = 2;`),
  );

  const DOORS: [string, () => object][] = [
    ["start_payment_page", () => ({ p_tenant_id: shop.id, p_page: {} })],
    ["payment_page", () => ({ p_page_id: randomUUID() })],
    ["level_payment", () => ({ p_page_id: randomUUID(), p_asked_at: at(-1), p_standing: {} })],
  ];

  it.each(DOORS)("%s: one refusal for every wrong secret", async (fn, args) => {
    const refusals = [];
    for (const secret of [null, "", "x", newSecret(), FILES, SECRET.toUpperCase(), `${SECRET} `])
      refusals.push((await server(fn, args(), secret)).error);
    expect(refusals[0]).toMatchObject({ code: "42501", message: "payments_not_allowed" });
    for (const refusal of refusals) expect(refusal).toEqual(refusals[0]);
  });

  it.each(DOORS)("%s: signed in or with the master key, there is no such door", async (fn, args) => {
    for (const db of [shop.members.owner.db, serviceClient()]) {
      const { data, error } = await callPublic(db, fn, { p_secret: SECRET, ...args() });
      expect(data).toBeNull();
      expect(error?.code).toBe("42501");
      expect(error?.message).not.toBe("payments_not_allowed");
    }
  });

  it.each(DOORS)("%s: nothing by GET, even with the right secret", async (fn, args) => {
    const { p_page, p_standing, ...plain } = args() as Record<string, unknown>;
    const query = {
      p_secret: SECRET,
      ...plain,
      ...(p_page ? { p_page: "{}" } : {}),
      ...(p_standing ? { p_standing: "{}" } : {}),
    };
    const { data, error } = await callPublic(anonClient(), fn, query, { get: true });
    expect(data).toBeNull();
    expect(error?.code).toBe("25006");
  });

  it("the payments secret opens no door of the files", async () => {
    const { error } = await server("next_drive_check");
    expect(error).toMatchObject({ code: "42501", message: "files_not_allowed" });
  });

  it("both slots count while a secret is being changed", async () => {
    const next = newSecret();
    const before = sqlValue(
      `select encode(secret_hash, 'hex') from platform_private.server_secrets where name = 'payments' and slot = 1;`,
    );
    putPaymentsSecret(next, 1);
    try {
      for (const secret of [SECRET, next])
        expect((await server("payment_page", { p_page_id: randomUUID() }, secret)).data).toEqual({
          ok: false,
          reason: "not_found",
        });
    } finally {
      sqlValue(
        before
          ? `update platform_private.server_secrets set secret_hash = decode('${before}', 'hex') where name = 'payments' and slot = 1;`
          : `delete from platform_private.server_secrets where name = 'payments' and slot = 1;`,
      );
    }
  });
});

describe("the shop's account", () => {
  const set = (tenant: TestTenant, provider: string, name: string, live: boolean) =>
    sql(`select platform_private.set_payment_account('${tenant.id}', '${provider}', '${name}', ${live});`);

  it("one in use for each shop; another one ends it; the same again changes nothing", async () => {
    const lone = await createTenant("books-account", THAI);
    try {
      const [first, second] = [randomUUID(), randomUUID()];
      const a = set(lone, "stripe", first, false).out;
      expect(set(lone, "stripe", first, false).out).toBe(a);
      const b = set(lone, "stripe", second, true).out;
      const inUse = () =>
        sqlValue(
          `select string_agg(id::text, ',') from platform_private.payment_accounts where tenant_id = '${lone.id}' and ended_at is null;`,
        );
      expect(inUse()).toBe(b);
      expect(set(lone, "stripe", first, false).out).toBe(a);
      expect(inUse()).toBe(a);
    } finally {
      await deleteTenant(lone);
    }
  });

  it("another shop's account is refused, and pretend money is never real", () => {
    expect(set(other, "pretend", account, false).failed).toContain("account_of_another_shop");
    expect(set(other, "pretend", randomUUID(), true).failed).toContain("payment_accounts_pretend_check");
  });

  it("no API role reads accounts or pages, or sets one", async () => {
    for (const db of [shop.members.owner.db, serviceClient(), anonClient()]) {
      const { error } = await call(db, "set_payment_account", {});
      expect(error).not.toBeNull();
    }
    for (const role of ["anon", "authenticated", "service_role"])
      for (const table of ["payment_accounts", "payment_pages"]) {
        const { failed } = sql(`set role ${role}; select * from platform_private.${table};`);
        expect(failed).toContain("permission denied");
      }
  });
});

describe("a payment page's row", () => {
  it("keeps what the page asks for, and says whose account and whether money is real", async () => {
    const orderId = await booked(shop);
    const page = await startPage(shop, orderId, { amount: 13000 });
    expect(page).toMatchObject({
      tenant_id: shop.id,
      order_id: orderId,
      provider: "pretend",
      account,
      live: false,
      kind: "payment",
      amount: 13000,
      currency: "THB",
      provider_ref: null,
      state: null,
    });
    const again = await pageOf(page.page_id);
    expect(again).toEqual({ ...page, asked_at: again.asked_at });
    expect(again.asked_at > page.asked_at).toBe(true);
  });

  it("bad input is refused and leaves no row", async () => {
    const orderId = await booked(shop);
    const bad = [
      null,
      [],
      { ...pageInput(orderId), extra: 1 },
      pageInput(orderId, { kind: "card" }),
      pageInput(orderId, { kind: null }),
      pageInput(orderId, { amount: 0 }),
      pageInput(orderId, { amount: -1 }),
      pageInput(orderId, { amount: 1.5 }),
      pageInput(orderId, { currency: "USD" }),
      pageInput(orderId, { closes_at: at(-1) }),
      pageInput(orderId, { closes_at: at(25 * 60) }),
      pageInput(orderId, { closes_at: "tomorrow" }),
      pageInput("x"),
    ];
    for (const p_page of bad) {
      const { data } = await server("start_payment_page", { p_tenant_id: shop.id, p_page });
      expect(data, JSON.stringify(p_page)).toEqual({ ok: false, reason: "bad_input" });
    }
    expect(
      sqlValue(`select count(*) from platform_private.payment_pages where order_id = '${orderId}';`),
    ).toBe("0");
  });

  it("not for another shop's order, a canceled or archived one, or a shop with no account", async () => {
    const start = async (tenant: TestTenant, orderId: string) =>
      (await server("start_payment_page", { p_tenant_id: tenant.id, p_page: pageInput(orderId) })).data;
    expect(await start(other, await booked(shop))).toEqual({ ok: false, reason: "not_found" });
    for (const status of ["canceled", "archived"])
      expect(await start(shop, await makeOrder(shop, status))).toEqual({
        ok: false,
        reason: "order_closed",
      });
    const poor = await createTenant("books-none", THAI);
    try {
      expect(await start(poor, await booked(poor))).toEqual({ ok: false, reason: "no_account" });
    } finally {
      await deleteTenant(poor);
    }
  });

  it("not when the hold on the bike ends less than ten minutes after the page closes", async () => {
    const { orderId } = await onlineHold(shop);
    const start = async (closes_at: string, kind = "payment") =>
      (await server("start_payment_page", {
        p_tenant_id: shop.id,
        p_page: pageInput(orderId, { closes_at, kind }),
      })).data as { ok: boolean; reason?: string };
    const ends = new Date(sqlValue(`select to_json(hold_expires_at) #>> '{}' from platform.orders where id = '${orderId}';`)).getTime();
    const before = (seconds: number) => new Date(ends - seconds * 1000).toISOString();
    for (const kind of ["payment", "hold"])
      expect(await start(before(599), kind)).toEqual({ ok: false, reason: "hold_too_short" });
    expect(sqlValue(`select count(*) from platform_private.payment_pages where order_id = '${orderId}';`)).toBe("0");
    expect((await start(before(601))).ok).toBe(true);
    // A hold that has ended already, and is not settled yet.
    holdFor(orderId, -1);
    expect(await start(at(31))).toEqual({ ok: false, reason: "hold_too_short" });
  });

  it("remembers when the hold on the bike ends, as it stood then", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    const same = `select (g.held_until = o.hold_expires_at)::text from platform_private.payment_pages g
      join platform.orders o on o.id = g.order_id where g.id = '${page.page_id}';`;
    expect(sqlValue(same)).toBe("true");
    runOut(orderId);
    expect(sqlValue(same)).toBe("false");
  });
});

describe("an answer at the door", () => {
  let page: Page;
  beforeAll(async () => {
    page = await startPage(shop, await booked(shop));
  });
  const send = (askedAt: string | null, answer: unknown) =>
    server("level_payment", { p_page_id: page.page_id, p_asked_at: askedAt, p_standing: answer });
  const refused = { code: "22023", message: "invalid_request" };

  it("a hole in the answer, or one that contradicts itself: refused, nothing written", async () => {
    const good = standing(page, { payments: [paid(105000)] }) as unknown as Record<string, unknown>;
    const pay = paid(105000);
    const holes: unknown[] = [
      null,
      [],
      "x",
      ...["ref", "reference", "account", "live", "kind", "state", "asked", "payments", "hold"].map(
        (key) => Object.fromEntries(Object.entries(good).filter(([k]) => k !== key)),
      ),
      { ...good, state: "held" },
      { ...good, state: "gone" },
      { ...good, asked: { amount: "x", currency: "THB" } },
      { ...good, payments: [{ ...pay, amount: 0 }] },
      { ...good, payments: [{ ...pay, amount: 1.5 }] },
      { ...good, payments: [{ ...pay, method: "cash" }] },
      { ...good, payments: [{ ...pay, paidAt: null }] },
      { ...good, payments: [{ ...pay, paidAt: "2026-13-45T00:00:00Z" }] },
      { ...good, payments: [{ ...pay, refunds: null }] },
      { ...good, payments: [{ ...pay, fromHold: true }] },
      { ...good, payments: [pay, pay] },
    ];
    for (const hole of holes) {
      const { data, error } = await send(at(-1), hole);
      expect(data, JSON.stringify(hole)).toBeNull();
      expect(error, JSON.stringify(hole)).toMatchObject(refused);
    }
    expect(rowsOf(page.order_id)).toEqual([]);
    expect(linesOf(page.order_id)).toEqual([]);
  });

  it("asked for at a time still to come, or at none: refused", async () => {
    for (const time of [null, at(5)])
      expect((await send(time, standing(page))).error).toMatchObject(refused);
  });

  it("a page nobody knows", async () => {
    expect(await level({ ...page, page_id: randomUUID() }, standing(page), page.asked_at)).toEqual({
      ok: false,
      reason: "not_found",
    });
  });

  it("what the books don't need is not kept anywhere", async () => {
    const mine = await startPage(shop, await booked(shop));
    const secretive = { ...standing(mine, { payments: [paid(105000)] }), customer_email: "who@example.test" };
    expect((await level(mine, secretive as never)).ok).toBe(true);
    const found = sqlValue(`select
      (select count(*) from platform.payments x where x.order_id = '${mine.order_id}' and to_jsonb(x)::text like '%who@example%')
      + (select count(*) from platform_private.payment_pages x where to_jsonb(x)::text like '%who@example%')
      + (select count(*) from platform.payment_red_lines x where to_jsonb(x)::text like '%who@example%')
      + (select count(*) from platform.audit_events x where x.tenant_id = '${shop.id}' and to_jsonb(x)::text like '%who@example%');`);
    expect(found).toBe("0");
  });
});
