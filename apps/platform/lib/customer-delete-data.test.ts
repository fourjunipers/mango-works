import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({ on: false }));
vi.mock("./files/config", () => ({ filesConfig: () => (storage.on ? {} : null) }));

/** The delete page's read, and the delete call's answers and errors, with a stand-in client. */
vi.mock("server-only", () => ({}));
const { photosOnTheirWay, readDeleteCustomer, sendDelete, wasDeleted } = await import("./customer-delete-data");
const { afterLostDelete, deleteReasons, moneyKey } = await import("./customer-delete");
const { nothingWritten } = await import("./customer-write");

const ID = "00000000-0000-4000-8000-0000000000c1";
const AT = "2026-12-22T03:00:00.123456+00:00";
const row = (more: Record<string, unknown> = {}) => ({
  id: ID, full_name: "Ann Demo", updated_at: AT, do_not_rent: false, archived_at: null,
  merged_into_id: null, anonymised_at: null, ...more,
});
type Answer = { data?: unknown; count?: number | null; error: { code?: string; message: string } | null };
type Client = Parameters<typeof readDeleteCustomer>[0];
const client = (customers: Answer, orders: Answer = { count: 2, error: null }) => {
  const from = (table: string) => {
    const builder = {
      select: () => builder, eq: () => builder,
      then: (resolve: (v: unknown) => unknown) => resolve(table === "customers" ? customers : orders),
    };
    return builder;
  };
  return { from } as unknown as Client;
};
const found = (more = {}): Answer => ({ data: [row(more)], error: null });
const failed = (code?: string): Answer => ({ data: null, count: null, error: { code, message: "boom Ann" } });

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  storage.on = false;
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  expect(JSON.stringify(log.mock.calls)).not.toContain("Ann");
  log.mockRestore();
});

describe("the page's read", () => {
  it("the customer, with updated_at as it came and every order counted; no detail that isn't shown", async () => {
    expect(await readDeleteCustomer(client(found({ do_not_rent: true, archived_at: "x" })), "t1", ID)).toEqual({
      ok: true,
      customer: { id: ID, name: "Ann Demo", updatedAt: AT, doNotRent: true, archived: true, orders: 2 },
    });
  });

  it("a read that fails knows nothing of a delete, the customer's or the orders' count", async () => {
    for (const code of [undefined, "", "08006", "57014", "55P03", "XX000", "PGRST000"]) {
      expect(await readDeleteCustomer(client(failed(code)), "t1", ID), `customer ${code}`).toEqual({ ok: false, reason: "read_failed" });
      expect(await readDeleteCustomer(client(found(), failed(code)), "t1", ID), `orders ${code}`).toEqual({ ok: false, reason: "read_failed" });
    }
    expect(await readDeleteCustomer(client(found(), { count: null, error: null }), "t1", ID)).toEqual({ ok: false, reason: "read_failed" });
    expect(await readDeleteCustomer(client(failed("42501")), "t1", ID)).toEqual({ ok: false, reason: "not_allowed" });
  });

  it("nobody, merged, deleted: said without the count", async () => {
    const none = failed("08006");
    expect(await readDeleteCustomer(client({ data: [], error: null }, none), "t1", ID)).toEqual({ ok: false, reason: "not_found" });
    expect(await readDeleteCustomer(client(found({ merged_into_id: "k1" }), none), "t1", ID)).toEqual({ ok: false, reason: "merged", mergedInto: "k1" });
    expect(await readDeleteCustomer(client(found({ anonymised_at: "x" }), none), "t1", ID)).toEqual({ ok: false, reason: "anonymised" });
  });

  it("the list's line: only for a customer the database says is deleted", async () => {
    expect(await wasDeleted(client(found({ anonymised_at: "x" })), "t1", ID)).toBe(true);
    expect(await wasDeleted(client(found()), "t1", ID)).toBe(false);
    expect(await wasDeleted(client({ data: [], error: null }), "t1", ID)).toBe(false);
    expect(await wasDeleted(client(failed("08006")), "t1", ID)).toBe(false);
  });
});

const money = (owed = 50_000, count = 1) => ({
  ok: false, reason: "money_open", count,
  orders: [{ id: "o1", number: 7, currency: "THB", owed, credit: 0 }],
});
const shown = (owed = 50_000, count = 1) => ({ count, orders: [{ id: "o1", number: 7, currency: "THB", owed, credit: 0 }] });
function caller(...answers: (object | { error: { code?: string; message: string } })[]) {
  const rpc = vi.fn();
  for (const answer of answers) rpc.mockResolvedValueOnce("error" in answer ? { data: null, ...answer } : { data: answer, error: null });
  const send = (accepted: string | null = null) =>
    sendDelete({ rpc } as unknown as Client, "t1", { customerId: ID, expectedUpdatedAt: AT, accepted });
  return { rpc, send };
}
const sent = (acknowledge_money: boolean) => [
  "anonymise_customer",
  { p_tenant_id: "t1", p_request: { customer_id: ID, expected_updated_at: AT, acknowledge_money } },
];

describe("the documents", () => {
  const withFiles = (answer: unknown) => ({ ...client(found()), rpc: async () => answer }) as unknown as Client;
  const files = (n: number) => ({ data: { ok: true, files: [...Array.from({ length: n }, (_, i) => ({ id: `f${i}`, state: "ready" })), { id: "x", state: "failed" }, { id: "y", state: "uploading" }, { id: "z", state: "ready", problem: "not_in_drive" }] }, error: null });

  it("how many photos in Drive go, only while file storage is on; one that can't be counted is no page", async () => {
    storage.on = true;
    expect(await readDeleteCustomer(withFiles(files(2)), "t1", ID)).toMatchObject({ ok: true, customer: { photos: 2 } });
    expect(await readDeleteCustomer(withFiles({ data: null, error: { message: "x" } }), "t1", ID)).toEqual({ ok: false, reason: "read_failed" });
    storage.on = false;
    const off = await readDeleteCustomer(withFiles(files(2)), "t1", ID);
    expect(off.ok && "photos" in off.customer).toBe(false);
  });

  it("files_left is handed on; none is no line, and none said is not known", async () => {
    storage.on = true;
    expect(await caller({ ok: true, id: ID, files_left: 2 }).send()).toEqual({ ok: true, filesLeft: 2 });
    expect(await caller({ ok: true, id: ID, files_left: 0 }).send()).toEqual({ ok: true });
    for (const files_left of [undefined, "2", -1]) expect(await caller({ ok: true, id: ID, files_left }).send()).toEqual({ ok: true, filesLeft: null });
    storage.on = false;
    expect(await caller({ ok: true, id: ID, files_left: 2 }).send()).toEqual({ ok: true });
  });

  it("the list's line afterwards counts this customer's only, from the database", async () => {
    const waiting = (rows: object[]) => ({ rpc: async () => ({ data: { ok: true, files: rows }, error: null }) }) as unknown as Client;
    const row = { record_kind: "customer", record_id: ID };
    storage.on = true;
    expect(await photosOnTheirWay(waiting([row, row, { ...row, record_id: "other" }]), "t1", ID)).toBe(2);
    expect(await photosOnTheirWay({ rpc: async () => ({ data: null, error: { message: "x" } }) } as unknown as Client, "t1", ID), "a list that can't be read").toBeNull();
    storage.on = false;
    expect(await photosOnTheirWay(waiting([row]), "t1", ID)).toBe(0);
  });
});

describe("the call", () => {
  it("asks first with nothing acknowledged, updated_at to the microsecond", async () => {
    const { rpc, send } = caller({ ok: true, id: ID });
    expect(await send(moneyKey(shown()))).toEqual({ ok: true });
    expect(rpc.mock.calls).toEqual([sent(false)]);
  });

  it("money is acknowledged only when exactly what was shown was ticked", async () => {
    const same = caller(money(), { ok: true, id: ID });
    expect(await same.send(moneyKey(shown()))).toEqual({ ok: true });
    expect(same.rpc.mock.calls).toEqual([sent(false), sent(true)]);
    for (const [now, ticked] of [
      [money(), null],
      [money(60_000), moneyKey(shown())],
      [money(50_000, 51), moneyKey(shown())],
      [{ ...money(), orders: [{ ...money().orders[0], id: "o2" }] }, moneyKey(shown())],
      [{ ...money(), orders: [{ ...money().orders[0], currency: "USD" }] }, moneyKey(shown())],
      [{ ...money(), orders: [{ ...money().orders[0], owed: 0, credit: 50_000 }] }, moneyKey(shown())],
    ] as const) {
      const { rpc, send } = caller(now);
      expect(await send(ticked)).toEqual({ ok: false, reason: "money_open", money: { count: now.count, orders: now.orders } });
      expect(rpc.mock.calls).toEqual([sent(false)]);
    }
  });

  it("open orders and deposits, a state by the name the order page gives it", async () => {
    expect(
      await caller({
        ok: false, reason: "has_open_orders", count: 60,
        orders: [{ id: "o1", number: 7, state: "new" }, { id: "o2", number: 8, state: "picked_up" }, { id: "o3", number: 9, state: "later" }],
      }).send(),
    ).toEqual({
      ok: false, reason: "has_open_orders",
      open: { count: 60, orders: [{ id: "o1", number: 7, status: "held" }, { id: "o2", number: 8, status: "picked_up" }, { id: "o3", number: 9, status: null }] },
    });
    expect(
      await caller({ ok: false, reason: "deposit_held", count: 1, orders: [{ id: "o1", number: 7, currency: "JPY", deposit_held: 3000, holds_open: 0 }] }).send(),
    ).toEqual({ ok: false, reason: "deposit_held", deposits: { count: 1, orders: [{ id: "o1", number: 7, currency: "JPY", deposit: 3000, hold: 0 }] } });
  });

  it("a list that can't be read is never acknowledged", async () => {
    for (const orders of [undefined, [], [{ id: "o1" }], [{ ...money().orders[0], owed: "50000" }]]) {
      const { rpc, send } = caller({ ...money(), orders });
      expect(await send(moneyKey(shown()))).toEqual({ ok: false, reason: "server_error" });
      expect(rpc).toHaveBeenCalledTimes(1);
    }
  });

  it("every other refusal is its own reason; merged says into whom", async () => {
    for (const reason of ["not_found", "anonymised", "stale"])
      expect(await caller({ ok: false, reason }).send()).toEqual({ ok: false, reason });
    expect(await caller({ ok: false, reason: "merged", merged_into: "k1" }).send()).toEqual({ ok: false, reason: "merged", mergedInto: "k1" });
    expect(await caller({ ok: false, reason: "never heard of" }).send()).toEqual({ ok: false, reason: "server_error" });
  });

  it("only the errors known to write nothing say so; any other may have deleted, at the first question and the second", async () => {
    const reasons = {
      "55P03": "try_again", "57014": "try_again", "40P01": "try_again", "42501": "not_allowed", "22023": "invalid",
      P0001: "server_error", PGRST202: "not_available", "42883": "not_available",
    };
    expect(Object.keys(nothingWritten).sort()).toEqual(Object.keys(reasons).sort());
    for (const [code, reason] of Object.entries(reasons)) {
      const error = { code, message: "Ann" };
      expect(await caller({ error }).send(), code).toEqual({ ok: false, reason });
      expect(await caller(money(), { error }).send(moneyKey(shown())), code).toEqual({ ok: false, reason });
    }
    for (const code of [undefined, "", "08006", "PGRST000", "PGRST301", "XX000", "42703"]) {
      const error = { code, message: "fetch failed Ann" };
      expect(await caller({ error }).send(), String(code)).toEqual({ ok: false, reason: "no_answer" });
      expect(await caller(money(), { error }).send(moneyKey(shown())), String(code)).toEqual({ ok: false, reason: "no_answer" });
    }
    for (const odd of [null, "ok", { id: ID }, { ok: "true" }]) {
      const rpc = vi.fn().mockResolvedValue({ data: odd, error: null });
      expect(await sendDelete({ rpc } as unknown as Client, "t1", { customerId: ID, expectedUpdatedAt: AT, accepted: null })).toEqual({ ok: false, reason: "no_answer" });
    }
  });
});

it("after a lost answer: deleted means that it is done; what the database read under its lock stands; the rest is unsure", () => {
  const definite = ["not_found", "merged", "stale", "has_open_orders", "deposit_held", "money_open"];
  for (const reason of deleteReasons) {
    const refusal = { ok: false, reason } as const;
    expect(afterLostDelete(refusal, false)).toEqual(refusal);
    expect(afterLostDelete(refusal, true), reason).toEqual(
      reason === "anonymised" ? { ok: true } : definite.includes(reason) ? refusal : { ...refusal, unsure: true },
    );
  }
});
