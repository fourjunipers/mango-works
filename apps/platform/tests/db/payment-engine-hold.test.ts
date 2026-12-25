/**
 * The end of a card hold, from the press to the books (lib/payments/hold.ts,
 * card-hold.ts, closeOrderPage()): against the pretend provider, never a real
 * one. The rows of C.1 of card-hold-and-pay-when-booking.md. Amounts in satang.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { askCardHold, askHoldStep, closeCardHold, readCardHold } from "@/lib/payments/card-hold";
import { doHoldStep } from "@/lib/payments/hold";
import type { StepWish } from "@/lib/payments/hold-shown";
import { closeOrderPage } from "@/lib/payments/open";
import { askedAgo, askStep, DAY, HELD, type Held, heldOrder, keep, letGo, mayRefund, OPEN, stepsOf, THAI } from "./card-hold";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { addCharge, asStaff, brokenInvariants, makeOrder, money, serverPays } from "./ledger";
import { at, openAccount, redLines, refusing, rowsOf, sumsOf, withPaymentsSecret } from "./payment-books";
import { engineOn, newWorld, pagesOf, refOf, standingOf, type TestEngine, type World } from "./payment-engine";

vi.setConfig({ testTimeout: 60_000 });
// The windows' QR code reads no request here.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

let shop: TestTenant;
let account: string;
let world: World;
let engine: TestEngine;

withPaymentsSecret();
beforeAll(async () => {
  shop = await createTenant("engine-hold", THAI);
  account = openAccount(shop);
  mayRefund(shop, true);
});
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});
beforeEach(() => {
  world = newWorld();
  engine = engineOn(world);
});

const held = (open?: number) => heldOrder(engine, world, shop, open);
const db = () => shop.members.staff.db as never;
const press = (wish: StepWish, on = engine) => askHoldStep(on, db(), shop.id, wish);
const keepWish = ({ orderId, pageId }: Held, amount = OPEN, open = OPEN): StepWish => ({
  what: "keep", orderId, pageId, amount, shown: { held: HELD, open },
});
const letGoWish = ({ orderId, pageId }: Held): StepWish => ({ what: "let_go", orderId, pageId });
const taken = async (hold: Held) => (await standingOf(engine, account, hold.ref)).hold!.taken?.amount ?? 0;
const stateOf = (hold: Held) => pagesOf(hold.orderId).find((p) => p.id === hold.pageId)!.state;
const KEPT = [["deposit_capture", OPEN], ["deposit_hold", HELD], ["deposit_release", HELD - OPEN], ["payment", OPEN]];

/** An engine that counts what is sent to end a hold. */
function counted(more: Parameters<typeof engineOn>[1] = {}) {
  const sent: string[] = [];
  const on = engineOn(world, {
    paymentsFor: (a) => {
      const real = world.paymentsFor(a);
      return {
        ...real,
        takeFromHold: (t: Parameters<typeof real.takeFromHold>[0]) => (sent.push(`take ${t.amount}`), real.takeFromHold(t)),
        letGoHold: (l: Parameters<typeof real.letGoHold>[0]) => (sent.push("let go"), real.letGoHold(l)),
      } as never;
    },
    ...more,
  });
  return { on, sent };
}

describe("keep a part (row 6)", () => {
  it("one call: 2,900.00 taken and paid, 2,100.00 let go, nothing left to pay", async () => {
    const hold = await held();
    const { on, sent } = counted();
    expect(await press(keepWish(hold), on)).toEqual({ ok: true, what: "keep", amount: OPEN, inBooks: true });
    expect(sent).toEqual([`take ${OPEN}`]);
    expect(stateOf(hold)).toBe("taken");
    expect(sumsOf(hold.orderId)).toEqual(KEPT);
    expect(await money(shop, hold.orderId)).toMatchObject({ balance: 0, open: 0, credit: 0, holds_open: 0 });
    expect(stepsOf(hold.orderId)).toEqual([["keep", OPEN, "done"]]);
    expect(redLines(hold.orderId)).toEqual([]);
    expect(on.troubles).toEqual([]);
  });

  it("all of it, with 6,200.00 open (row 7): no release, 1,200.00 still to pay", async () => {
    const hold = await held(620_000);
    expect(await press(keepWish(hold, HELD, 620_000))).toMatchObject({ ok: true });
    expect(sumsOf(hold.orderId)).toEqual([["deposit_capture", HELD], ["deposit_hold", HELD], ["payment", HELD]]);
    expect(await money(shop, hold.orderId)).toMatchObject({ open: 120_000 });
  });

  it("too much, or not allowed: nothing is sent (rows 8 and 9)", async () => {
    const hold = await held();
    const { on, sent } = counted();
    expect(await press(keepWish(hold, 350_000), on)).toMatchObject({ ok: false, reason: "overpayment", open: OPEN });
    mayRefund(shop, false);
    expect(await press(keepWish(hold), on)).toMatchObject({ ok: false, reason: "not_allowed" });
    mayRefund(shop, true);
    expect(sent).toEqual([]);
    expect(await taken(hold)).toBe(0);
  });
});

describe("let go (row 5)", () => {
  it("all 5,000.00, released by the provider's answer", async () => {
    const hold = await held();
    expect(await press(letGoWish(hold))).toEqual({ ok: true, what: "let_go", amount: HELD });
    expect(sumsOf(hold.orderId)).toEqual([["deposit_hold", HELD], ["deposit_release", HELD]]);
    expect(rowsOf(hold.orderId).find(([kind]) => kind === "deposit_release")![4]).toBe("provider");
    expect(stepsOf(hold.orderId)).toEqual([["let_go", HELD, "done"]]);
  });
});

describe("nobody knows (row 13)", () => {
  it("the line is cut after the money moved, and the look fails too; sent again: 2,900.00 once", async () => {
    const hold = await held();
    world.faults.next("takeFromHold", "line_cut_after");
    world.faults.next("standing", "line_cut_before");
    expect(await press(keepWish(hold))).toEqual({ ok: false, reason: "no_answer" });
    expect(stepsOf(hold.orderId)).toEqual([["keep", OPEN, null]]);
    expect(sumsOf(hold.orderId)).toEqual([["deposit_hold", HELD]]);
    // Another wish meanwhile is refused, and sends nothing.
    expect(await press(letGoWish(hold))).toMatchObject({ ok: false, reason: "step_open", what: "keep", amount: OPEN });

    expect(await press(keepWish(hold))).toEqual({ ok: true, what: "keep", amount: OPEN, inBooks: true });
    expect(await taken(hold)).toBe(OPEN);
    expect(sumsOf(hold.orderId)).toEqual(KEPT);
    expect(stepsOf(hold.orderId)).toEqual([["keep", OPEN, "done"]]);
  });

  it("the line is cut before it got there: the hold stands, the step stays open, and the same step does it", async () => {
    const hold = await held();
    world.faults.next("takeFromHold", "line_cut_before");
    expect(await press(keepWish(hold))).toEqual({ ok: false, reason: "no_answer" });
    expect(await taken(hold)).toBe(0);
    expect(stepsOf(hold.orderId)).toEqual([["keep", OPEN, null]]);
    expect(await press(keepWish(hold))).toMatchObject({ ok: true });
    expect(await taken(hold)).toBe(OPEN);
  });

  it("the line is cut after, and the look is answered: done at once", async () => {
    const hold = await held();
    world.faults.next("takeFromHold", "line_cut_after");
    expect(await press(keepWish(hold))).toMatchObject({ ok: true });
    expect(sumsOf(hold.orderId)).toEqual(KEPT);
  });

  it("Check now only looks: it finds what was taken, and never sends it", async () => {
    const hold = await held();
    world.faults.next("takeFromHold", "line_cut_before");
    await press(keepWish(hold));
    const { on, sent } = counted();
    expect(await readCardHold(on, db(), shop.id, hold.orderId, hold.pageId, true)).toMatchObject({
      ok: true, trouble: null, page: { stands: "held", amount: HELD, step: { what: "keep", amount: OPEN } },
    });
    expect(sent).toEqual([]);
  });

  it("cut before it got there, the customer pays in cash: Let go is refused now, and goes after 5 minutes", async () => {
    const hold = await held();
    world.faults.next("takeFromHold", "line_cut_before");
    expect(await press(keepWish(hold))).toEqual({ ok: false, reason: "no_answer" });
    await serverPays(shop, hold.orderId, OPEN);
    expect(await press(letGoWish(hold))).toMatchObject({ ok: false, reason: "step_open", what: "keep", amount: OPEN });
    askedAgo(sqlValue(`select id from platform_private.hold_steps where order_id = '${hold.orderId}';`), 6);
    const { on, sent } = counted();
    // The provider is silent just then: nobody knows, and nothing is sent.
    world.faults.next("standing", "line_cut_before");
    expect(await press(letGoWish(hold), on)).toMatchObject({ ok: false, reason: "step_open", what: "keep", amount: OPEN });
    expect(sent).toEqual([]);
    expect(await press(letGoWish(hold), on)).toEqual({ ok: true, what: "let_go", amount: HELD });
    expect(sent).toEqual(["let go"]);
    expect(await taken(hold)).toBe(0);
    expect(stepsOf(hold.orderId)).toEqual([["keep", OPEN, "given_up"], ["let_go", HELD, "done"]]);
  });

  it("Check now after 5 minutes: the hold stands and the step is gone, so another amount can be asked", async () => {
    const hold = await held();
    world.faults.next("takeFromHold", "line_cut_before");
    await press(keepWish(hold));
    askedAgo(sqlValue(`select id from platform_private.hold_steps where order_id = '${hold.orderId}';`), 6);
    expect(await readCardHold(engine, db(), shop.id, hold.orderId, hold.pageId, true)).toMatchObject({
      ok: true, trouble: null, page: { stands: "held", step: null },
    });
    expect(await press(keepWish(hold, 100_000))).toEqual({ ok: true, what: "keep", amount: 100_000, inBooks: true });
  });

  it("two presses at the same moment take it once", async () => {
    const hold = await held();
    await Promise.all([press(keepWish(hold)), press(keepWish(hold))]);
    expect(await taken(hold)).toBe(OPEN);
    expect(sumsOf(hold.orderId)).toEqual(KEPT);
    expect(stepsOf(hold.orderId)).toHaveLength(1);
  });

  it("the money was taken and the ledger refuses it (row 17): a red line, and nothing half written", async () => {
    const hold = await held();
    await refusing(hold.orderId, "deposit_capture", async () => {
      expect(await press(keepWish(hold))).toEqual({ ok: true, what: "keep", amount: OPEN, inBooks: false });
    });
    expect(await readCardHold(engine, db(), shop.id, hold.orderId, hold.pageId, false)).toMatchObject({
      ok: true, page: { stands: "taken", taken: { amount: OPEN, inBooks: false } },
    });
    expect(sumsOf(hold.orderId)).toEqual([["deposit_hold", HELD]]);
    expect(redLines(hold.orderId)).toEqual(["hold_not_written"]);
  });
});

describe("the hold had ended (row 14)", () => {
  /** Seven days on, the bank has let it go: dated a minute ago. */
  const ranOut = () =>
    engineOn(world, {
      paymentsFor: (a) => {
        const real = world.paymentsFor(a);
        return {
          ...real,
          standing: async (ref: string) => {
            const answer = await real.standing(ref);
            if (!answer.ok || !answer.standing.hold) return answer;
            const { hold } = answer.standing;
            return {
              ok: true,
              standing: { ...answer.standing, state: "ran_out", open: [], hold: { ...hold, letGo: { amount: hold.amount, at: at(-1), why: "ran_out" } } },
            };
          },
        } as never;
      },
    });

  it("Keep on an old screen: nothing is taken, the step ends, the release is the system's", async () => {
    const hold = await held();
    world.faults.next("takeFromHold", { refuse: "hold_ended" });
    expect(await press(keepWish(hold), ranOut())).toEqual({ ok: false, reason: "hold_ended" });
    expect(stepsOf(hold.orderId)).toEqual([["keep", OPEN, "hold_ended"]]);
    expect(rowsOf(hold.orderId).map(([kind, amount, , , source]) => [kind, amount, source])).toEqual([
      ["deposit_hold", HELD, "provider"], ["deposit_release", HELD, "system"],
    ]);
    // Pressed once more: the books know it by now, and nothing is sent.
    expect(await press(keepWish(hold))).toEqual({ ok: false, reason: "hold_ended" });
  });
});

describe("other ends", () => {
  it("another part was taken in the provider's Dashboard: ours is not done", async () => {
    const hold = await held();
    world.faults.next("takeFromHold", { meanwhile: () => world.dashboard.takeFromHold(hold.ref, 100_000) });
    expect(await press(keepWish(hold))).toEqual({ ok: false, reason: "already_taken" });
    expect(await taken(hold)).toBe(100_000);
    expect(stepsOf(hold.orderId)).toEqual([["keep", OPEN, "already_taken"]]);
  });

  it("Check now names what was taken, not what was asked", async () => {
    const hold = await held();
    world.faults.next("takeFromHold", "line_cut_before");
    await press(keepWish(hold));
    world.dashboard.takeFromHold(hold.ref, 100_000);
    expect(await readCardHold(engine, db(), shop.id, hold.orderId, hold.pageId, true)).toMatchObject({
      ok: true, page: { stands: "taken", taken: { amount: 100_000, inBooks: true } },
    });
  });

  it("the key may not do this: the step ends, it is reported, and the next step is a new one", async () => {
    const hold = await held();
    world.faults.next("takeFromHold", { refuse: "not_allowed" });
    expect(await press(keepWish(hold), engine)).toEqual({ ok: false, reason: "not_allowed" });
    expect(engine.troubles).toEqual(["hold_refused:not_allowed"]);
    expect(await press(letGoWish(hold))).toMatchObject({ ok: true });
  });

  it("test money and real money never meet: nothing is sent", async () => {
    const hold = await held();
    const { step_id } = await askStep(shop.members.staff.db, shop, keep(hold));
    const { on, sent } = counted({ config: { ...engine.config, live: true } });
    expect(await doHoldStep(on, step_id!)).toEqual({ ok: false, reason: "failed" });
    expect([sent, on.troubles]).toEqual([[], ["wrong_site"]]);
  });

  it("unanswered for a day, and the hold still stands: never sent again; given up, and asked anew under a new key", async () => {
    const hold = await held();
    const { step_id } = await askStep(shop.members.staff.db, shop, letGo(hold));
    askedAgo(step_id!, DAY);
    const { on, sent } = counted();
    expect(await doHoldStep(on, step_id!)).toEqual({ ok: false, reason: "given_up" });
    expect(sent).toEqual([]);
    const other = await held();
    const old = await askStep(shop.members.staff.db, shop, letGo(other));
    askedAgo(old.step_id!, DAY);
    expect(await press(keepWish(other), on)).toMatchObject({ ok: true, what: "keep" });
    expect(sent).toEqual([`take ${OPEN}`]);
    expect(stepsOf(other.orderId)).toEqual([["let_go", HELD, "given_up"], ["keep", OPEN, "done"]]);
  });

  it("unanswered for a day, and it had happened: done, and nothing else is sent", async () => {
    const hold = await held();
    const { step_id } = await askStep(shop.members.staff.db, shop, keep(hold));
    world.dashboard.takeFromHold(hold.ref, OPEN);
    askedAgo(step_id!, DAY);
    const { on, sent } = counted();
    expect(await press(letGoWish(hold), on)).toEqual({ ok: true, what: "keep", amount: OPEN, inBooks: true });
    expect(sent).toEqual([]);
  });
});

describe("the card window", () => {
  const order = async () => {
    const orderId = await makeOrder(shop);
    await addCharge(shop, orderId, { total: OPEN, deposit: HELD });
    return orderId;
  };
  const ask = (orderId: string) => askCardHold(engine, db(), shop.id, orderId);

  it("a card page over the deposit with its QR code; pressed again it is the same page", async () => {
    const orderId = await order();
    const first = await ask(orderId);
    if (!first.ok) throw new Error(first.reason);
    expect(first).toMatchObject({ amount: HELD, currency: "THB" });
    expect(first.qr).toContain("<svg");
    expect(await ask(orderId)).toEqual(first);
    const [page] = JSON.parse(sqlValue(`select jsonb_agg(sent) from platform_private.payment_pages where order_id = '${orderId}';`));
    expect(page).toMatchObject({
      methods: ["card"],
      return_to: "http://localhost:3200/pay/back?held",
      back_to: "http://localhost:3200/pay/back",
      locale: "auto",
    });
    expect(page.title).toMatch(/^Deposit, order \d+$/);
  });

  const cash = async (orderId: string, amount: number) => {
    const { data } = await asStaff(shop.members.staff.db, "record_deposit", shop, {
      order_id: orderId, kind: "deposit_in", amount, method: "cash",
    });
    expect(data).toMatchObject({ ok: true });
  };
  const covers = (orderId: string) =>
    JSON.parse(sqlValue(`select jsonb_agg(jsonb_build_array(kind, amount, deposit_covers) order by kind)
      from platform.payments where order_id = '${orderId}';`)) as unknown;

  it("7,000.00 asked and 2,000.00 of it taken in cash: the page is over 5,000.00 (row 2)", async () => {
    const orderId = await makeOrder(shop);
    await addCharge(shop, orderId, { total: OPEN, deposit: 700_000 });
    await cash(orderId, 200_000);
    expect(await ask(orderId)).toMatchObject({ ok: true, amount: HELD });
  });

  it("nobody gives a card: the page closes by its time, and no row is written (row 4)", async () => {
    const orderId = await order();
    const page = await ask(orderId);
    if (!page.ok) throw new Error(page.reason);
    const real = await standingOf(engine, account, refOf(page.pageId));
    const later = engineOn(world, {
      paymentsFor: (a) => ({
        ...world.paymentsFor(a),
        standing: async () => ({ ok: true, standing: { ...real, state: "expired", open: [], page: { ...real.page, address: null } } }),
      }) as never,
    });
    expect(await readCardHold(later, db(), shop.id, orderId, page.pageId, true)).toMatchObject({ ok: true, page: { stands: "ended" } });
    expect(sumsOf(orderId)).toEqual([]);
  });

  it("cash is taken and the card held at the same moment: both stand, the hold covers nothing more, and it can go (row 16)", async () => {
    const orderId = await order();
    const page = await ask(orderId);
    if (!page.ok) throw new Error(page.reason);
    await cash(orderId, HELD);
    world.customer.pays(refOf(page.pageId), { method: "card" });
    expect(await readCardHold(engine, db(), shop.id, orderId, page.pageId, true)).toMatchObject({ ok: true, page: { stands: "held" } });
    expect(covers(orderId)).toEqual([["deposit_hold", HELD, 0], ["deposit_in", HELD, HELD]]);
    expect(await press(letGoWish({ orderId, pageId: page.pageId, ref: "" }))).toMatchObject({ ok: true });
  });

  it("take cash instead: the page is closed there first (row 3)", async () => {
    const orderId = await order();
    const page = await ask(orderId);
    if (!page.ok) throw new Error(page.reason);
    expect(await closeCardHold(engine, db(), shop.id, orderId, page.pageId)).toEqual({ ok: true });
    expect(pagesOf(orderId)[0].state).toBe("canceled");
    expect(await closeCardHold(engine, db(), shop.id, orderId, page.pageId)).toEqual({ ok: true });
  });

  it("the customer finishes in that same second: already_paid, and the books say held", async () => {
    const orderId = await order();
    const page = await ask(orderId);
    if (!page.ok) throw new Error(page.reason);
    world.faults.next("closePage", { meanwhile: () => world.customer.pays(refOf(page.pageId), { method: "card" }) });
    expect(await closeCardHold(engine, db(), shop.id, orderId, page.pageId)).toEqual({ ok: false, reason: "already_paid" });
    expect(sumsOf(orderId)).toEqual([["deposit_hold", HELD]]);
    expect(await readCardHold(engine, db(), shop.id, orderId, page.pageId, false)).toMatchObject({ ok: true, page: { stands: "held" } });
  });

  it("the hold stands already: cash instead is refused, and nothing is sent", async () => {
    const hold = await held();
    expect(await closeCardHold(engine, db(), shop.id, hold.orderId, hold.pageId)).toEqual({ ok: false, reason: "already_paid" });
    // The order may have been read a moment too early: the closing looks for itself.
    expect(await closeOrderPage(engine, hold.pageId)).toEqual({ ok: false, reason: "already_paid" });
    expect(stateOf(hold)).toBe("held");
  });

  it("no answer to the closing: not closed, so no cash; the same press again closes it", async () => {
    const orderId = await order();
    const page = await ask(orderId);
    if (!page.ok) throw new Error(page.reason);
    world.faults.next("closePage", "line_cut_before");
    expect(await closeCardHold(engine, db(), shop.id, orderId, page.pageId)).toEqual({ ok: false, reason: "no_answer" });
    expect(await closeCardHold(engine, db(), shop.id, orderId, page.pageId)).toEqual({ ok: true });
  });

  it("another order's page, or another member's shop: not allowed", async () => {
    const [mine, other] = [await order(), await order()];
    const page = await ask(other);
    if (!page.ok) throw new Error(page.reason);
    expect(await closeCardHold(engine, db(), shop.id, mine, page.pageId)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await readCardHold(engine, db(), shop.id, mine, page.pageId, true)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await askCardHold(engine, shop.members.mechanic.db as never, shop.id, mine)).toMatchObject({ ok: false, reason: "not_found" });
  });
});
