/**
 * platform.take_order_money() (20270101003690): the rental and its deposit
 * in ONE call, stored both or neither. MONEY.
 *
 * It calls the ledger's two cores and copies none of their rules, so where a
 * rule is the cores' own ("a hold that has run out", "an archived order")
 * the test asks today's two functions on a twin order and expects the same
 * answer: a change in the cores changes both sides here.
 *
 * Two at the same moment: take-order-money-races.test.ts. The numbers the
 * window showed (20270101003745): take-order-money-shown.test.ts.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeRequest, middayZone, type Preview } from "./cash-clock";
import {
  anonClient,
  createTenant,
  deleteTenant,
  randomDayAhead,
  serviceClient,
  sql,
  type Db,
  type TestTenant,
} from "./helpers";
import {
  addCharge,
  asStaff,
  brokenInvariants,
  type Called,
  makeOrder,
  money,
  payments,
  serverPays,
  setChargeStatus,
  taken,
} from "./ledger";
import { order, pickUp, runOut, statusOf, vehicle } from "./order-status";
import { BANGKOK, brokenChecks, papers, papersList, switchOn } from "./papers";
import { figuresOf, part, rowsOf, take, tookIt } from "./take-order-money";

let shop: TestTenant;
let other: TestTenant;
let staff: Db;

const RENTAL = 75_000;
const DEPOSIT = 200_000;

beforeAll(async () => {
  [shop, other] = await Promise.all([
    createTenant("one-pay", BANGKOK),
    createTenant("one-pay-b", BANGKOK),
  ]);
  staff = shop.members.staff.db;
}, 120_000);

afterAll(async () => {
  try {
    for (const tenant of [shop, other])
      if (tenant) expect(brokenInvariants(tenant)).toEqual([]);
  } finally {
    await Promise.all([deleteTenant(shop), deleteTenant(other)]);
  }
}, 120_000);

/** An order with one open charge. */
async function owing(total = RENTAL, status = "booked", tenant = shop) {
  const id = await makeOrder(tenant, status);
  await addCharge(tenant, id, { total, groups: [[700, total]] });
  return id;
}

/** The request of the window: 750 and 2,000 in cash. */
const both = (orderId: string, more: Record<string, unknown> = {}) => ({
  order_id: orderId,
  method: "cash",
  rental: part(RENTAL),
  deposit: part(DEPOSIT),
  ...more,
});

const BOTH_ROWS = [`deposit_in cash ${DEPOSIT}`, `payment cash ${RENTAL}`];

describe("both parts in one call", () => {
  it("750 and 2,000 in cash: two rows, by the member, at one moment; the rental settled, the deposit held and in no balance", async () => {
    const id = await owing();
    const answer = tookIt(await take(staff, shop, both(id)));
    const rows = await payments(id);
    expect(rows).toHaveLength(2);
    const rental = rows.find((r) => r.kind === "payment")!;
    const deposit = rows.find((r) => r.kind === "deposit_in")!;
    expect(answer).toEqual({
      ok: true,
      order_id: id,
      balance: 0,
      rental: {
        ok: true,
        payment_id: rental.id,
        order_id: id,
        kind: "payment",
        amount: RENTAL,
        placed: RENTAL,
        balance: 0,
      },
      deposit: {
        ok: true,
        payment_id: deposit.id,
        order_id: id,
        kind: "deposit_in",
        amount: DEPOSIT,
        placed: 0,
        balance: 0,
      },
    });
    for (const row of rows)
      expect(row).toMatchObject({
        method: "cash",
        source: "staff",
        recorded_by: shop.members.staff.id,
      });
    // One moment for both, so midnight never falls between them.
    expect(rental.received_at).toBe(deposit.received_at);
  });

  it("a note and a time are on both rows", async () => {
    const id = await owing();
    const at = new Date(Date.now() - 3_600_000).toISOString();
    tookIt(
      await take(staff, shop, both(id, { note: "At the hotel", received_at: at })),
    );
    const rows = (await payments(id)) as unknown as {
      note: string;
      received_at: string;
    }[];
    expect(rows.map((r) => r.note)).toEqual(["At the hotel", "At the hotel"]);
    expect(rows.map((r) => Date.parse(r.received_at))).toEqual([
      Date.parse(at),
      Date.parse(at),
    ]);
  });

  it.each(["cash", "transfer", "other"])("by %s", async (method) => {
    const id = await owing();
    tookIt(await take(staff, shop, both(id, { method })));
    expect(await rowsOf(id)).toEqual([
      `deposit_in ${method} ${DEPOSIT}`,
      `payment ${method} ${RENTAL}`,
    ]);
  });

  it("the cash close counts 2,750: 750 for the rental, 2,000 of deposit", async () => {
    const till = await createTenant("one-pay-till", {
      ...BANGKOK,
      timezone: middayZone(),
    });
    try {
      const db = till.members.staff.db;
      const id = await owing(RENTAL, "booked", till);
      tookIt(await take(db, till, both(id)));
      const shown = await db.rpc(
        "cash_close_preview" as never,
        { p_tenant_id: till.id, p_location_id: till.locationId } as never,
      );
      expect(shown.error).toBeNull();
      const preview = shown.data as unknown as Preview;
      expect(preview).toMatchObject({
        ok: true,
        figures: {
          cash_in: RENTAL,
          deposit_cash_in: DEPOSIT,
          cash_refunds: 0,
          deposit_cash_out: 0,
        },
      });
      expect(preview.rows.map((r) => r.amount).sort((a, b) => a - b)).toEqual([
        RENTAL,
        DEPOSIT,
      ]);
      const closed = await db.rpc(
        "close_cash" as never,
        {
          p_tenant_id: till.id,
          p_close: closeRequest(preview, till.locationId, 275_000),
        } as never,
      );
      expect(closed.error).toBeNull();
      expect(closed.data).toMatchObject({ ok: true });
      const { data } = await serviceClient()
        .from("cash_closes")
        .select("expected_cash, difference")
        .eq("tenant_id", till.id);
      expect(data).toEqual([{ expected_cash: 275_000, difference: 0 }]);
    } finally {
      await deleteTenant(till);
    }
  }, 60_000);
});

describe("papers", () => {
  let paper: TestTenant;
  beforeAll(async () => {
    paper = await createTenant("one-pay-paper", BANGKOK);
    await switchOn(paper);
  }, 60_000);
  afterAll(async () => {
    await deleteTenant(paper);
  });

  it("two papers, one a row: a tax invoice for the rental, a slip for the deposit; sent again, no more", async () => {
    const id = await owing(RENTAL, "booked", paper);
    const request = both(id);
    const db = paper.members.staff.db;
    const answer = tookIt(await take(db, paper, request));
    tookIt(await take(db, paper, request));
    const made = await papers(id);
    expect(
      made.map((p) => [p.kind, p.payment_id, p.total]).sort(),
    ).toEqual(
      [
        ["DP", answer.deposit!.payment_id, DEPOSIT],
        ["TI", answer.rental!.payment_id, RENTAL],
      ].sort(),
    );
    expect(brokenChecks(paper)).toEqual([]);
  });

  it("nothing stored, no paper and no number used", async () => {
    const id = await owing(RENTAL, "booked", paper);
    const counters = () =>
      sql(
        `select coalesce(json_agg(c order by c.kind, c.year), '[]') from platform.document_counters c where c.tenant_id = '${paper.id}';`,
      ).out;
    const before = counters();
    const { data } = await take(
      paper.members.staff.db,
      paper,
      both(id, { rental: part(RENTAL + 1) }),
    );
    expect(data).toMatchObject({ ok: false, part: "rental" });
    expect(await papers(id)).toEqual([]);
    expect(counters()).toBe(before);
  });

  it("papers that can't be made never stop the money: both rows stay, both papers are missing", async () => {
    const id = await owing(RENTAL, "booked", paper);
    // A shop's name in letters the papers' font can't print makes no paper.
    const name = sql(
      `select legal_name from platform.document_settings where tenant_id = '${paper.id}';`,
    ).out;
    const set = (value: string) =>
      expect(
        sql(
          `begin; set local session_replication_role = replica;
           update platform.document_settings set legal_name = '${value.replaceAll("'", "''")}' where tenant_id = '${paper.id}'; commit;`,
        ).failed,
      ).toBe("");
    set("株式会社マンゴー");
    try {
      tookIt(await take(paper.members.staff.db, paper, both(id)));
    } finally {
      set(name);
    }
    expect(await rowsOf(id)).toEqual(BOTH_ROWS);
    expect(await papers(id)).toEqual([]);
    const list = await papersList(paper.members.owner.db, paper);
    expect(JSON.stringify(list.missing).match(new RegExp(id, "g"))).toHaveLength(
      2,
    );
  });
});

describe("one part alone, or none", () => {
  it("the rental alone, the deposit alone; a part sent as null is a part not sent", async () => {
    const id = await owing();
    const first = tookIt(
      await take(staff, shop, {
        order_id: id,
        method: "cash",
        rental: part(RENTAL),
        deposit: null,
      }),
    );
    expect(first).not.toHaveProperty("deposit");
    expect(await rowsOf(id)).toEqual([`payment cash ${RENTAL}`]);
    const second = tookIt(
      await take(staff, shop, {
        order_id: id,
        method: "transfer",
        deposit: part(DEPOSIT),
      }),
    );
    expect(second).not.toHaveProperty("rental");
    expect(await rowsOf(id)).toEqual([
      `deposit_in transfer ${DEPOSIT}`,
      `payment cash ${RENTAL}`,
    ]);
  });

  it("a deposit alone before pickup, on a real reserved order; the order then goes out", async () => {
    const start = new Date(Date.now() - 60_000);
    const bike = await vehicle(shop);
    const booked = await order(
      shop,
      [{ product: bike.id, from: start, to: new Date(+start + 3 * 86_400_000) }],
      { charge: RENTAL },
    );
    const answer = tookIt(
      await take(staff, shop, {
        order_id: booked.orderId,
        method: "cash",
        deposit: part(DEPOSIT),
      }),
    );
    // The rental stays owed: a deposit is in no balance.
    expect(answer.balance).toBe(RENTAL);
    expect(statusOf(booked.orderId)).toBe("booked");
    expect(await rowsOf(booked.orderId)).toEqual([
      `deposit_in cash ${DEPOSIT}`,
    ]);
    const out = await pickUp(staff, shop, booked.orderId);
    expect(out.data, JSON.stringify(out)).toMatchObject({ ok: true });
  });

  it("a monthly order in its third month: the month alone, no deposit part; the deposit of month one is left alone", async () => {
    const id = await makeOrder(shop);
    const month = (n: number) =>
      addCharge(shop, id, {
        kind: "period",
        total: 600_000,
        groups: [[700, 600_000]],
        due_at: new Date(Date.now() + (n - 3) * 30 * 86_400_000).toISOString(),
      });
    await month(1);
    tookIt(
      await take(staff, shop, {
        order_id: id,
        method: "cash",
        rental: part(600_000),
        deposit: part(500_000),
      }),
    );
    for (const n of [2, 3]) {
      await month(n);
      const answer = tookIt(
        await take(staff, shop, {
          order_id: id,
          method: "transfer",
          rental: part(600_000),
        }),
      );
      expect(answer.balance).toBe(0);
    }
    expect(await rowsOf(id)).toEqual([
      "deposit_in cash 500000",
      "payment cash 600000",
      "payment transfer 600000",
      "payment transfer 600000",
    ]);
    expect((await money(shop, id)).charges.map((c) => c.settled)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it.each([
    ["neither part", {}],
    ["both null", { rental: null, deposit: null }],
    ["a part that is a number", { rental: 75_000 }],
    ["a part that is a list", { deposit: [] }],
    ["a field we don't know", { rental: part(1), tip: 5 }],
    ["a kind of the caller's own", { rental: part(1), kind: "withholding" }],
    ["a provider's name", { rental: part(1), provider: "x", provider_ref: "y" }],
    ["a source, from staff", { rental: part(1), source: "system" }],
    ["no way of paying", { rental: part(1), method: null }],
    ["an order in a part", { rental: { ...part(1), order_id: randomUUID() } }],
    ["a way in a part", { deposit: { ...part(1), method: "cash" } }],
    ["a time in the future", { rental: part(1), received_at: "2999-01-01T00:00:00Z" }],
  ])("%s: invalid_request, nothing stored", async (_, more) => {
    const id = await owing();
    const { data, error } = await take(staff, shop, {
      order_id: id,
      method: "cash",
      ...more,
    });
    expect({ data, code: error?.code, message: error?.message }).toEqual({
      data: null,
      code: "22023",
      message: "invalid_request",
    });
    expect(await rowsOf(id)).toEqual([]);
  });

  it("no order, no request, one key for both parts: invalid_request", async () => {
    const id = await owing();
    const key = randomUUID();
    for (const request of [
      null,
      [],
      { method: "cash", rental: part(1) },
      both(id, { rental: part(RENTAL, key), deposit: part(DEPOSIT, key) }),
    ])
      expect((await take(staff, shop, request)).error).toMatchObject({
        code: "22023",
        message: "invalid_request",
      });
    expect(await rowsOf(id)).toEqual([]);
  });
});

describe("one part refused: nothing is stored, and the answer names the part", () => {
  it("the rental refused (more than is open): no deposit", async () => {
    const id = await owing();
    const { data } = await take(
      staff,
      shop,
      both(id, { rental: part(RENTAL + 1) }),
    );
    expect(data).toEqual({
      ok: false,
      reason: "overpayment",
      open: RENTAL,
      part: "rental",
    });
    expect(await rowsOf(id)).toEqual([]);
    expect((await money(shop, id)).balance).toBe(RENTAL);
  });

  it("the deposit refused: no rental, though the rental came first and was fine", async () => {
    for (const amount of [0, -5, 1.5, "2,000", null]) {
      const id = await owing();
      const { data, error } = await take(
        staff,
        shop,
        both(id, {
          deposit: { amount, idempotency_key: randomUUID() },
        }),
      );
      expect({ data, error }, String(amount)).toEqual({
        data: { ok: false, reason: "invalid_request", part: "deposit" },
        error: null,
      });
      expect(await rowsOf(id)).toEqual([]);
      expect((await money(shop, id)).balance).toBe(RENTAL);
    }
  });

  it("the deposit refused by its core AFTER the rental was written: the rental is undone with it", async () => {
    // The core is made to refuse every deposit, in a transaction that is
    // rolled back: the rental has been written by then.
    const id = await owing();
    const { out, failed } = sql(`
      begin;
      create or replace function platform_private.record_deposit(
        p_tenant_id uuid, p_deposit jsonb, p_staff boolean) returns jsonb
      language plpgsql security definer set search_path = '' as $f$
      begin
        if not exists (select 1 from platform.payments p where p.order_id = '${id}' and p.kind = 'payment') then
          raise exception 'the rental was not written first';
        end if;
        return jsonb_build_object('ok', false, 'reason', 'no_deposits_today', 'left', 7);
      end $f$;
      select set_config('request.jwt.claims', '{"sub":"${shop.members.staff.id}","role":"authenticated"}', true);
      select 'answer ' || platform.take_order_money('${shop.id}', '${JSON.stringify(both(id, { shown: figuresOf(id) }))}'::jsonb)::text;
      select 'rows ' || count(*) from platform.payments where order_id = '${id}';
      select 'placed ' || count(*) from platform.payment_allocations where order_id = '${id}';
      rollback;`);
    expect(failed).toBe("");
    const line = (word: string) =>
      out
        .split("\n")
        .find((l) => l.startsWith(`${word} `))!
        .slice(word.length + 1);
    expect(JSON.parse(line("answer"))).toEqual({
      ok: false,
      reason: "no_deposits_today",
      left: 7,
      part: "deposit",
    });
    expect(line("rows")).toBe("0");
    expect(line("placed")).toBe("0");
  });

  it("no key on a part: idempotency_key_required, naming it", async () => {
    const id = await owing();
    for (const name of ["rental", "deposit"] as const) {
      const { data } = await take(staff, shop, both(id, { [name]: { amount: 1 } }));
      expect(data).toEqual({
        ok: false,
        reason: "idempotency_key_required",
        part: name,
      });
    }
    expect(await rowsOf(id)).toEqual([]);
  });

  it("credit the order has goes on its charge only when the call is taken", async () => {
    // 100 paid too much, then a new charge: the credit covers part of it.
    const id = await owing();
    await serverPays(shop, id, RENTAL + 10_000);
    await addCharge(shop, id, { kind: "addition", total: 50_000 });
    const { data } = await take(staff, shop, both(id, { rental: part(40_001) }));
    expect(data).toMatchObject({
      reason: "overpayment",
      open: 40_000,
      part: "rental",
    });
    tookIt(await take(staff, shop, both(id, { rental: part(40_000) })));
    expect((await money(shop, id)).balance).toBe(0);
  });
});

describe("a way that is not for a deposit", () => {
  it.each(["card", "promptpay", "terminal", "deposit", "gold"])(
    "%s, from staff: refused whole, as the two calls refuse it",
    async (method) => {
      const id = await owing();
      const { data, error } = await take(staff, shop, both(id, { method }));
      expect(data?.reason ?? error?.message).toBe("invalid_request");
      expect(await rowsOf(id)).toEqual([]);
    },
  );

  it("a way the rental takes and the deposit doesn't: refused whole, naming the deposit; the rental alone is taken", async () => {
    // Today that is "card", from the server. Soon it is "Credit card".
    const service = serviceClient();
    const id = await owing();
    const request = {
      order_id: id,
      method: "card",
      source: "system",
      received_at: new Date().toISOString(),
    };
    const refused = await take(service, shop, {
      ...request,
      rental: part(RENTAL),
      deposit: part(DEPOSIT),
    });
    expect(refused).toEqual({
      data: { ok: false, reason: "invalid_request", part: "deposit" },
      error: null,
    });
    expect(await rowsOf(id)).toEqual([]);
    tookIt(await take(service, shop, { ...request, rental: part(RENTAL) }));
    expect(await rowsOf(id)).toEqual([`payment card ${RENTAL}`]);
  });
});

describe("sent again", () => {
  it("the answer was lost: the same request gets the first answer, marked as a repeat, and nothing twice", async () => {
    const id = await owing();
    const request = both(id);
    const first = tookIt(await take(staff, shop, request));
    const again = tookIt(await take(staff, shop, request));
    expect(first).not.toHaveProperty("repeat");
    expect(again).toEqual({
      ...first,
      repeat: true,
      rental: { ...first.rental, repeat: true },
      deposit: { ...first.deposit, repeat: true },
    });
    expect(await rowsOf(id)).toEqual(BOTH_ROWS);
  });

  it("the same for one part alone, and after the order was archived", async () => {
    const id = await owing();
    const request = { order_id: id, method: "cash", rental: part(RENTAL) };
    const first = tookIt(await take(staff, shop, request));
    sql(
      `update platform.orders set status = 'archived', archived_at = now() where id = '${id}';`,
    );
    expect(statusOf(id)).toBe("archived");
    const again = tookIt(await take(staff, shop, request));
    expect(again.rental!.payment_id).toBe(first.rental!.payment_id);
    expect(again.repeat).toBe(true);
    expect(await rowsOf(id)).toEqual([`payment cash ${RENTAL}`]);
  });

  it("another amount, way or order with a known key: key_reused, naming the part, nothing stored", async () => {
    const id = await owing(RENTAL * 2);
    const elsewhere = await owing(RENTAL * 2);
    const request = both(id);
    tookIt(await take(staff, shop, request));
    const more = async (change: Record<string, unknown>) =>
      (await take(staff, shop, { ...request, ...change })).data;
    const rental = { ok: false, reason: "key_reused", part: "rental", stored: false };
    expect(
      await more({ rental: { ...request.rental, amount: RENTAL - 1 } }),
    ).toEqual(rental);
    expect(
      await more({ deposit: { ...request.deposit, amount: DEPOSIT - 1 } }),
    ).toEqual({ ...rental, part: "deposit" });
    expect(await more({ method: "transfer" })).toEqual(rental);
    expect(await more({ order_id: elsewhere })).toEqual(rental);
    // The two keys the wrong way round: each belongs to another kind of row.
    expect(
      await more({
        rental: part(RENTAL, request.deposit.idempotency_key),
        deposit: part(DEPOSIT, request.rental.idempotency_key),
      }),
    ).toEqual(rental);
    expect(await rowsOf(id)).toEqual(BOTH_ROWS);
    expect(await rowsOf(elsewhere)).toEqual([]);
  });

  it.each(["rental", "deposit"] as const)(
    "one key known and the other not (%s stored before): key_reused, that part IS stored, the other is not added",
    async (known) => {
      const id = await owing(RENTAL * 2);
      const request = both(id);
      const alone: Record<string, unknown> = { ...request };
      delete alone[known === "rental" ? "deposit" : "rental"];
      tookIt(await take(staff, shop, alone));
      expect((await take(staff, shop, request)).data).toEqual({
        ok: false,
        reason: "key_reused",
        part: known,
        stored: true,
      });
      expect(await rowsOf(id)).toHaveLength(1);
    },
  );

  it("the rental was stored by today's window of two calls, the deposit was lost", async () => {
    const id = await owing();
    const key = randomUUID();
    taken(
      await asStaff(staff, "record_payment", shop, {
        order_id: id,
        amount: RENTAL,
        method: "cash",
        idempotency_key: key,
      }),
    );
    // With that window's key: it says that the rental is stored.
    expect(
      (await take(staff, shop, both(id, { rental: part(RENTAL, key) }))).data,
    ).toEqual({ ok: false, reason: "key_reused", part: "rental", stored: true });
    // A new window has new keys: nothing is open, so the money can't be
    // taken a second time, and the deposit is not taken along by itself.
    expect((await take(staff, shop, both(id))).data).toEqual({
      ok: false,
      reason: "overpayment",
      open: 0,
      part: "rental",
    });
    expect(await rowsOf(id)).toEqual([`payment cash ${RENTAL}`]);
    // The way out: the deposit alone.
    tookIt(
      await take(staff, shop, {
        order_id: id,
        method: "cash",
        deposit: part(DEPOSIT),
      }),
    );
    expect(await rowsOf(id)).toEqual(BOTH_ROWS);
  });

  it("both were stored by today's two calls: a request with those two keys is a repeat", async () => {
    const id = await owing();
    const request = both(id);
    const common = { order_id: id, method: "cash" };
    const rental = taken(
      await asStaff(staff, "record_payment", shop, { ...common, ...request.rental }),
    );
    const deposit = taken(
      await asStaff(staff, "record_deposit", shop, {
        ...common,
        ...request.deposit,
        kind: "deposit_in",
      }),
    );
    expect((await take(staff, shop, request)).data).toMatchObject({
      ok: true,
      repeat: true,
      rental: { payment_id: rental.payment_id },
      deposit: { payment_id: deposit.payment_id },
    });
    expect(await rowsOf(id)).toEqual(BOTH_ROWS);
  });

  it("another shop's use of the same keys is nobody's business", async () => {
    const mine = await owing();
    const theirs = await owing(RENTAL, "booked", other);
    const request = both(mine);
    tookIt(await take(staff, shop, request));
    const answer = tookIt(
      await take(other.members.staff.db, other, { ...request, order_id: theirs }),
    );
    expect(answer).not.toHaveProperty("repeat");
  });
});

describe("who may", () => {
  it("owner, manager and staff; a mechanic, a driver, another shop's owner: not_allowed; signed out: refused", async () => {
    for (const role of ["owner", "manager", "staff"] as const)
      tookIt(await take(shop.members[role].db, shop, both(await owing())));
    const id = await owing();
    for (const db of [
      shop.members.mechanic.db,
      shop.members.driver.db,
      other.members.owner.db,
    ])
      expect(await take(db, shop, both(id))).toEqual({
        data: { ok: false, reason: "not_allowed" },
        error: null,
      });
    // Asked before anything is read of the request.
    expect((await take(shop.members.mechanic.db, shop, null)).data).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect((await take(anonClient(), shop, both(id))).error).not.toBeNull();
    expect(await rowsOf(id)).toEqual([]);
  });

  it("another shop's order, or none: not_found, as the two calls answer", async () => {
    const theirs = await owing(RENTAL, "booked", other);
    for (const id of [theirs, randomUUID()]) {
      expect((await take(staff, shop, both(id))).data).toEqual({
        ok: false,
        reason: "not_found",
      });
      const today = await asStaff(staff, "record_payment", shop, {
        order_id: id,
        amount: 1,
        method: "cash",
      });
      expect(today.data).toEqual({ ok: false, reason: "not_found" });
    }
    expect(await rowsOf(theirs)).toEqual([]);
  });

  it("the server, as with the two calls: it says where the money is from and when", async () => {
    const id = await owing();
    const service = serviceClient();
    const at = new Date().toISOString();
    for (const missing of [{ source: "system" }, { received_at: at }])
      expect(
        (await take(service, shop, both(id, missing))).data,
      ).toEqual({ ok: false, reason: "invalid_request", part: "rental" });
    tookIt(
      await take(service, shop, both(id, { source: "system", received_at: at })),
    );
    expect((await payments(id)).map((p) => [p.source, p.recorded_by])).toEqual([
      ["system", null],
      ["system", null],
    ]);
  });
});

describe("the cores' refusals, as the cores give them today", () => {
  type Seen = { ok: boolean; reason?: string };
  const seen = (called: Called): Seen =>
    called.data
      ? { ok: called.data.ok, ...(called.data.reason ? { reason: called.data.reason } : {}) }
      : { ok: false, reason: called.error?.message };

  /**
   * What today's two calls answer on `twin`, and what take_order_money()
   * must answer on `id`, an order in the same state: each part alone the
   * same, both together the first refusal or both.
   */
  async function sameAsTwo(make: () => Promise<string>) {
    const twin = await make();
    const rental = seen(
      await asStaff(staff, "record_payment", shop, {
        order_id: twin,
        amount: RENTAL,
        method: "cash",
      }),
    );
    const deposit = seen(
      await asStaff(staff, "record_deposit", shop, {
        order_id: twin,
        amount: DEPOSIT,
        method: "cash",
        kind: "deposit_in",
      }),
    );
    const expected = (parts: [string, Seen][]) => {
      const refusal = parts.find(([, s]) => !s.ok);
      return refusal
        ? { ok: false, reason: refusal[1].reason, part: refusal[0] }
        : { ok: true };
    };
    const cases: [Record<string, unknown>, [string, Seen][]][] = [
      [{ rental: part(RENTAL) }, [["rental", rental]]],
      [{ deposit: part(DEPOSIT) }, [["deposit", deposit]]],
      [
        { rental: part(RENTAL), deposit: part(DEPOSIT) },
        [
          ["rental", rental],
          ["deposit", deposit],
        ],
      ],
    ];
    for (const [parts, told] of cases) {
      const id = await make();
      const want = expected(told);
      const before = (await rowsOf(id)).length;
      const { data } = await take(staff, shop, {
        order_id: id,
        method: "cash",
        ...parts,
      });
      expect(data).toMatchObject(want);
      expect(await rowsOf(id)).toHaveLength(
        before + (want.ok ? told.length : 0),
      );
    }
    return { rental, deposit };
  }

  it("an archived order: the rental is order_archived, so both are refused", async () => {
    const { rental } = await sameAsTwo(async () => {
      const id = await owing(RENTAL, "archived");
      return id;
    });
    expect(rental).toEqual({ ok: false, reason: "order_archived" });
  });

  it("a canceled order: nothing is open, so both are refused", async () => {
    const { rental } = await sameAsTwo(async () => {
      const id = await makeOrder(shop, "canceled");
      const charge = await addCharge(shop, id, { total: RENTAL });
      await setChargeStatus(charge, "void");
      return id;
    });
    expect(rental).toEqual({ ok: false, reason: "overpayment" });
  });

  it("a hold that has run out: whatever the two calls answer", async () => {
    const bike = await vehicle(shop, 8);
    await sameAsTwo(async () => {
      const from = new Date(randomDayAhead());
      const held = await order(
        shop,
        [{ product: bike.id, from, to: new Date(+from + 86_400_000) }],
        { action: "hold", charge: RENTAL },
      );
      runOut(held.orderId);
      return held.orderId;
    });
  });

  it("a rental that is paid already: overpayment, and the deposit is not taken along", async () => {
    const { rental } = await sameAsTwo(async () => {
      const id = await owing();
      await serverPays(shop, id, RENTAL);
      return id;
    });
    expect(rental).toEqual({ ok: false, reason: "overpayment" });
  });
});
