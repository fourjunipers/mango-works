/**
 * platform.undo_payment() (20270101004090) and another call at the same
 * moment: a cash close, both ways round; the day ending while it waits; two
 * undos; a refund. MONEY. Each outcome is forced: one session is held at a
 * gate with its work done and not committed, the undo is seen waiting for
 * it, then the gate opens.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeRequest, middayZone, type Preview, thb } from "./cash-clock";
import { exactlyOne } from "@mango/db/rows";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  orderWithRental,
  seenWaitingForLock,
  serviceClient,
  sqlBackground,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { addCharge, brokenInvariants, deadlocks, money } from "./ledger";
import { fitsMidday, FIXED_PLACES } from "../midday-zone";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let product: string;
let before: number;
let places = 0;
const tag = Math.random().toString(36).slice(2, 8);
const ZONE = middayZone(new Date(), FIXED_PLACES);

beforeAll(async () => {
  shop = await createTenant(`undo-race-${tag}`, {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  const made = await exactlyOne(
    serviceClient()
      .from("products")
      .insert({ tenant_id: shop.id, name: `Race ${tag}`, vehicle_type: "motorbike" })
      .select("id"),
  );
  if (made.error) throw made.error;
  product = made.data.id;
  before = deadlocks();
}, 180_000);

afterAll(async () => {
  try {
    expect(brokenInvariants(shop)).toEqual([]);
    expect(deadlocks()).toBe(before);
  } finally {
    await deleteTenant(shop);
  }
}, 180_000);

type Who = "staff" | "owner" | "manager";
type Said = Record<string, unknown> & { ok: boolean; reason?: string };
const as = (who: Who) =>
  `select set_config('request.jwt.claims', '${JSON.stringify({ sub: shop.members[who].id, role: "authenticated" })}', true); set local role authenticated;`;
const said = (out: string) =>
  JSON.parse(out.split("\n").find((l) => l.startsWith("{") && l.includes('"ok":'))!) as Said;
const call = async (who: Who, statement: string): Promise<Said> => {
  const { out, failed } = await sqlBackground(["begin;", as(who), statement, "commit;"].join("\n"));
  expect(failed).toBe("");
  return said(out);
};
/** Work done and held at a gate, not committed. */
async function held(work: string, marker: string) {
  const gate = await closedGate();
  const session = sqlBackground(["begin;", work, "reset role;", gate.wait(marker), "commit;"].join("\n"));
  await holding(marker, session);
  return async () => {
    await gate.open();
    const { out, failed } = await session;
    expect(failed).toBe("");
    return out;
  };
}
const mark = (name: string) => `undo-${name}-${tag}`;
const undoSql = (id: string, marker = "", key: string = randomUUID()) =>
  `select platform.undo_payment('${shop.id}', '${JSON.stringify({ payment_id: id, idempotency_key: key })}'::jsonb)${marker && ` /* ${marker} */`};`;
const closeSql = (request: unknown, marker = "") =>
  `select platform.close_cash('${shop.id}', '${JSON.stringify(request)}'::jsonb)${marker && ` /* ${marker} */`};`;

/** A place of its own, an order there that owes 7,500, and 5,000 typed on it. */
async function typedWrong(received?: string) {
  const made = await exactlyOne(
    serviceClient()
      .from("locations")
      .insert({ tenant_id: shop.id, name: `Race ${tag} ${++places}`, timezone: ZONE })
      .select("id"),
  );
  if (made.error) throw made.error;
  const location = made.data.id as string;
  const { orderId: order } = await orderWithRental(shop.id, {
    product_id: product,
    location_id: location,
    starts_at: "2035-02-01T03:00:00Z",
    ends_at: "2035-02-02T03:00:00Z",
  });
  await addCharge(shop, order, { total: thb(7500) });
  const paid = await call(
    "staff",
    `select platform.record_payment('${shop.id}', '${JSON.stringify({
      order_id: order,
      amount: thb(5000),
      method: "cash",
      idempotency_key: randomUUID(),
      ...(received ? { received_at: received } : {}),
    })}'::jsonb);`,
  );
  return { location, order, payment: paid.payment_id as string };
}
const preview = async (location: string) => {
  const { data, error } = await shop.members.staff.db.rpc(
    "cash_close_preview" as never,
    { p_tenant_id: shop.id, p_location_id: location } as never,
  );
  if (error) throw new Error(error.message);
  return data as unknown as Preview;
};
const undone = (payment: string) =>
  sqlValue(`select count(*) from platform.payments where refunds_payment_id = '${payment}';`);

describe("an undo and a cash close at the same moment", () => {
  it("the close first: the undo waits for it, and is then refused; the drawer counted 5,000 and the 5,000 stay", async () => {
    const at = await typedWrong();
    const request = closeRequest(await preview(at.location), at.location, thb(5000));
    const closing = await held(`${as("staff")} ${closeSql(request)}`, mark("a"));
    const undoing = call("owner", undoSql(at.payment, mark("b")));
    await seenWaitingForLock(mark("b"));
    expect(said(await closing())).toMatchObject({ ok: true, expected_cash: thb(5000) });
    expect(await undoing).toEqual({ ok: false, reason: "undo_cash_closed" });
    expect(undone(at.payment)).toBe("0");
    expect((await money(shop, at.order)).balance).toBe(thb(2500));
  });

  it("the undo first: the close waits for it, and then says that the figures changed; closed again, it expects nothing", async () => {
    const at = await typedWrong();
    const request = closeRequest(await preview(at.location), at.location, thb(5000));
    const undoing = await held(`${as("owner")} ${undoSql(at.payment)}`, mark("c"));
    const closing = call("staff", closeSql(request, mark("d")));
    await seenWaitingForLock(mark("d"));
    expect(said(await undoing())).toMatchObject({ ok: true });
    expect(await closing).toMatchObject({
      ok: false,
      reason: "figures_changed",
      figures: { cash_in: thb(5000), cash_refunds: thb(5000) },
    });
    const again = closeRequest(await preview(at.location), at.location, 0);
    expect(await call("staff", closeSql(again))).toMatchObject({
      ok: true,
      expected_cash: 0,
      difference: 0,
    });
  });
});

describe("over midnight", () => {
  it("the day that ended while the undo waited is over: it is judged with the locks in hand, not when the call began", async () => {
    // Paid three hours ago, at the same place's midday: today. While the undo
    // waits for the place's row, the place's clock is put where midnight lies
    // between that payment and now.
    const at = await typedWrong(new Date(Date.now() - 3 * 3_600_000).toISOString());
    const now = new Date();
    const here = FIXED_PLACES.findIndex((z) => z === ZONE);
    const night = [...FIXED_PLACES.keys()]
      .map((i) => (here + i) % FIXED_PLACES.length)
      .map((i) => FIXED_PLACES[i])
      .find((z) => {
        const hour = Number(
          new Intl.DateTimeFormat("en-US", { timeZone: z, hourCycle: "h23", hour: "numeric" }).format(now),
        );
        return hour === 1;
      })!;
    expect(night).toBeDefined();
    expect(fitsMidday(ZONE, now)).toBe(true);
    const moving = await held(
      `update platform.locations set timezone = '${night}' where id = '${at.location}';`,
      mark("e"),
    );
    const undoing = call("owner", undoSql(at.payment, mark("f")));
    await seenWaitingForLock(mark("f"));
    await moving();
    expect(await undoing).toEqual({ ok: false, reason: "undo_day_over" });
    expect(undone(at.payment)).toBe("0");
  });

  it("the clock is read once, after both rows are held", () => {
    const text = sqlValue(
      "select prosrc from pg_proc where oid = 'platform.undo_payment(uuid,jsonb)'::regprocedure;",
    );
    const reads = text.split("clock_timestamp()");
    expect(reads).toHaveLength(2);
    expect(reads[0].match(/for no key update/g)).toHaveLength(2);
    expect(reads[1]).not.toContain("for no key update");
  });
});

describe("two at the order at the same moment", () => {
  it("two people undo it: once; the second is told it is undone already", async () => {
    const at = await typedWrong();
    const first = await held(`${as("owner")} ${undoSql(at.payment)}`, mark("g"));
    const second = call("manager", undoSql(at.payment, mark("h")));
    await seenWaitingForLock(mark("h"));
    expect(said(await first())).toMatchObject({ ok: true });
    expect(await second).toEqual({ ok: false, reason: "undo_already" });
    expect(undone(at.payment)).toBe("1");
    expect((await money(shop, at.order)).balance).toBe(thb(7500));
  });

  it("the same press twice: once, and both get the same row", async () => {
    const at = await typedWrong();
    const key = randomUUID();
    const first = await held(`${as("owner")} ${undoSql(at.payment, "", key)}`, mark("i"));
    const second = call("owner", undoSql(at.payment, mark("j"), key));
    await seenWaitingForLock(mark("j"));
    const made = said(await first());
    expect(await second).toEqual({ ...made, repeat: true });
    expect(undone(at.payment)).toBe("1");
  });

  it("a refund of it first: the undo waits and is refused, and only the refund stands", async () => {
    const at = await typedWrong();
    const refund = `select platform.record_refund('${shop.id}', '${JSON.stringify({
      order_id: at.order,
      amount: thb(4500),
      method: "cash",
      payment_id: at.payment,
      owed_again: thb(4500),
      idempotency_key: randomUUID(),
    })}'::jsonb);`;
    const refunding = await held(`${as("manager")} ${refund}`, mark("k"));
    const undoing = call("owner", undoSql(at.payment, mark("l")));
    await seenWaitingForLock(mark("l"));
    expect(said(await refunding())).toMatchObject({ ok: true });
    expect(await undoing).toEqual({ ok: false, reason: "undo_has_refund" });
    expect((await money(shop, at.order)).balance).toBe(thb(7000));
  });

  it("the undo first: the refund waits, and finds nothing left to give back", async () => {
    const at = await typedWrong();
    const undoing = await held(`${as("owner")} ${undoSql(at.payment)}`, mark("m"));
    const refunding = call(
      "manager",
      `select platform.record_refund('${shop.id}', '${JSON.stringify({
        order_id: at.order,
        amount: thb(500),
        method: "cash",
        payment_id: at.payment,
        owed_again: thb(500),
        idempotency_key: randomUUID(),
      })}'::jsonb) /* ${mark("n")} */;`,
    );
    await seenWaitingForLock(mark("n"));
    expect(said(await undoing())).toMatchObject({ ok: true });
    expect(await refunding).toMatchObject({ ok: false, reason: "refund_exceeds_payment" });
    expect((await money(shop, at.order)).balance).toBe(thb(7500));
  });
});
