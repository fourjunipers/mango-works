/**
 * platform.take_order_money(): the numbers the window showed (the deposit
 * rule, 20270101003740). MONEY.
 *
 * Tablet A shows "Deposit 2,000", a colleague takes it on tablet B, A presses
 * too: a deposit has no upper limit, so without this both were stored. The
 * window sends what it showed, `shown: { rental_open, deposit_due }`; under
 * the order's row a number that differs stores nothing, and the answer has
 * both new ones.
 *
 * Two at the same moment: take-order-money-races.test.ts.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  type Db,
  type TestTenant,
} from "./helpers";
import { addCharge, asStaff, brokenInvariants, makeOrder, taken } from "./ledger";
import { BANGKOK } from "./papers";
import { figuresOf, part, rowsOf, take, tookIt, type Shown } from "./take-order-money";

let shop: TestTenant;
let tabletA: Db;
let tabletB: Db;

const RENTAL = 75_000;
const DEPOSIT = 200_000;
const MONTH = 600_000;

beforeAll(async () => {
  shop = await createTenant("one-pay-shown", BANGKOK);
  tabletA = shop.members.staff.db;
  tabletB = shop.members.manager.db;
}, 120_000);

afterAll(async () => {
  try {
    if (shop) expect(brokenInvariants(shop)).toEqual([]);
  } finally {
    await deleteTenant(shop);
  }
}, 120_000);

/** An order that owes ฿750 of rental and asks ฿2,000 of deposit. */
async function owing(status = "booked") {
  const id = await makeOrder(shop, status);
  await addCharge(shop, id, {
    total: RENTAL,
    groups: [[700, RENTAL]],
    deposit: DEPOSIT,
  });
  return id;
}

const SHOWN: Shown = { rental_open: RENTAL, deposit_due: DEPOSIT };
/** What a window sends that showed `shown`; its keys are its own. */
const window_ = (
  orderId: string,
  parts: { rental?: number; deposit?: number },
  shown: unknown = SHOWN,
  more: Record<string, unknown> = {},
) => ({
  order_id: orderId,
  method: "cash",
  ...(parts.rental === undefined ? {} : { rental: part(parts.rental) }),
  ...(parts.deposit === undefined ? {} : { deposit: part(parts.deposit) }),
  shown,
  ...more,
});
const changed = (rental_open: number, deposit_due: number) => ({
  data: { ok: false, reason: "figures_changed", rental_open, deposit_due },
  error: null,
});

describe("two tablets, one after the other", () => {
  it.each([
    ["the deposit", { deposit: DEPOSIT }, [RENTAL, 0], [`deposit_in cash ${DEPOSIT}`]],
    ["the rental", { rental: RENTAL }, [0, DEPOSIT], [`payment cash ${RENTAL}`]],
    [
      "both",
      { rental: RENTAL, deposit: DEPOSIT },
      [0, 0],
      [`deposit_in cash ${DEPOSIT}`, `payment cash ${RENTAL}`],
    ],
  ] as const)("%s: the second is refused with both new numbers, stored once", async (_, parts, now, rows) => {
    const id = await owing();
    expect(figuresOf(id)).toEqual(SHOWN);
    // Both windows are open and show the same.
    const a = window_(id, parts);
    const b = window_(id, parts);
    tookIt(await take(tabletB, shop, b));
    expect(await take(tabletA, shop, a)).toEqual(changed(now[0], now[1]));
    expect(await rowsOf(id)).toEqual(rows);
  });

  it("month 3 taken twice while month 4 is open: the second is refused, though month 4 would take it", async () => {
    const id = await makeOrder(shop);
    for (const n of [3, 4])
      await addCharge(shop, id, {
        kind: "period",
        total: MONTH,
        groups: [[700, MONTH]],
        due_at: new Date(Date.now() + (n - 3) * 30 * 86_400_000).toISOString(),
      });
    const shown = { rental_open: 2 * MONTH, deposit_due: 0 };
    const a = window_(id, { rental: MONTH }, shown);
    tookIt(await take(tabletB, shop, window_(id, { rental: MONTH }, shown)));
    expect(await take(tabletA, shop, a)).toEqual(changed(MONTH, 0));
    expect(await rowsOf(id)).toEqual([`payment cash ${MONTH}`]);
    // The window read again: month 4 may be paid.
    tookIt(await take(tabletA, shop, window_(id, { rental: MONTH }, { rental_open: MONTH, deposit_due: 0 })));
    expect(figuresOf(id)).toEqual({ rental_open: 0, deposit_due: 0 });
  });

  it("one part taken by another, the other part pressed: refused too, for the window is old", async () => {
    const id = await owing();
    tookIt(await take(tabletB, shop, window_(id, { deposit: DEPOSIT })));
    expect(await take(tabletA, shop, window_(id, { rental: RENTAL }))).toEqual(
      changed(RENTAL, 0),
    );
    const other = await owing();
    tookIt(await take(tabletB, shop, window_(other, { rental: RENTAL })));
    expect(await take(tabletA, shop, window_(other, { deposit: DEPOSIT }))).toEqual(
      changed(0, DEPOSIT),
    );
    expect(await rowsOf(other)).toEqual([`payment cash ${RENTAL}`]);
  });

  it("taken meanwhile by today's two calls: refused as well", async () => {
    const id = await owing();
    const a = window_(id, { rental: RENTAL, deposit: DEPOSIT });
    taken(
      await asStaff(tabletB, "record_deposit", shop, {
        order_id: id,
        amount: DEPOSIT,
        method: "cash",
        kind: "deposit_in",
      }),
    );
    expect(await take(tabletA, shop, a)).toEqual(changed(RENTAL, 0));
    expect(await rowsOf(id)).toEqual([`deposit_in cash ${DEPOSIT}`]);
  });
});

describe("the deposit changed in between", () => {
  it.each([
    ["no deposit", { mode: "none" }, 0],
    ["put back as set", { mode: "bikes" }, DEPOSIT],
  ] as const)("with the pencil, %s: an old window is refused, a new one is taken", async (_, last, due) => {
    const id = await owing();
    const pencil = async (request: Record<string, unknown>) => {
      const { data, error } = (await tabletB.rpc("set_order_deposit" as never, {
        p_tenant_id: shop.id,
        p_order_id: id,
        p_request: { key: randomUUID(), ...request },
      } as never)) as { data: { ok: boolean } | null; error: unknown };
      expect({ ok: data?.ok, error }, JSON.stringify(data)).toEqual({ ok: true, error: null });
    };
    await pencil({ mode: "none" });
    if (last.mode === "bikes") await pencil(last);
    const old = { rental_open: RENTAL, deposit_due: due === 0 ? DEPOSIT : 0 };
    for (const parts of [{ deposit: DEPOSIT }, { rental: RENTAL }, { rental: RENTAL, deposit: DEPOSIT }])
      expect(await take(tabletA, shop, window_(id, parts, old))).toEqual(changed(RENTAL, due));
    expect(await rowsOf(id)).toEqual([]);
    tookIt(await take(tabletA, shop, window_(id, { rental: RENTAL }, { rental_open: RENTAL, deposit_due: due })));
  });

  it("a bike added in between: both numbers are new", async () => {
    const id = await owing();
    await addCharge(shop, id, { kind: "addition", total: 50_000, deposit: 100_000 });
    expect(await take(tabletA, shop, window_(id, { deposit: DEPOSIT }))).toEqual(
      changed(RENTAL + 50_000, DEPOSIT + 100_000),
    );
    expect(await rowsOf(id)).toEqual([]);
  });
});

describe("the numbers are right", () => {
  it("฿20,000 typed for ฿2,000: stored, for the numbers shown are right", async () => {
    const id = await owing();
    tookIt(await take(tabletA, shop, window_(id, { deposit: DEPOSIT * 10 })));
    expect(await rowsOf(id)).toEqual([`deposit_in cash ${DEPOSIT * 10}`]);
  });

  it("a part of what is open, and the rest from a window read again", async () => {
    const id = await owing();
    tookIt(await take(tabletA, shop, window_(id, { rental: 25_000, deposit: 50_000 })));
    const shown = { rental_open: 50_000, deposit_due: 150_000 };
    expect(figuresOf(id)).toEqual(shown);
    tookIt(await take(tabletA, shop, window_(id, { rental: 50_000, deposit: 150_000 }, shown)));
    expect(figuresOf(id)).toEqual({ rental_open: 0, deposit_due: 0 });
  });

  it("an order paid too much shows 0 open, never less", async () => {
    const id = await owing();
    taken(
      await asStaff(serviceClient(), "record_payment", shop, {
        order_id: id,
        amount: RENTAL + 10_000,
        method: "cash",
        source: "system",
        received_at: new Date().toISOString(),
      }),
    );
    const shown = { rental_open: 0, deposit_due: DEPOSIT };
    expect(figuresOf(id)).toEqual(shown);
    tookIt(await take(tabletA, shop, window_(id, { deposit: DEPOSIT }, shown)));
  });

  it("more than is open with the right numbers: overpayment, as before", async () => {
    const id = await owing();
    expect((await take(tabletA, shop, window_(id, { rental: RENTAL + 1 }))).data).toEqual({
      ok: false,
      reason: "overpayment",
      open: RENTAL,
      part: "rental",
    });
  });
});

describe("sent again after a lost answer", () => {
  it.each([
    ["the deposit", { deposit: DEPOSIT }],
    ["the rental", { rental: RENTAL }],
    ["both", { rental: RENTAL, deposit: DEPOSIT }],
  ])("%s: the very same request, with the old numbers, gets its first answer", async (_, parts) => {
    const id = await owing();
    const request = window_(id, parts);
    const first = tookIt(await take(tabletA, shop, request));
    const rows = await rowsOf(id);
    const again = tookIt(await take(tabletA, shop, request));
    expect(first).not.toHaveProperty("repeat");
    expect(again).toMatchObject({ ok: true, repeat: true });
    expect(again.deposit?.payment_id).toBe(first.deposit?.payment_id);
    expect(again.rental?.payment_id).toBe(first.rental?.payment_id);
    expect(await rowsOf(id)).toEqual(rows);
  });

  it("a known key that is not the whole request: key_reused, before the numbers are looked at", async () => {
    const id = await owing();
    const request = window_(id, { rental: RENTAL, deposit: DEPOSIT });
    tookIt(await take(tabletA, shop, { ...request, deposit: null }));
    expect((await take(tabletA, shop, request)).data).toEqual({
      ok: false,
      reason: "key_reused",
      part: "rental",
      stored: true,
    });
    expect(await rowsOf(id)).toEqual([`payment cash ${RENTAL}`]);
  });
});

describe("who sends them, and in what shape", () => {
  it.each([
    ["none", undefined],
    ["null", null],
    ["the rental's alone", { rental_open: RENTAL }],
    ["the deposit's alone", { deposit_due: DEPOSIT }],
    ["one that is null", { rental_open: RENTAL, deposit_due: null }],
    ["a text", { rental_open: String(RENTAL), deposit_due: DEPOSIT }],
    ["half a satang", { rental_open: RENTAL + 0.5, deposit_due: DEPOSIT }],
    ["below 0", { rental_open: RENTAL, deposit_due: -1 }],
    ["a list", [RENTAL, DEPOSIT]],
    ["a number too many", { ...SHOWN, balance: RENTAL }],
  ])("staff, %s: invalid_request, nothing stored, also for one part", async (_, shown) => {
    const id = await owing();
    for (const parts of [{ rental: RENTAL }, { deposit: DEPOSIT }]) {
      const { data, error } = await take(tabletA, shop, {
        ...window_(id, parts),
        shown,
      });
      expect({ data, code: error?.code, message: error?.message }).toEqual({
        data: null,
        code: "22023",
        message: "invalid_request",
      });
    }
    expect(await rowsOf(id)).toEqual([]);
  });

  it("the server may leave them out; when it sends them they count", async () => {
    const id = await owing();
    const service = serviceClient();
    const server = { source: "system", received_at: new Date().toISOString() };
    expect(
      await take(service, shop, window_(id, { deposit: DEPOSIT }, { ...SHOWN, deposit_due: 1 }, server)),
    ).toEqual(changed(RENTAL, DEPOSIT));
    tookIt(await take(service, shop, window_(id, { deposit: DEPOSIT }, undefined, server)));
    tookIt(await take(service, shop, { ...window_(id, { rental: RENTAL }, null, server) }));
    expect(await rowsOf(id)).toEqual([`deposit_in cash ${DEPOSIT}`, `payment cash ${RENTAL}`]);
  });

  it("an archived order and one of another shop answer as before", async () => {
    const id = await owing();
    sql(`update platform.orders set status = 'archived', archived_at = now() where id = '${id}';`);
    expect((await take(tabletA, shop, window_(id, { rental: RENTAL }))).data).toMatchObject({
      ok: false,
      reason: "order_archived",
    });
    expect((await take(tabletA, shop, window_(randomUUID(), { rental: RENTAL }))).data).toEqual({
      ok: false,
      reason: "not_found",
    });
  });
});
