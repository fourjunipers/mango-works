/**
 * Cash close 1: the races of cash paid out (migration
 * 20270101001500_platform_cash_close_tables). Each outcome is FORCED: one
 * session is held at a gate with its work done and not committed, the other
 * is seen waiting, then the gate opens. Nothing is left to chance.
 *
 * A void against a close is forced here with the close's two steps written by
 * hand (the location's row held, a live item inserted). The races of the
 * close itself (two closes of one day, a close beside a payment, a void, a
 * reopen, a booking) come with cash close 2, in this file.
 *
 * Its own shop.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sql,
  sqlBackground,
  sqlValue,
  type TestTenant,
} from "./helpers";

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
