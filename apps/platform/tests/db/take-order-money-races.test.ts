/**
 * platform.take_order_money() (20270101003690) under true concurrency. On
 * gates, never on a clock: another session holds the order's row, both calls
 * are seen waiting for it, then the row is let go.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  sqlBackground,
  type TestTenant,
  until,
} from "./helpers";
import {
  addCharge,
  brokenInvariants,
  deadlocks,
  makeOrder,
  money,
} from "./ledger";
import { BANGKOK, brokenChecks, papers, switchOn } from "./papers";
import { type MoneyAnswer, part, rowsOf } from "./take-order-money";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let before: number;
const RENTAL = 75_000;
const DEPOSIT = 200_000;
const BOTH_ROWS = [`deposit_in cash ${DEPOSIT}`, `payment cash ${RENTAL}`];

beforeAll(async () => {
  shop = await createTenant("one-pay-race", BANGKOK);
  await switchOn(shop);
  before = deadlocks();
}, 120_000);

afterAll(async () => {
  try {
    expect(brokenInvariants(shop)).toEqual([]);
    expect(brokenChecks(shop)).toEqual([]);
    expect(deadlocks()).toBe(before);
  } finally {
    await deleteTenant(shop);
  }
}, 120_000);

async function owing() {
  const id = await makeOrder(shop);
  await addCharge(shop, id, { total: RENTAL, groups: [[700, RENTAL]] });
  return id;
}

const request = (orderId: string, more: Record<string, unknown> = {}) => ({
  order_id: orderId,
  method: "cash",
  rental: part(RENTAL),
  deposit: part(DEPOSIT),
  // owing() asks no deposit; what is typed may be more than what is asked.
  shown: { rental_open: RENTAL, deposit_due: 0 },
  ...more,
});

type Who = "owner" | "manager" | "staff";
/** One call as a signed-in member, in a session of its own. */
const call = (who: Who, fn: string, args: string) => `
  begin;
  select set_config('request.jwt.claims',
    '{"sub":"${shop.members[who].id}","role":"authenticated"}', true);
  set local role authenticated;
  select platform.${fn}('${shop.id}', '${args}'::jsonb)::text;
  commit;`;
const takeIt = (who: Who, body: unknown) =>
  call(who, "take_order_money", JSON.stringify(body));

/**
 * The calls, all waiting behind a session that holds `orderId`'s row, seen
 * waiting, then let go. Their answers, in the order given.
 */
async function behindTheRow(
  orderId: string,
  calls: string[],
): Promise<MoneyAnswer[]> {
  const gate = await closedGate();
  const marker = `row-${randomUUID().slice(0, 8)}`;
  const holder = sqlBackground(`
    begin;
    select 1 from platform.orders where id = '${orderId}' for no key update;
    ${gate.wait(marker)}
    commit;`);
  await holding(marker, holder);
  const running = calls.map((c) => sqlBackground(c));
  await until(
    `select 'all' where (
       select count(*) from pg_stat_activity a
       where a.wait_event_type = 'Lock' and a.query like '%${orderId}%'
         and a.query like '%platform.%' and a.pid <> pg_backend_pid()
     ) = ${calls.length};`,
  );
  await gate.open();
  expect((await holder).failed).toBe("");
  return Promise.all(
    running.map(async (r) => {
      const { out, failed } = await r;
      expect(failed).toBe("");
      return JSON.parse(
        out.split("\n").find((l) => l.startsWith('{"') && l.includes('"ok"'))!,
      ) as MoneyAnswer;
    }),
  );
}

describe("two at the same moment", () => {
  it("one window, sent twice: stored once, both get the same rows, one of them as a repeat; two papers", async () => {
    const id = await owing();
    const body = request(id);
    const answers = await behindTheRow(id, [
      takeIt("staff", body),
      takeIt("staff", body),
    ]);
    expect(answers.map((a) => a.ok)).toEqual([true, true]);
    expect(answers.filter((a) => a.repeat)).toHaveLength(1);
    expect(new Set(answers.map((a) => a.rental!.payment_id)).size).toBe(1);
    expect(new Set(answers.map((a) => a.deposit!.payment_id)).size).toBe(1);
    expect(await rowsOf(id)).toEqual(BOTH_ROWS);
    expect((await papers(id)).map((p) => p.kind).sort()).toEqual(["DP", "TI"]);
  });

  it("two people, two windows, one order: the first is stored whole, the second refused whole", async () => {
    const id = await owing();
    const answers = await behindTheRow(id, [
      takeIt("staff", request(id)),
      takeIt("manager", request(id)),
    ]);
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    expect(answers.find((a) => !a.ok)).toEqual({
      ok: false,
      reason: "figures_changed",
      rental_open: 0,
      deposit_due: 0,
    });
    expect(await rowsOf(id)).toEqual(BOTH_ROWS);
    expect((await money(shop, id)).balance).toBe(0);
    expect((await papers(id)).map((p) => p.kind).sort()).toEqual(["DP", "TI"]);
  });

  it.each([
    ["the deposit", ["deposit"], [RENTAL, 0]],
    ["the rental", ["rental"], [0, DEPOSIT]],
    ["both", ["rental", "deposit"], [0, 0]],
  ] as const)(
    "two tablets that show the same take %s: stored once, the other gets both new numbers; the first sent again gets its answer",
    async (_, parts, now) => {
      const id = await makeOrder(shop);
      await addCharge(shop, id, {
        total: RENTAL,
        groups: [[700, RENTAL]],
        deposit: DEPOSIT,
      });
      const pressed = () => ({
        order_id: id,
        method: "cash",
        ...Object.fromEntries(
          parts.map((p) => [p, part(p === "rental" ? RENTAL : DEPOSIT)]),
        ),
        shown: { rental_open: RENTAL, deposit_due: DEPOSIT },
      });
      const bodies = [pressed(), pressed()];
      const answers = await behindTheRow(id, [
        takeIt("staff", bodies[0]),
        takeIt("manager", bodies[1]),
      ]);
      expect(answers.filter((a) => a.ok)).toHaveLength(1);
      expect(answers.find((a) => !a.ok)).toEqual({
        ok: false,
        reason: "figures_changed",
        rental_open: now[0],
        deposit_due: now[1],
      });
      const rows = await rowsOf(id);
      expect(rows).toEqual(
        BOTH_ROWS.filter((r) =>
          (parts as readonly string[]).includes(
            r.startsWith("payment") ? "rental" : "deposit",
          ),
        ),
      );
      const first = answers.findIndex((a) => a.ok);
      const again = await sqlBackground(
        takeIt(first === 0 ? "staff" : "manager", bodies[first]),
      );
      expect(again.failed).toBe("");
      expect(again.out).toContain('"repeat": true');
      expect(await rowsOf(id)).toEqual(rows);
    },
  );

  it("beside today's payment of the same rental: one of them has the rental, never both, and no half", async () => {
    const id = await owing();
    const [mine, today] = await behindTheRow(id, [
      takeIt("staff", request(id)),
      call(
        "manager",
        "record_payment",
        JSON.stringify({ order_id: id, method: "cash", ...part(RENTAL) }),
      ),
    ]);
    expect([mine.ok, today.ok].sort()).toEqual([false, true]);
    expect(await rowsOf(id)).toEqual(
      mine.ok ? BOTH_ROWS : [`payment cash ${RENTAL}`],
    );
  });

  it("one key on two orders at once: the second call finds the key taken at the write, stores nothing, and says why when sent again", async () => {
    const [a, b] = [await owing(), await owing()];
    const key = randomUUID();
    const gate = await closedGate();
    const marker = `key-${randomUUID().slice(0, 8)}`;
    const shared = { deposit: part(DEPOSIT, key) };
    // The first has written its rows and has not committed.
    const first = sqlBackground(
      takeIt("staff", request(a, shared)).replace(
        /commit;$/,
        `reset role; ${gate.wait(marker)} commit;`,
      ),
    );
    await holding(marker, first);
    const body = request(b, shared);
    const second = sqlBackground(takeIt("manager", body));
    await until(
      `select 'waits' from pg_stat_activity x where x.wait_event_type = 'Lock' and x.query like '%${b}%' and x.pid <> pg_backend_pid();`,
    );
    await gate.open();
    expect((await first).failed).toBe("");
    const answered = await second;
    expect(answered.failed).toBe("");
    expect(answered.out).toContain('"try_again"');
    // The rental had been written before the deposit's key was met.
    expect(await rowsOf(b)).toEqual([]);
    const again = await sqlBackground(takeIt("manager", body));
    expect(again.out).toContain('"key_reused"');
    expect(await rowsOf(a)).toEqual(BOTH_ROWS);
    expect(await rowsOf(b)).toEqual([]);
  });

  it("the row is not to be had: it gives up after 6 seconds with 55P03, nothing stored", async () => {
    const id = await owing();
    const gate = await closedGate();
    const marker = `long-${randomUUID().slice(0, 8)}`;
    const holder = sqlBackground(`
      begin;
      select 1 from platform.orders where id = '${id}' for no key update;
      ${gate.wait(marker)}
      commit;`);
    await holding(marker, holder);
    const { failed } = await sqlBackground(
      `\\set VERBOSITY verbose\n${takeIt("staff", request(id))}`,
    );
    expect(failed).toContain("55P03");
    await gate.open();
    await holder;
    expect(await rowsOf(id)).toEqual([]);
  });
});
