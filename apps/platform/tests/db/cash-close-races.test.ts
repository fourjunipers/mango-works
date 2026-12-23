/**
 * The races of the cash close: cash paid out (cash close 1, migration
 * 20270101001500_platform_cash_close_tables) and the close itself (cash
 * close 2). Each outcome is FORCED: one session is held at a gate with its
 * work done and not committed, the other is seen waiting (or is seen to
 * answer while the first still holds), then the gate opens. Nothing is left
 * to chance.
 *
 * The close's races commit, so they run on the real clock with the
 * functions as they are, each at a location of its own whose zone has it
 * about midday (cash-clock.ts, middayZone()). Cash close 1's own race, a void
 * against a close, writes the close's two steps by hand; R5a and R5b are the
 * same with close_cash().
 *
 * Its own shop.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closeRequest,
  middayZone,
  thb,
  type CloseAnswer,
  type Figures,
  type Preview,
} from "./cash-clock";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  orderWithRental,
  seenWaitingForLock,
  serviceClient,
  sql,
  sqlBackground,
  sqlValue,
  stillHolding,
  type TestTenant,
} from "./helpers";
import { addCharge, makeOrder } from "./ledger";
import { exactlyOne } from "@mango/db/rows";

vi.setConfig(GATE_TIMEOUTS);

let bangkok: TestTenant;
const tag = Math.random().toString(36).slice(2, 8);

beforeAll(async () => {
  bangkok = await createTenant(`cash-race-${tag}`, {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 180_000);

afterAll(async () => {
  await deleteTenant(bangkok);
}, 180_000);

const actingAs = (userId: string) =>
  `select set_config('request.jwt.claims', '${JSON.stringify({ sub: userId, role: "authenticated" })}', true); set local role authenticated;`;

const recordSql = (expense: Record<string, unknown>, marker = "") =>
  `select platform.record_cash_expense('${bangkok.id}', '${JSON.stringify(expense)}'::jsonb)${marker ? ` /* ${marker} */` : ""};`;

/** The JSON answers a session printed. */
const answers = (out: string) =>
  out
    .split("\n")
    .filter((line) => line.startsWith("{") && line.includes('"ok":'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);

const rowsWithKey = (key: string) =>
  sqlValue(
    `select count(*) from platform.cash_expenses where idempotency_key = '${key}';`,
  );

describe("two record_cash_expense() calls with one key at once", () => {
  it("the same request: the first has written and not committed, the second waits at the key, and once the first commits it answers the first's row as a repeat; one row", async () => {
    const key = randomUUID();
    const staff = bangkok.members.staff.id;
    const expense = {
      location_id: bangkok.locationId,
      amount: 25000,
      category: "fuel",
      description: "Fuel",
      idempotency_key: key,
    };
    const gate = await closedGate();
    const marker = `cash-key-a-${tag}`;
    const first = sqlBackground(
      [
        "begin;",
        actingAs(staff),
        recordSql(expense),
        "reset role;",
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, first);
    const second = sqlBackground(
      [
        "begin;",
        actingAs(staff),
        recordSql(expense, `cash-key-b-${tag}`),
        "commit;",
      ].join("\n"),
    );
    await seenWaitingForLock(`cash-key-b-${tag}`);
    await gate.open();
    const [a, b] = await Promise.all([first, second]);
    expect(a.failed).toBe("");
    expect(b.failed).toBe("");
    const [made] = answers(a.out);
    const [again] = answers(b.out);
    expect(made).toMatchObject({ ok: true, repeat: false });
    expect(again).toMatchObject({
      ok: true,
      repeat: true,
      expense_id: made.expense_id,
    });
    expect(rowsWithKey(key)).toBe("1");
  });

  it("another amount under the same key: the second waits, then answers key_reused; the first's row is the only one, with its own amount", async () => {
    const key = randomUUID();
    const staff = bangkok.members.staff.id;
    const expense = {
      location_id: bangkok.locationId,
      amount: 25000,
      category: "fuel",
      description: "Fuel",
      idempotency_key: key,
    };
    const gate = await closedGate();
    const marker = `cash-key-c-${tag}`;
    const first = sqlBackground(
      [
        "begin;",
        actingAs(staff),
        recordSql(expense),
        "reset role;",
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, first);
    const second = sqlBackground(
      [
        "begin;",
        actingAs(staff),
        recordSql({ ...expense, amount: 250000 }, `cash-key-d-${tag}`),
        "commit;",
      ].join("\n"),
    );
    await seenWaitingForLock(`cash-key-d-${tag}`);
    await gate.open();
    const [a, b] = await Promise.all([first, second]);
    expect(a.failed).toBe("");
    expect(b.failed).toBe("");
    expect(answers(a.out)[0]).toMatchObject({ ok: true, repeat: false });
    expect(answers(b.out)[0]).toEqual({ ok: false, reason: "key_reused" });
    expect(
      sqlValue(
        `select string_agg(amount::text, ',') from platform.cash_expenses where idempotency_key = '${key}';`,
      ),
    ).toBe("25000");
  });

  it("the first rolls back: the second, which waited at the key, writes the row itself", async () => {
    const key = randomUUID();
    const staff = bangkok.members.staff.id;
    const expense = {
      location_id: bangkok.locationId,
      amount: 25000,
      category: "fuel",
      description: "Fuel",
      idempotency_key: key,
    };
    const gate = await closedGate();
    const marker = `cash-key-e-${tag}`;
    const first = sqlBackground(
      [
        "begin;",
        actingAs(staff),
        recordSql(expense),
        "reset role;",
        gate.wait(marker),
        "rollback;",
      ].join("\n"),
    );
    await holding(marker, first);
    const second = sqlBackground(
      [
        "begin;",
        actingAs(staff),
        recordSql(expense, `cash-key-f-${tag}`),
        "commit;",
      ].join("\n"),
    );
    await seenWaitingForLock(`cash-key-f-${tag}`);
    await gate.open();
    const [a, b] = await Promise.all([first, second]);
    expect(a.failed).toBe("");
    expect(b.failed).toBe("");
    expect(answers(b.out)[0]).toMatchObject({ ok: true, repeat: false });
    expect(rowsWithKey(key)).toBe("1");
  });
});

// ---------------------------------------------------------- the close itself

describe("the close's races", () => {
  const zone = middayZone();
  let product: string;
  let places = 0;

  beforeAll(async () => {
    const made = await exactlyOne(
      serviceClient()
        .from("products")
        .insert({
          tenant_id: bangkok.id,
          name: `Race ${tag}`,
          vehicle_type: "motorbike",
        })
        .select("id"),
    );
    if (made.error) throw made.error;
    product = made.data.id;
  });

  /** A location of its own, where it is about midday, with an order at it. */
  async function place() {
    const made = await exactlyOne(
      serviceClient()
        .from("locations")
        .insert({
          tenant_id: bangkok.id,
          name: `Race ${tag} ${++places}`,
          timezone: zone,
        })
        .select("id"),
    );
    if (made.error) throw made.error;
    const id = made.data.id as string;
    return { id, order: await orderAt(id) };
  }
  /** An order at the location, with 5,000 to pay. */
  async function orderAt(location_id: string) {
    const { orderId } = await orderWithRental(bangkok.id, {
      product_id: product,
      location_id,
      starts_at: "2035-02-01T03:00:00Z",
      ends_at: "2035-02-02T03:00:00Z",
    });
    await addCharge(bangkok, orderId, { total: thb(5000) });
    return orderId;
  }

  const preview = async (locationId: string) => {
    const { data, error } = await bangkok.members.staff.db.rpc(
      "cash_close_preview" as never,
      { p_tenant_id: bangkok.id, p_location_id: locationId } as never,
    );
    if (error) throw new Error((error as { message: string }).message);
    return data as unknown as Preview;
  };
  const closeSql = (request: unknown, marker = "") =>
    `select platform.close_cash('${bangkok.id}', '${JSON.stringify(request)}'::jsonb)${marker && ` /* ${marker} */`};`;
  const reopenSql = (id: string, marker = "") =>
    `select platform.reopen_cash_close('${bangkok.id}', '${id}', 'Recount')${marker && ` /* ${marker} */`};`;
  const paySql = (order: string, amount: number) =>
    `select platform.record_payment('${bangkok.id}', '${JSON.stringify({
      order_id: order,
      amount,
      method: "cash",
      idempotency_key: randomUUID(),
    })}'::jsonb);`;
  const spendSql = (locationId: string, amount: number) =>
    recordSql({
      location_id: locationId,
      amount,
      category: "fuel",
      description: "Fuel",
      idempotency_key: randomUUID(),
    });

  type Who = "staff" | "owner";
  /** One call in a transaction of its own, committed. */
  const alone = (who: Who, statement: string) =>
    sqlBackground(
      ["begin;", actingAs(bangkok.members[who].id), statement, "commit;"].join(
        "\n",
      ),
    );
  /** The same, its answer. */
  const answered = async (who: Who, statement: string) => {
    const { out, failed } = await alone(who, statement);
    expect(failed).toBe("");
    return answers(out)[0] as CloseAnswer;
  };
  /** A call made and held at the gate, not committed. */
  async function held(
    who: Who,
    statement: string,
    marker: string,
    end = "commit;",
  ) {
    const gate = await closedGate();
    const session = sqlBackground(
      [
        "begin;",
        actingAs(bangkok.members[who].id),
        statement,
        "reset role;",
        gate.wait(marker),
        end,
      ].join("\n"),
    );
    await holding(marker, session);
    return {
      done: async () => {
        await gate.open();
        const { out, failed } = await session;
        expect(failed).toBe("");
        return answers(out)[0] as CloseAnswer;
      },
    };
  }
  /** The database's clock, and whether an answer's time is after it. */
  const now = () => sqlValue("select clock_timestamp();");
  const after = (at: unknown, before: string) =>
    sqlValue(
      `select '${at as string}'::timestamptz > '${before}'::timestamptz;`,
    );
  const mark = (name: string) => `cash-${name}-${tag}`;

  const rows = (locationId: string) =>
    sqlValue(
      `select coalesce(string_agg(c.status || ' ' || c.cash_in / 100 || ' ' || c.cash_paid_out / 100
         || ' ' || (select count(*) from platform.cash_close_items i where i.close_id = c.id and i.live), ', ' order by c.at), 'none')
       from platform.cash_closes c where c.location_id = '${locationId}';`,
    );
  /** A location with 500 in cash taken today, and what its preview shows. */
  async function withCash() {
    const at = await place();
    await answered("staff", paySql(at.order, thb(500)));
    const shown = await preview(at.id);
    expect(shown.figures.cash_in).toBe(thb(500));
    return { ...at, shown, request: closeRequest(shown, at.id, thb(500)) };
  }

  it("R1: two closes of one day: the second waits for the first and is then already_closed; one close", async () => {
    const at = await withCash();
    const first = await held("staff", closeSql(at.request), mark("r1a"));
    const second = answered(
      "owner",
      closeSql({ ...at.request, idempotency_key: randomUUID() }, mark("r1b")),
    );
    await seenWaitingForLock(mark("r1b"));
    expect((await first.done()).ok).toBe(true);
    expect(await second).toMatchObject({
      ok: false,
      reason: "already_closed",
      closed_by: bangkok.members.staff.id,
    });
    expect(rows(at.id)).toBe("closed 500 0 1");
  });

  it("R2a: a payment written and not committed: the close does not wait for it and does not count it; afterwards the preview shows it", async () => {
    const at = await withCash();
    const paying = await held("staff", paySql(at.order, thb(300)), mark("r2a"));
    expect((await answered("staff", closeSql(at.request))).ok).toBe(true);
    await stillHolding(mark("r2a"));
    expect((await paying.done()).ok).toBe(true);
    expect(rows(at.id)).toBe("closed 500 0 1");
    expect((await preview(at.id)).figures.cash_in).toBe(thb(300));
  });

  it("R2b: a close written and not committed: a payment is taken without waiting; it is uncounted after both", async () => {
    const at = await withCash();
    const closing = await held("staff", closeSql(at.request), mark("r2b"));
    expect((await answered("staff", paySql(at.order, thb(300)))).ok).toBe(true);
    await stillHolding(mark("r2b"));
    expect((await closing.done()).ok).toBe(true);
    expect(rows(at.id)).toBe("closed 500 0 1");
    expect((await preview(at.id)).figures.cash_in).toBe(thb(300));
  });

  it("R3: a payment saved between the preview and the close: figures_changed, nothing written", async () => {
    const at = await withCash();
    await answered("staff", paySql(at.order, thb(300)));
    expect(await answered("staff", closeSql(at.request))).toMatchObject({
      ok: false,
      reason: "figures_changed",
      figures: { cash_in: thb(800) },
    });
    expect(rows(at.id)).toBe("none");
  });

  it("R4a: a reopen written and not committed: a close waits, then counts the freed row, and is timed from when it had the row", async () => {
    const at = await withCash();
    const first = await answered("staff", closeSql(at.request));
    const reopening = await held(
      "owner",
      reopenSql(first.close_id),
      mark("r4a"),
    );
    const closing = answered(
      "staff",
      closeSql({ ...at.request, idempotency_key: randomUUID() }, mark("r4b")),
    );
    await seenWaitingForLock(mark("r4b"));
    const waited = now();
    expect((await reopening.done()).ok).toBe(true);
    const closed = await closing;
    expect(closed).toMatchObject({ ok: true, repeat: false });
    // Its time is read once it has the row, not when the call began: near
    // midnight that is what decides the day.
    expect(after(closed.at, waited)).toBe("t");
    expect(rows(at.id)).toBe("reopened 500 0 0, closed 500 0 1");
  });

  it("R4b: a close that got the row first is already_closed; the reopen, which waited for it, then succeeds", async () => {
    const at = await withCash();
    const first = await answered("staff", closeSql(at.request));
    const refused = await held(
      "staff",
      closeSql({ ...at.request, idempotency_key: randomUUID() }),
      mark("r4c"),
    );
    const reopening = answered("owner", reopenSql(first.close_id, mark("r4d")));
    await seenWaitingForLock(mark("r4d"));
    const waited = now();
    expect(await refused.done()).toMatchObject({ reason: "already_closed" });
    const reopened = await reopening;
    expect(reopened.ok).toBe(true);
    expect(after(reopened.reopened_at, waited)).toBe("t");
    expect(rows(at.id)).toBe("reopened 500 0 0");
  });

  it("two reopens of one close: the second waits and is already_reopened", async () => {
    const at = await withCash();
    const first = await answered("staff", closeSql(at.request));
    const one = await held("owner", reopenSql(first.close_id), mark("r4e"));
    const two = answered("owner", reopenSql(first.close_id, mark("r4f")));
    await seenWaitingForLock(mark("r4f"));
    expect((await one.done()).ok).toBe(true);
    expect(await two).toEqual({ ok: false, reason: "already_reopened" });
  });

  /** withCash(), with 250 paid out too. */
  async function withExpense() {
    const at = await place();
    await answered("staff", paySql(at.order, thb(500)));
    const spent = await answered("staff", spendSql(at.id, thb(250)));
    return {
      ...at,
      shown: await preview(at.id),
      voidSql: (marker = "") =>
        `select platform.void_cash_expense('${bangkok.id}', '${spent.expense_id as string}', 'Typed twice')${marker && ` /* ${marker} */`};`,
    };
  }

  it("R5a: a void written and not committed: the close waits for it, then does not count the expense", async () => {
    const at = await withExpense();
    expect(at.shown.figures.cash_paid_out).toBe(thb(250));
    const voiding = await held("owner", at.voidSql(), mark("r5a"));
    const seen: Figures = { ...at.shown.figures, cash_paid_out: 0 };
    const closing = answered(
      "staff",
      closeSql(
        closeRequest({ ...at.shown, figures: seen }, at.id, thb(500)),
        mark("r5b"),
      ),
    );
    await seenWaitingForLock(mark("r5b"));
    expect((await voiding.done()).ok).toBe(true);
    expect(await closing).toMatchObject({ ok: true });
    expect(rows(at.id)).toBe("closed 500 0 1");
  });

  it("R5b: a close written and not committed: the void waits for it, then is expense_closed", async () => {
    const at = await withExpense();
    const closing = await held(
      "staff",
      closeSql(closeRequest(at.shown, at.id, thb(250))),
      mark("r5c"),
    );
    const voiding = answered("owner", at.voidSql(mark("r5d")));
    await seenWaitingForLock(mark("r5d"));
    expect((await closing.done()).ok).toBe(true);
    expect(await voiding).toEqual({ ok: false, reason: "expense_closed" });
    expect(rows(at.id)).toBe("closed 500 250 2");
  });

  it("R6: a save of the location that keeps its row past 6 seconds: a close and a reopen give up with 55P03 before the API's 8 (their caller answers try_again), and nothing is written", async () => {
    const at = await withCash();
    const closed = await withCash();
    const made = await answered("staff", closeSql(closed.request));
    const gate = await closedGate();
    const saving = sqlBackground(
      [
        "begin;",
        `update platform.locations set address = 'Moved' where id in ('${at.id}', '${closed.id}');`,
        gate.wait(mark("r6")),
        "commit;",
      ].join("\n"),
    );
    await holding(mark("r6"), saving);
    const refused = await Promise.all([
      bangkok.members.staff.db.rpc(
        "close_cash" as never,
        { p_tenant_id: bangkok.id, p_close: at.request } as never,
      ),
      bangkok.members.owner.db.rpc(
        "reopen_cash_close" as never,
        {
          p_tenant_id: bangkok.id,
          p_close_id: made.close_id,
          p_reason: "Recount",
        } as never,
      ),
    ]);
    for (const { data, error } of refused) {
      expect(data).toBeNull();
      expect((error as { code?: string } | null)?.code).toBe("55P03");
    }
    await stillHolding(mark("r6"));
    expect(rows(at.id)).toBe("none");
    expect(rows(closed.id)).toBe("closed 500 0 1");
    await gate.open();
    expect((await saving).failed).toBe("");
    expect((await answered("staff", closeSql(at.request))).ok).toBe(true);
  });

  it("R7: two closes with one key: the second waits and is answered with the first's close; one row", async () => {
    const at = await withCash();
    const first = await held("staff", closeSql(at.request), mark("r7a"));
    const second = answered("staff", closeSql(at.request, mark("r7b")));
    await seenWaitingForLock(mark("r7b"));
    const made = await first.done();
    expect(made).toMatchObject({ ok: true, repeat: false });
    expect(await second).toEqual({ ...made, repeat: true });
    expect(rows(at.id)).toBe("closed 500 0 1");
  });

  it("R8: a booking written and not committed (its rental holds the location's row for key share): the close does not wait", async () => {
    const at = await withCash();
    const order = await makeOrder(bangkok);
    const gate = await closedGate();
    const booking = sqlBackground(
      [
        "begin;",
        `insert into platform.rentals (tenant_id, order_id, product_id, product_type, location_id, quantity, starts_at, ends_at, status, position)
         values ('${bangkok.id}', '${order}', '${product}', 'vehicle', '${at.id}', 1, '2035-02-01T03:00:00Z', '2035-02-02T03:00:00Z', 'booked', 0);`,
        gate.wait(mark("r8")),
        "commit;",
      ].join("\n"),
    );
    await holding(mark("r8"), booking);
    expect((await answered("staff", closeSql(at.request))).ok).toBe(true);
    await stillHolding(mark("r8"));
    await gate.open();
    expect((await booking).failed).toBe("");
  });

  it("R10: an expense written and not committed: the close does not wait for it and does not count it; it is uncounted after both", async () => {
    const at = await withCash();
    const spending = await held(
      "staff",
      spendSql(at.id, thb(250)),
      mark("r10"),
    );
    expect((await answered("staff", closeSql(at.request))).ok).toBe(true);
    await stillHolding(mark("r10"));
    expect((await spending.done()).ok).toBe(true);
    expect(rows(at.id)).toBe("closed 500 0 1");
    expect((await preview(at.id)).figures.cash_paid_out).toBe(thb(250));
  });

  it.each([
    ["commits", "commit;", { ok: false, reason: "key_reused" }, "none"],
    ["rolls back", "rollback;", { ok: true, repeat: false }, "closed 500 0 1"],
  ])(
    "R11: one key at two locations at once, and the first %s: the second, which waited at the key, answers for itself",
    async (_, end, answer, left) => {
      const [a, b] = [await withCash(), await withCash()];
      const key = randomUUID();
      const n = end.slice(0, 1);
      const first = await held(
        "staff",
        closeSql({ ...a.request, idempotency_key: key }),
        mark(`r11a${n}`),
        end,
      );
      const second = answered(
        "staff",
        closeSql({ ...b.request, idempotency_key: key }, mark(`r11b${n}`)),
      );
      await seenWaitingForLock(mark(`r11b${n}`));
      await first.done();
      expect(await second).toMatchObject(answer);
      expect(rows(b.id)).toBe(left);
      expect(
        sqlValue(
          `select count(*) from platform.cash_closes where idempotency_key = '${key}';`,
        ),
      ).toBe("1");
    },
  );

  it.each([
    ["commits", "commit;", { ok: false, reason: "try_again" }, "none"],
    ["rolls back", "rollback;", { ok: true, repeat: false }, "closed 70 0 1"],
  ])(
    "a payment whose order gets its first rental at another location while the default location's close counts it, and that close %s: the other location's close waits at the item, then answers",
    async (_, end, answer, left) => {
      // The default location's zone, so that it is about midday there too.
      sqlValue(
        `update platform.locations set timezone = '${zone}' where id = '${bangkok.locationId}';`,
      );
      const n = end.slice(0, 1);
      const order = await makeOrder(bangkok);
      await addCharge(bangkok, order, { total: thb(5000) });
      await answered("staff", paySql(order, thb(70)));
      const shown = await preview(bangkok.locationId);
      const first = await held(
        "staff",
        closeSql(
          closeRequest(shown, bangkok.locationId, 0, { note: "Not counted" }),
        ),
        mark(`item-a${n}`),
        end,
      );
      const made = await place();
      sqlValue(
        `insert into platform.rentals (tenant_id, order_id, product_id, product_type, location_id, quantity, starts_at, ends_at, status, position)
         values ('${bangkok.id}', '${order}', '${product}', 'vehicle', '${made.id}', 1, '2035-02-01T03:00:00Z', '2035-02-02T03:00:00Z', 'booked', 0);`,
      );
      const there = await preview(made.id);
      expect(there.figures.cash_in).toBe(thb(70));
      const second = answered(
        "staff",
        closeSql(closeRequest(there, made.id, thb(70)), mark(`item-b${n}`)),
      );
      await seenWaitingForLock(mark(`item-b${n}`));
      const one = await first.done();
      expect(await second).toMatchObject(answer);
      expect(rows(made.id)).toBe(left);
      // The day is open again for the other case.
      if (n === "c") await answered("owner", reopenSql(one.close_id));
    },
  );

  // ------------------------------------------------------ cash collected

  const collectSql = (
    locationId: string,
    amount: number,
    marker = "",
    key: string = randomUUID(),
  ) =>
    `select platform.record_cash_collection('${bangkok.id}', '${JSON.stringify({ location_id: locationId, amount, idempotency_key: key })}'::jsonb)${marker && ` /* ${marker} */`};`;
  const voidCollectionSql = (id: string, marker = "") =>
    `select platform.void_cash_collection('${bangkok.id}', '${id}', 'Typed twice')${marker && ` /* ${marker} */`};`;
  /** withCash(), with 200 of the 500 collected, and what its preview shows. */
  async function withCollection() {
    const at = await place();
    await answered("staff", paySql(at.order, thb(500)));
    const made = await answered("staff", collectSql(at.id, thb(200)));
    const shown = await preview(at.id);
    expect(shown.figures.cash_collected).toBe(thb(200));
    return {
      ...at,
      shown,
      collection: made.collection_id as string,
      request: closeRequest(shown, at.id, thb(300)),
    };
  }
  /** Each close of the location: its status, cash collected and live items. */
  const collectedRows = (locationId: string) =>
    sqlValue(
      `select coalesce(string_agg(c.status || ' ' || c.cash_collected / 100
         || ' ' || (select count(*) from platform.cash_close_items i where i.close_id = c.id and i.live), ', ' order by c.at), 'none')
       from platform.cash_closes c where c.location_id = '${locationId}';`,
    );
  const isVoided = (id: string) =>
    sqlValue(
      `select voided_at is not null from platform.cash_collections where id = '${id}';`,
    );

  it("C1: a close written and not committed: the void of a collection waits for it, then is collection_closed", async () => {
    const at = await withCollection();
    const closing = await held("staff", closeSql(at.request), mark("c1a"));
    const voiding = answered(
      "owner",
      voidCollectionSql(at.collection, mark("c1b")),
    );
    await seenWaitingForLock(mark("c1b"));
    expect((await closing.done()).ok).toBe(true);
    expect(await voiding).toEqual({ ok: false, reason: "collection_closed" });
    expect(isVoided(at.collection)).toBe("f");
    expect(collectedRows(at.id)).toBe("closed 200 2");
  });

  it("C2: a void of a collection written and not committed: the close waits for it, then does not count the collection", async () => {
    const at = await withCollection();
    const voiding = await held(
      "owner",
      voidCollectionSql(at.collection),
      mark("c2a"),
    );
    const seen: Figures = { ...at.shown.figures, cash_collected: 0 };
    const closing = answered(
      "staff",
      closeSql(
        closeRequest({ ...at.shown, figures: seen }, at.id, thb(500)),
        mark("c2b"),
      ),
    );
    await seenWaitingForLock(mark("c2b"));
    expect((await voiding.done()).ok).toBe(true);
    expect(await closing).toMatchObject({ ok: true });
    expect(collectedRows(at.id)).toBe("closed 0 1");
  });

  it("C3: a reopen written and not committed: the void of a collection its close counted waits for it, then succeeds, timed from when it had the row", async () => {
    const at = await withCollection();
    const closed = await answered("staff", closeSql(at.request));
    const reopening = await held(
      "owner",
      reopenSql(closed.close_id),
      mark("c3a"),
    );
    const voiding = answered(
      "owner",
      voidCollectionSql(at.collection, mark("c3b")),
    );
    await seenWaitingForLock(mark("c3b"));
    const waited = now();
    expect((await reopening.done()).ok).toBe(true);
    const done = await voiding;
    expect(done.ok).toBe(true);
    expect(after(done.voided_at, waited)).toBe("t");
    expect((await preview(at.id)).figures.cash_collected).toBe(0);
  });

  it("C4: a collection written and not committed: the close does not wait for it and does not count it; the next one will", async () => {
    const at = await withCash();
    const collecting = await held(
      "staff",
      collectSql(at.id, thb(200)),
      mark("c4"),
    );
    expect((await answered("staff", closeSql(at.request))).ok).toBe(true);
    await stillHolding(mark("c4"));
    expect((await collecting.done()).ok).toBe(true);
    expect(collectedRows(at.id)).toBe("closed 0 1");
    expect((await preview(at.id)).figures.cash_collected).toBe(thb(200));
  });

  it("C5: a close written and not committed: a collection is recorded without waiting; it is uncounted after both, for the next close", async () => {
    const at = await withCash();
    const closing = await held("staff", closeSql(at.request), mark("c5"));
    expect((await answered("staff", collectSql(at.id, thb(200)))).ok).toBe(
      true,
    );
    await stillHolding(mark("c5"));
    expect((await closing.done()).ok).toBe(true);
    expect(collectedRows(at.id)).toBe("closed 0 1");
    expect((await preview(at.id)).figures.cash_collected).toBe(thb(200));
  });

  it("C6: a collection saved while a close waits for the location's row, before it reads: figures_changed, nothing written", async () => {
    const at = await withCash();
    const gate = await closedGate();
    const saving = sqlBackground(
      [
        "begin;",
        `select 1 from platform.locations where id = '${at.id}' for no key update;`,
        gate.wait(mark("c6a")),
        "commit;",
      ].join("\n"),
    );
    await holding(mark("c6a"), saving);
    const closing = answered("staff", closeSql(at.request, mark("c6b")));
    await seenWaitingForLock(mark("c6b"));
    expect((await answered("staff", collectSql(at.id, thb(200)))).ok).toBe(
      true,
    );
    await gate.open();
    expect((await saving).failed).toBe("");
    expect(await closing).toMatchObject({
      ok: false,
      reason: "figures_changed",
      figures: { cash_in: thb(500), cash_collected: thb(200) },
    });
    expect(collectedRows(at.id)).toBe("none");
  });

  it("C7: two voids of one collection: the second waits and is already_voided", async () => {
    const at = await withCollection();
    const one = await held(
      "owner",
      voidCollectionSql(at.collection),
      mark("c7a"),
    );
    const two = answered(
      "owner",
      voidCollectionSql(at.collection, mark("c7b")),
    );
    await seenWaitingForLock(mark("c7b"));
    expect((await one.done()).ok).toBe(true);
    expect(await two).toEqual({ ok: false, reason: "already_voided" });
  });

  it.each([
    [
      "the same request, and the first commits: a repeat of its row",
      200,
      "commit;",
      { ok: true, repeat: true },
      "200",
    ],
    [
      "another amount, and the first commits: key_reused",
      2000,
      "commit;",
      { ok: false, reason: "key_reused" },
      "200",
    ],
    [
      "another amount, and the first rolls back: it writes the row itself",
      2000,
      "rollback;",
      { ok: true, repeat: false },
      "2000",
    ],
  ])(
    "C8: two record_cash_collection() calls with one key at once; the second waits at the key. %s; one row",
    async (_, amount, end, answer, left) => {
      const at = await place();
      const key = randomUUID();
      const n = `${amount}${end.slice(0, 1)}`;
      const first = await held(
        "staff",
        collectSql(at.id, thb(200), "", key),
        mark(`c8a${n}`),
        end,
      );
      const second = answered(
        "staff",
        collectSql(at.id, thb(amount), mark(`c8b${n}`), key),
      );
      await seenWaitingForLock(mark(`c8b${n}`));
      const made = await first.done();
      const got = await second;
      expect(got).toMatchObject(answer);
      if (got.repeat) expect(got.collection_id).toBe(made.collection_id);
      expect(
        sqlValue(
          `select string_agg((amount / 100)::text, ',') from platform.cash_collections where idempotency_key = '${key}';`,
        ),
      ).toBe(left);
    },
  );

  it("C9: a save of the location that keeps its row past 6 seconds: the void of a collection gives up with 55P03 before the API's 8, and nothing is written", async () => {
    const at = await withCollection();
    const gate = await closedGate();
    const saving = sqlBackground(
      [
        "begin;",
        `update platform.locations set address = 'Moved' where id = '${at.id}';`,
        gate.wait(mark("c9")),
        "commit;",
      ].join("\n"),
    );
    await holding(mark("c9"), saving);
    const { data, error } = await bangkok.members.owner.db.rpc(
      "void_cash_collection",
      {
        p_tenant_id: bangkok.id,
        p_collection_id: at.collection,
        p_reason: "Typed twice",
      },
    );
    expect(data).toBeNull();
    expect(error?.code).toBe("55P03");
    await stillHolding(mark("c9"));
    await gate.open();
    expect((await saving).failed).toBe("");
    expect(isVoided(at.collection)).toBe("f");
  });

  it("C10: a live item of the collection written at the same moment by something that did not take the location's row (by hand: no function does): the close waits at the item, then is try_again, and nothing is written", async () => {
    const at = await withCollection();
    const elsewhere = await withCash();
    const there = await answered("staff", closeSql(elsewhere.request));
    const gate = await closedGate();
    const writing = sqlBackground(
      [
        "begin;",
        `insert into platform.cash_close_items (tenant_id, close_id, collection_id, business_date, bucket, amount, late)
         values ('${bangkok.id}', '${there.close_id}', '${at.collection}', '2027-01-04', 'cash_collected', -20000, false);`,
        gate.wait(mark("c10a")),
        "commit;",
      ].join("\n"),
    );
    await holding(mark("c10a"), writing);
    const closing = answered("staff", closeSql(at.request, mark("c10b")));
    await seenWaitingForLock(mark("c10b"));
    await gate.open();
    expect((await writing).failed).toBe("");
    expect(await closing).toEqual({ ok: false, reason: "try_again" });
    expect(collectedRows(at.id)).toBe("none");
  });
});

// Last: it leaves a live close dated 4 January 2027 at the shop's default
// location, which the close's races above close on the day they run.
describe("a void against a close of the same location", () => {
  it("the close holds the location's row and has counted the ฿250 expense, not committed; the void sent meanwhile waits there, then answers expense_closed; the expense is not voided", async () => {
    const owner = bangkok.members.owner.id;
    // Its own location, so the close it leaves is in no other test's way:
    // cash close 2's races close the default location.
    const kiosk = sqlValue(
      `insert into platform.locations (tenant_id, name, timezone)
       values ('${bangkok.id}', 'Kiosk', 'Asia/Bangkok') returning id;`,
    ).split("\n")[0];
    const recorded = sql(
      [
        "begin;",
        actingAs(owner),
        recordSql({
          location_id: kiosk,
          amount: 25000,
          category: "fuel",
          description: "Fuel",
          idempotency_key: randomUUID(),
        }),
        "commit;",
      ].join("\n"),
    );
    expect(recorded.failed).toBe("");
    const expense = String(answers(recorded.out)[0].expense_id);
    const close = randomUUID();
    const gate = await closedGate();
    const marker = `cash-void-a-${tag}`;
    const closing = sqlBackground(
      [
        "begin;",
        `select 1 from platform.locations where id = '${kiosk}' for no key update;`,
        `insert into platform.cash_closes (
           id, tenant_id, location_id, business_date, timezone, currency, opening_float,
           cash_in, cash_refunds, cash_paid_out, deposit_cash_in, deposit_cash_out,
           expected_cash, counted_cash, difference, note, closed_by, at, idempotency_key)
         values (
           '${close}', '${bangkok.id}', '${kiosk}', '2027-01-04', 'Asia/Bangkok',
           '${bangkok.currency}', 25000, 0, 0, 25000, 0, 0, 0, 0, 0, null,
           '${owner}', '2027-01-04T13:00:00Z', gen_random_uuid());`,
        `insert into platform.cash_close_items (
           tenant_id, close_id, expense_id, business_date, bucket, amount, late)
         values ('${bangkok.id}', '${close}', '${expense}', '2027-01-04', 'cash_paid_out', -25000, false);`,
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, closing);
    const voiding = sqlBackground(
      [
        "begin;",
        actingAs(owner),
        `select platform.void_cash_expense('${bangkok.id}', '${expense}', 'Typed twice') /* cash-void-b-${tag} */;`,
        "commit;",
      ].join("\n"),
    );
    try {
      await seenWaitingForLock(`cash-void-b-${tag}`);
    } finally {
      await gate.open();
    }
    const [a, b] = await Promise.all([closing, voiding]);
    expect(a.failed).toBe("");
    expect(b.failed).toBe("");
    expect(answers(b.out)[0]).toEqual({ ok: false, reason: "expense_closed" });
    expect(
      sqlValue(
        `select (voided_at is null)::text from platform.cash_expenses where id = '${expense}';`,
      ),
    ).toBe("true");
  });
});
