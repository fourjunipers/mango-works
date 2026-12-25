/**
 * The deposit as a hold on a card, the database's side (migration
 * 20270101003960; card-hold-and-pay-when-booking.md, part A). Amounts in
 * satang. What a second session does meanwhile is in card-hold-races.test.ts,
 * what is sent to the provider in payment-engine-hold.test.ts, and what the
 * page asks after a hold ran out in payment-engine-deposit.test.ts.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lookAtPage } from "@/lib/payments/look";
import { readOrderPayments } from "@/lib/payments/order";
import { askedAgo, askStep, HELD, type Held, heldOrder, keep, letGo, mayRefund, OPEN, stepsOf, THAI } from "./card-hold";
import { callPublic } from "./files";
import { anonClient, createTenant, deleteTenant, serviceClient, sqlValue, type TestTenant } from "./helpers";
import { addCharge, asStaff, brokenInvariants, ledger, serverPays } from "./ledger";
import { archiveOrder, cancel } from "./order-status";
import { openAccount, rowsOf, SECRET, server, sumsOf, withPaymentsSecret } from "./payment-books";
import { engineOn, newWorld, standingOf, type TestEngine, type World } from "./payment-engine";

vi.setConfig({ testTimeout: 60_000 });

let shop: TestTenant;
let account: string;
let world: World;
let engine: TestEngine;

withPaymentsSecret();
beforeAll(async () => {
  shop = await createTenant("card-hold", THAI);
  account = openAccount(shop);
});
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});
beforeEach(() => {
  world = newWorld();
  engine = engineOn(world);
  mayRefund(shop, true);
});

const held = (open?: number) => heldOrder(engine, world, shop, open);
const asked = (request: unknown, who: "owner" | "staff" | "mechanic" | "driver" = "staff") =>
  askStep(shop.members[who].db, shop, request);
const pageOf = async ({ orderId, pageId }: Held) => {
  const read = await readOrderPayments(shop.members.staff.db as never, shop.id, orderId);
  if (!read || read === "not_allowed") throw new Error(String(read));
  return read.pages.find((p) => p.id === pageId)!;
};
const done = async (stepId: string, code: string) =>
  (await server("hold_step_done", { p_step_id: stepId, p_code: code })).data;

describe("what the order says of a hold", () => {
  it("when it ends: the provider's own moment, not the page's", async () => {
    const hold = await held();
    const { hold: theirs, page } = await standingOf(engine, account, hold.ref);
    const ours = await pageOf(hold);
    expect(Date.parse(ours.hold_ends_at!)).toBe(Date.parse(theirs!.endsAt));
    expect(Date.parse(ours.hold_ends_at!)).toBeGreaterThan(Date.parse(page.closesAt));
    expect(ours.step).toBeNull();
  });

  it("a later answer with another end is taken over", async () => {
    const hold = await held();
    const ends = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const other = engineOn(world, {
      paymentsFor: (a) => {
        const real = world.paymentsFor(a);
        return {
          ...real,
          standing: async (ref: string) => {
            const answer = await real.standing(ref);
            if (answer.ok) answer.standing.hold!.endsAt = ends;
            return answer;
          },
        } as never;
      },
    });
    expect(await lookAtPage(other, hold.pageId)).toMatchObject({ ok: true, state: "held" });
    expect(Date.parse((await pageOf(hold)).hold_ends_at!)).toBe(Date.parse(ends));
  });

  it("a step that is asked for and not answered; none once it has ended", async () => {
    const hold = await held();
    const { step_id } = await asked(keep(hold));
    expect((await pageOf(hold)).step).toEqual({ what: "keep", amount: OPEN });
    expect(await done(step_id!, "too_much")).toEqual({ ok: true, outcome: "too_much" });
    expect((await pageOf(hold)).step).toBeNull();
  });
});

describe("staff can't keep a card hold by hand", () => {
  it("card_hold, and nothing is written; a deposit in cash is kept as before", async () => {
    const hold = await held();
    const source = sqlValue(`select id from platform.payments where order_id = '${hold.orderId}' and kind = 'deposit_hold';`);
    const capture = { order_id: hold.orderId, kind: "deposit_capture", amount: 1000 };
    for (const who of ["staff", "owner"] as const)
      expect(
        (await asStaff(shop.members[who].db, "record_deposit", shop, { ...capture, deposit_source_id: source })).data,
      ).toEqual({ ok: false, reason: "card_hold" });
    expect(sumsOf(hold.orderId)).toEqual([["deposit_hold", HELD]]);

    const cash = await asStaff(shop.members.staff.db, "record_deposit", shop, {
      order_id: hold.orderId, kind: "deposit_in", amount: 5000, method: "cash",
    });
    expect(cash.data).toMatchObject({ ok: true });
    expect(
      (await asStaff(shop.members.staff.db, "record_deposit", shop, { ...capture, deposit_source_id: cash.data!.payment_id })).data,
    ).toMatchObject({ ok: true });
  });

  it("another shop's hold is no more than an unknown one; the server's own row passes", async () => {
    const other = await createTenant("card-hold-other", THAI);
    try {
      const hold = await held();
      const source = sqlValue(`select id from platform.payments where order_id = '${hold.orderId}' and kind = 'deposit_hold';`);
      const capture = { order_id: hold.orderId, kind: "deposit_capture", amount: 1000, deposit_source_id: source };
      expect((await asStaff(other.members.owner.db, "record_deposit", other, capture)).data).toEqual({ ok: false, reason: "not_found" });
      expect(
        (await ledger(serviceClient(), "record_deposit", shop, {
          ...capture, source: "system", received_at: new Date().toISOString(),
        })).data,
      ).toMatchObject({ ok: true });
    } finally {
      await deleteTenant(other);
    }
  });
});

describe("asking for a step", () => {
  it("keep 2,900.00 of 5,000.00: one step, no money yet; the same again is the same step", async () => {
    const hold = await held();
    const first = await asked(keep(hold));
    expect(first).toEqual({ ok: true, step_id: expect.any(String), what: "keep", amount: OPEN });
    expect(await asked(keep(hold))).toEqual(first);
    expect(stepsOf(hold.orderId)).toEqual([["keep", OPEN, null]]);
    expect(sumsOf(hold.orderId)).toEqual([["deposit_hold", HELD]]);
    expect(sqlValue(`select asked_by from platform_private.hold_steps where id = '${first.step_id}';`)).toBe(
      shop.members.staff.id,
    );
  });

  it("never more than is open, never more than is held", async () => {
    const hold = await held();
    expect(await asked(keep(hold, 350_000))).toEqual({ ok: false, reason: "overpayment", open: OPEN });
    const more = await held(620_000);
    const shown = { held: HELD, open: 620_000 };
    expect(await asked(keep(more, HELD + 1, shown))).toEqual({ ok: false, reason: "deposit_exceeded", left: HELD });
    expect(await asked(keep(more, HELD, shown))).toMatchObject({ ok: true, amount: HELD });
    expect(stepsOf(hold.orderId)).toEqual([]);
  });

  it("nothing open: nothing can be kept, and the hold can be let go", async () => {
    const hold = await held();
    await serverPays(shop, hold.orderId, OPEN);
    expect(await asked(keep(hold, 1, { held: HELD, open: 0 }))).toEqual({ ok: false, reason: "overpayment", open: 0 });
    expect(await asked(letGo(hold))).toMatchObject({ ok: true, what: "let_go", amount: HELD });
  });

  it("the window showed other numbers: order_changed, and no step", async () => {
    const hold = await held();
    await serverPays(shop, hold.orderId, 80_000);
    expect(await asked(keep(hold))).toEqual({ ok: false, reason: "order_changed", held: HELD, open: 210_000 });
    expect(stepsOf(hold.orderId)).toEqual([]);
  });

  it("paid in cash while the step was unanswered: the same step isn't sent again for it", async () => {
    const hold = await held();
    expect(await asked(keep(hold))).toMatchObject({ ok: true });
    await serverPays(shop, hold.orderId, OPEN);
    expect(await asked(keep(hold))).toEqual({ ok: false, reason: "order_changed", held: HELD, open: 0 });
  });

  it("credit on the order is used up first", async () => {
    const hold = await held();
    await serverPays(shop, hold.orderId, OPEN + 50_000);
    await addCharge(shop, hold.orderId, { kind: "difference", total: 80_000 });
    expect(await asked(keep(hold, 30_000, { held: HELD, open: 30_000 }))).toMatchObject({ ok: true, amount: 30_000 });
  });

  it("who: keeping is for who may refund, letting go for everybody who takes money", async () => {
    const hold = await held();
    mayRefund(shop, false);
    expect(await asked(keep(hold))).toEqual({ ok: false, reason: "not_allowed" });
    for (const who of ["mechanic", "driver"] as const)
      for (const request of [keep(hold), letGo(hold)])
        expect(await asked(request, who)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await asked(keep(hold), "owner")).toMatchObject({ ok: true });
    expect(await asked(letGo(await held()))).toMatchObject({ ok: true });
  });

  it("one unanswered step at a time; after a refusal the next may be asked", async () => {
    const hold = await held();
    const { step_id } = await asked(keep(hold));
    const open = { ok: false, reason: "step_open", what: "keep", amount: OPEN };
    expect(await asked(letGo(hold))).toEqual(open);
    expect(await asked(keep(hold, 100_000))).toEqual(open);
    expect(await done(step_id!, "too_much")).toMatchObject({ ok: true });
    expect(await asked(letGo(hold))).toMatchObject({ ok: true, what: "let_go" });
    expect(stepsOf(hold.orderId)).toEqual([["keep", OPEN, "too_much"], ["let_go", HELD, null]]);
  });

  it("unanswered for more than a day: neither the same nor another, but settle that one first", async () => {
    const hold = await held();
    const { step_id } = await asked(keep(hold));
    askedAgo(step_id!, 23);
    expect(await asked(keep(hold))).toMatchObject({ ok: true, step_id });
    askedAgo(step_id!, 25);
    for (const request of [keep(hold), letGo(hold)])
      expect(await asked(request)).toEqual({ ok: false, reason: "step_old", step_id });
  });

  it("a hold that stands no longer, or never did", async () => {
    const hold = await held();
    world.dashboard.letGoHold(hold.ref);
    expect(await lookAtPage(engine, hold.pageId)).toMatchObject({ ok: true, state: "let_go" });
    for (const request of [keep(hold), letGo(hold)])
      expect(await asked(request)).toEqual({ ok: false, reason: "not_held", state: "let_go" });
  });

  it("a canceled order: its hold stands, it isn't archived while it does, and it can still be let go", async () => {
    const hold = await held();
    const { db } = shop.members.owner;
    expect((await cancel(db, shop, hold.orderId)).data).toMatchObject({ ok: true });
    expect((await pageOf(hold)).state).toBe("held");
    expect(sumsOf(hold.orderId)).toEqual([["deposit_hold", HELD]]);
    const archived = await archiveOrder(db, shop, hold.orderId);
    expect(archived.data).toEqual({ ok: false, reason: "deposit_held" });
    expect(await asked(letGo(hold))).toMatchObject({ ok: true });
  });

  it("a hold the ledger doesn't have: nothing is kept from it, letting go is fine", async () => {
    const hold = await held();
    sqlValue(`update platform_private.payment_pages set hold_ref = 'unknown' where id = '${hold.pageId}';`);
    expect(await asked(keep(hold))).toEqual({ ok: false, reason: "not_in_books" });
    expect(await asked(letGo(hold))).toMatchObject({ ok: true });
  });

  it("another order's page, an unknown one, another shop's: not found", async () => {
    const [hold, other] = [await held(), await held()];
    expect(await asked({ ...letGo(hold), page_id: other.pageId })).toEqual({ ok: false, reason: "not_found" });
    expect(await asked({ ...letGo(hold), page_id: randomUUID() })).toEqual({ ok: false, reason: "not_found" });
    const stranger = await createTenant("card-hold-stranger", THAI);
    try {
      const { db } = stranger.members.owner;
      expect(await askStep(db, stranger, letGo(hold))).toEqual({ ok: false, reason: "not_found" });
      expect(await askStep(db, shop, letGo(hold))).toEqual({ ok: false, reason: "not_allowed" });
    } finally {
      await deleteTenant(stranger);
    }
  });

  it("a request that isn't one is refused", async () => {
    const hold = await held();
    for (const wrong of [
      null, [], "keep", {}, { ...letGo(hold), amount: 1 }, { ...letGo(hold), what: "take" }, { ...letGo(hold), page_id: "x" },
      keep(hold, 0), keep(hold, -1), keep(hold, 1.5), { ...keep(hold), shown: undefined }, { ...keep(hold), shown: { held: HELD } },
      { ...keep(hold), more: 1 },
    ])
      expect(await asked(wrong), JSON.stringify(wrong)).toEqual({ ok: false, reason: "bad_input" });
    expect(stepsOf(hold.orderId)).toEqual([]);
  });
});

describe("our server's two doors", () => {
  it("what to do: the step and its page; old after a day", async () => {
    const hold = await held();
    const { step_id } = await asked(keep(hold));
    const read = async () => (await server("hold_step", { p_step_id: step_id })).data;
    expect(await read()).toMatchObject({
      ok: true, step_id, what: "keep", amount: OPEN, outcome: null, old: false,
      page: { ok: true, page_id: hold.pageId, provider_ref: hold.ref, state: "held" },
    });
    askedAgo(step_id!, 25);
    expect(await read()).toMatchObject({ old: true });
    expect((await server("hold_step", { p_step_id: randomUUID() })).data).toEqual({ ok: false, reason: "not_found" });
  });

  it("'done' only when the books say so; an end is never changed", async () => {
    const hold = await held();
    const { step_id } = await asked(keep(hold));
    expect(await done(step_id!, "done")).toEqual({ ok: false, reason: "not_yet" });
    world.dashboard.takeFromHold(hold.ref, OPEN);
    await lookAtPage(engine, hold.pageId);
    expect(await done(step_id!, "done")).toEqual({ ok: true, outcome: "done" });
    expect(await done(step_id!, "hold_ended")).toEqual({ ok: true, outcome: "done" });
    expect(await done(randomUUID(), "done")).toEqual({ ok: false, reason: "not_found" });
  });

  it("given up only when it is old, and somebody has looked since", async () => {
    const hold = await held();
    const { step_id } = await asked(keep(hold));
    expect(await done(step_id!, "given_up")).toEqual({ ok: false, reason: "not_yet" });
    askedAgo(step_id!, 25);
    sqlValue(`update platform_private.payment_pages set asked_at = now() - interval '2 hours' where id = '${hold.pageId}';`);
    expect(await done(step_id!, "given_up")).toEqual({ ok: false, reason: "not_yet" });
    await lookAtPage(engine, hold.pageId);
    expect(await done(step_id!, "given_up")).toEqual({ ok: true, outcome: "given_up" });
  });

  it("no other word is an end", async () => {
    const { step_id } = await asked(letGo(await held()));
    for (const code of ["no_answer", "busy", "", null])
      expect((await server("hold_step_done", { p_step_id: step_id, p_code: code })).error, String(code)).not.toBeNull();
  });

  it("only our server, with the secret, by POST", async () => {
    const { step_id } = await asked(letGo(await held()));
    for (const [fn, args] of [["hold_step", {}], ["hold_step_done", { p_code: "too_much" }]] as const) {
      const all = { p_step_id: step_id, ...args };
      for (const secret of [null, "", "0".repeat(64)])
        expect((await server(fn, all, secret)).error).toMatchObject({ code: "42501" });
      for (const client of [shop.members.owner.db, serviceClient()])
        expect((await callPublic(client, fn, { p_secret: SECRET, ...all })).error).toMatchObject({ code: "42501" });
      expect((await callPublic(anonClient(), fn, { p_secret: SECRET, ...all })).error).toBeNull();
    }
    const { error } = await anonClient().rpc("ask_hold_step" as never, { p_tenant_id: shop.id, p_request: {} } as never);
    expect(error).toMatchObject({ code: "42501" });
  });

  it("no API role reads the steps", () => {
    for (const role of ["anon", "authenticated", "service_role"])
      for (const right of ["select", "insert", "update", "delete"])
        expect(sqlValue(`select has_table_privilege('${role}', 'platform_private.hold_steps', '${right}');`)).toBe("f");
  });

  it("a step goes with its shop, and holds no money: the ledger's rows are the hold's alone", async () => {
    const hold = await held();
    await asked(letGo(hold));
    expect(rowsOf(hold.orderId)).toHaveLength(1);
  });
});
