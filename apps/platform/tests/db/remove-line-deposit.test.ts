/**
 * The X that removes a line, and the deposit rule (third join): the window's
 * "Deposit asked" and what goes back are the very numbers the order has once
 * the line is off (order_deposits()), and depositAfter() says the same.
 *
 * The window works them out from the lines the removal would store, the
 * database from rentals.deposit_asked, orders.deposit_mode and the lines:
 * a pencil's amount, "No deposit", a bike changed for a dearer one and a
 * bike that is back are where the two could part. MONEY.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeContext, repriceBooking, type ChangeContext } from "@/lib/order-changes";
import { cancelFor } from "@/lib/cancel-rental";
import { depositAfter, depositStateOf, depositToGiveBack } from "@/lib/deposit-rule";
import { confirmCancel, type ConfirmSend } from "@/lib/order-edit-confirm";
import { readOrderView } from "@/lib/order-data";
import { sameSeen, seenAfter, seenOf } from "@/lib/reserve-seen";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sqlValue, type TestTenant } from "./helpers";
import { asStaff, taken } from "./ledger";
import { serverDeposit } from "./order-reads";
import { answer, between, customer, pickUp, returnRental, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 60_000 });

const thb = (baht: number) => baht * 100;
let shop: TestTenant;
/** Two products with a deposit of their own: ฿2,000 and ฿5,000. */
let click: string;
let cb: string;

const owner = () => shop.members.owner.db;
const staff = () => shop.members.staff.db;
const settings = async (deposit: Record<string, unknown>) => {
  const { error } = await owner().rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { returning_enabled: false, coupons_enabled: false, ...deposit } as never,
  });
  if (error) throw new Error(error.message);
};
const priced = async (id: string, deposit: number) => {
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: id,
    p_settings: { pricing_method: "per_period", price_amount: thb(300), price_period: "day", deposit: thb(deposit) } as never,
  });
  if (error) throw new Error(error.message);
};

beforeAll(async () => {
  shop = await createTenant("x-deposit", { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" });
  await settings({ deposit_mode: "per_product" });
  [click, cb] = (await Promise.all([vehicle(shop, 20), vehicle(shop, 20)])).map((v) => v.id);
  await Promise.all([priced(click, 2000), priced(cb, 5000)]);
}, 120_000);
afterAll(async () => deleteTenant(shop));

type Order = { id: string; rentals: string[] };
async function book(products: string[], draft = false): Promise<Order> {
  const { start, end } = between(-5, 3 * 24 * 60);
  const made = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    draft,
    lines: products.map((productId) => ({ productId, quantity: 1, start, end })),
    idempotencyKey: randomUUID(),
  });
  if (!made.ok) throw new Error(JSON.stringify(made));
  return {
    id: made.booking_id,
    rentals: sqlValue(
      `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${made.booking_id}';`,
    ).split(","),
  };
}

const ctxOf = async (o: Order): Promise<ChangeContext> => {
  const ctx = await changeContext(staff() as never, shop.id, o.id);
  if (!("db" in ctx)) throw new Error(JSON.stringify(ctx));
  return ctx;
};
const depositsOf = async (o: Order) => {
  const read = await readOrderView(shop.id, o.id, staff() as never);
  if (!read.ok) throw new Error(JSON.stringify(read));
  return read.deposits;
};
const send: ConfirmSend = async (fn, args) => {
  const { data, error } = await staff().rpc(fn as never, args as never);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as never;
};
const cash = async (o: Order, baht: number) =>
  taken(
    await asStaff(staff(), "record_deposit", shop, {
      order_id: o.id, kind: "deposit_in", amount: thb(baht), method: "cash",
    }),
  );
const pencil = async (o: Order, mode: "own" | "none" | "bikes", baht?: number[]) => {
  const { data, error } = await owner().rpc("set_order_deposit" as never, {
    p_tenant_id: shop.id,
    p_order_id: o.id,
    p_request: {
      key: randomUUID(),
      mode,
      ...(baht ? { amounts: baht.map((amount, i) => ({ rental_id: o.rentals[i], amount: thb(amount) })) } : {}),
    },
  } as never);
  if (error) throw new Error((error as { message: string }).message);
  expect(data).toMatchObject({ ok: true });
};

/** The last bike's X: what the window says, then the order once it is off. Answers it in baht. */
async function removed(o: Order, shared = false) {
  const going = o.rentals.at(-1)!;
  const ctx = await ctxOf(o);
  const was = await depositsOf(o);
  const window = await cancelFor(ctx, going);
  if (!window.ok) throw new Error(JSON.stringify(window));
  const state = depositStateOf(was)!;
  const rest = { ...state.asks };
  delete rest[going];
  expect(window.shown.deposit.before, "asked before").toBe(was.required_total);
  // One amount for the order is shared again over what stays: what a bike asks moves.
  if (state.mode !== "none" && !shared)
    expect(window.shown.deposit.after, "depositAfter()").toBe(depositAfter(state, { asks: rest }).asked);

  const done = await confirmCancel(await ctxOf(o), going, window.shown, send);
  expect(done, JSON.stringify(done)).toMatchObject({ sent: true, answer: { ok: true } });
  const now = await depositsOf(o);
  expect(window.shown.deposit.after, "asked afterwards").toBe(now.required_total);
  const [money, holds] = [now.held ?? 0, now.holds_open ?? 0];
  const back = depositToGiveBack({ asked: now.required_total, inHand: money + holds });
  expect(window.depositBack, "what goes back").toBe(Math.min(money, back));
  return {
    asked: [window.shown.deposit.before / 100, window.shown.deposit.after / 100],
    back: window.depositBack / 100,
    atOnce: window.atOnce,
  };
}

describe("the X's window says the deposit the order has once the line is off", () => {
  it("each bike its own: ฿7,000 asked and taken, the ฿5,000 bike goes", async () => {
    const o = await book([click, cb]);
    await cash(o, 7000);
    expect(await removed(o)).toEqual({ asked: [7000, 2000], back: 5000, atOnce: false });
  });

  it("nothing taken: it goes at once, and so it does with an own amount on the order", async () => {
    expect(await removed(await book([click, cb]))).toEqual({ asked: [7000, 2000], back: 0, atOnce: true });
    const o = await book([click, cb]);
    await pencil(o, "own", [1000, 3000]);
    expect(await removed(o)).toEqual({ asked: [4000, 1000], back: 0, atOnce: true });
  });

  it("the pencil's own amount, taken: each bike's share, not what its line says", async () => {
    const o = await book([click, cb]);
    await pencil(o, "own", [1000, 3000]);
    await cash(o, 4000);
    expect(await removed(o)).toEqual({ asked: [4000, 1000], back: 3000, atOnce: false });
  });

  it("\"No deposit\": nothing is asked before or after, and all that was taken goes back", async () => {
    const o = await book([click, cb]);
    await cash(o, 7000);
    await pencil(o, "none");
    expect(await removed(o)).toEqual({ asked: [0, 0], back: 7000, atOnce: false });
  });

  it("a bike that asks more since it was changed for a dearer one keeps asking it", async () => {
    const o = await book([click, cb]);
    // As swap_rental_unit() leaves it: the line still says ฿2,000.
    sqlValue(`update platform.rentals set deposit_asked = ${thb(5000)} where id = '${o.rentals[0]}' returning 1;`);
    await cash(o, 10000);
    expect(await removed(o)).toEqual({ asked: [10000, 5000], back: 5000, atOnce: false });
  });

  it("a bike that is back asks nothing more", async () => {
    const o = await book([click, click, cb]);
    await cash(o, 9000);
    const out = await answer(pickUp(staff(), shop, o.id, { rental_ids: [o.rentals[0]] }));
    expect(out.ok, JSON.stringify(out)).toBe(true);
    const back = await answer(returnRental(staff(), shop, o.id, o.rentals[0]));
    expect(back.ok, JSON.stringify(back)).toBe(true);
    expect(await removed(o)).toEqual({ asked: [7000, 2000], back: 7000, atOnce: false });
  });

  it("money and a card hold: what goes back as money is no more than the money", async () => {
    const o = await book([click, cb]);
    await cash(o, 2000);
    await serverDeposit(shop, o.id, "deposit_hold", thb(5000));
    expect(await removed(o)).toEqual({ asked: [7000, 2000], back: 2000, atOnce: false });
  });

  it("one amount for the whole order: it stays asked while a bike is left", async () => {
    // Not an exact percentage of the ฿2,400 the bikes cost: bookedDepositSetting()
    // takes such an amount (฿3,000 is 125%) for a percentage, and it is halved.
    await settings({ deposit_mode: "fixed_per_order", deposit_amount: thb(3100) });
    try {
      const o = await book([click, cb]);
      await cash(o, 3100);
      expect(await removed(o, true)).toEqual({ asked: [3100, 3100], back: 0, atOnce: false });
    } finally {
      await settings({ deposit_mode: "per_product" });
    }
  });
});

describe("Reserve of a draft whose deposit was set with the pencil", () => {
  const seen = async (o: Order) => {
    const ctx = await ctxOf(o);
    const built = await repriceBooking(ctx, { reserve: true });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const { replace, charges } = built.repriced;
    return { page: seenOf(ctx.read), now: seenAfter(ctx.read, replace, charges, ctx.rentals) };
  };

  for (const [name, mode, amounts, asked] of [
    ["an own amount", "own", [1000, 3000], 4000],
    ["\"No deposit\"", "none", undefined, 0],
  ] as const)
    it(`${name}: Reserve names no other deposit, even after a bike's own deposit changed`, async () => {
      const o = await book([click, cb], true);
      await pencil(o, mode, amounts ? [...amounts] : undefined);
      await priced(cb, 6000);
      try {
        const { page, now } = await seen(o);
        expect([page.deposit, now.deposit]).toEqual([thb(asked), thb(asked)]);
        expect(sameSeen(page, now)).toBe(true);
      } finally {
        await priced(cb, 5000);
      }
    });
});
