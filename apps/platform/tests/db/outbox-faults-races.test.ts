/**
 * The sender's two calls before a send, beside themselves and beside what
 * else writes an outbox row (migration 20270101003200_platform_outbox_faults;
 * root CLAUDE.md, the outbox's sender). Every order is forced: one session
 * holds its locks at a gate while the other is asked.
 *
 * start_outbox_send() never waits: whatever is busy is left for the next
 * run. So it can take part in no deadlock, though it may lock a customer.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sendDueMessages } from "@/lib/outbox/sender";
import { databaseOutboxStore } from "@/lib/outbox/store";
import { FakeTransport } from "@/lib/outbox/transport";
import type { OutboxStore } from "@/lib/outbox/types";
import {
  answered,
  holdAfter,
  holdRow,
  mergeRequest,
  mergeSql,
  person,
  runs,
  waits,
} from "./customer-merge";
import {
  addModel,
  addUnit,
  asOwner,
  BANGKOK_SHOP,
  service,
} from "./fleet-care";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { outbox, outUntil, queueAndPress as queueDue, ts } from "./order-jobs";
import { deadlocks } from "./order-status";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let before: number;
let modelId: string;

const MINUTE = 60_000;
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);
const end = new Date("2035-08-24T03:00:00Z");
const due = plus(end, 2 * MINUTE);
const BUSY = { ok: false, reason: "busy" };
const STALE = { ok: false, reason: "stale_claim" };

beforeAll(async () => {
  before = deadlocks();
  shop = await createTenant("outbox-faults-races", BANGKOK_SHOP);
  asOwner(`update platform.locations set email = 'shop@example.test' where id = '${shop.locationId}';
    update platform.tenants set overdue_alert_days = '{}' where id = '${shop.id}';`);
  modelId = await addModel(shop);
}, 120_000);

afterAll(async () => {
  expect(deadlocks()).toBe(before);
  await deleteTenant(shop);
});

/** One message to a customer, claimed by nobody yet; others are put away. */
async function message(
  fields: Record<string, unknown> = { email: "race@example.test" },
) {
  asOwner(`
    update platform.reservations set state = 'returned' where tenant_id = '${shop.id}' and state = 'out';
    update platform.notification_outbox set status = 'cancelled', held_reason = null, claimed_until = null
    where tenant_id = '${shop.id}' and status = 'queued';`);
  const customer = await person(shop, fields);
  const out = await outUntil(shop, end, customer);
  await queueDue(shop, plus(end, MINUTE));
  const row = outbox(shop).find((x) => x.payload.order_id === out.orderId)!;
  return { id: row.id, customer, orderId: out.orderId };
}
const row = (id: number) => outbox(shop).find((x) => x.id === id)!;
const claim = (now: Date): { id: number; attempt: number }[] =>
  JSON.parse(
    sqlValue(
      `select platform.claim_outbox_messages(20, ${ts(now)}, 120, '${shop.id}');`,
    ),
  ).messages;
const startSql = (id: number, attempt: number, now: Date) =>
  `platform.start_outbox_send(${id}, ${attempt}, ${ts(now)})`;

describe("two senders, one email", () => {
  it("the second run is inside its start while the first, its lease over, asks for its own: no at once, without waiting; and no again afterwards", async () => {
    const m = await message();
    const [first] = claim(due);
    const later = plus(due, 3 * MINUTE);
    const [second] = claim(later);
    expect([first!.attempt, second!.attempt]).toEqual([1, 2]);
    const holding = await holdAfter(null, startSql(m.id, 2, later));
    // Its own clock says its lease still runs: only the database knows better.
    expect(answered(await runs(null, startSql(m.id, 1, due)))).toEqual(STALE);
    expect(answered(await runs(null, startSql(m.id, 2, later)))).toEqual(BUSY);
    expect(answered(await holding.finish())).toMatchObject({ ok: true });
    expect(answered(await runs(null, startSql(m.id, 1, due)))).toEqual(STALE);
  });

  it("two whole runs, the first held between its yes and the provider until the second has sent: the provider takes one email", async () => {
    const m = await message();
    const provider = new FakeTransport();
    const inner = databaseOutboxStore();
    const send = (now: Date, store: OutboxStore = inner) =>
      sendDueMessages({
        config: {
          enabled: true,
          from: "Mango Works <sender@example.test>",
          environment: "test",
        },
        store,
        transport: provider,
        now: () => now,
        tenantId: shop.id,
      });
    let second: Awaited<ReturnType<typeof send>> | undefined;
    const first = await send(due, {
      claim: (...args) => inner.claim(...args),
      start: (...args) => inner.start(...args),
      keep: async (...args) => {
        const kept = await inner.keep(...args);
        // Its words are kept, and it stands still past its lease.
        second = await send(plus(due, 10 * MINUTE));
        return kept;
      },
      finish: (...args) => inner.finish(...args),
    });
    expect(second).toMatchObject({ sent: 1 });
    expect(provider.sent).toHaveLength(1);
    expect([provider.repeats, provider.conflicts]).toEqual([1, 0]);
    // One email, counted once: by the run that recorded it.
    expect(first).toMatchObject({ sent: 0, failed: 0, retried: 0 });
    expect(row(m.id).status).toBe("sent");
  });

  it.each(["claimed", "started", "sending"] as const)(
    "two senders whose clocks differ by more than the lease, the one that is ahead comes when the other has %s the message: the provider takes one email, one run counts it",
    async (moment) => {
      const m = await message();
      const provider = new FakeTransport();
      const inner = databaseOutboxStore();
      const send = (now: Date, store: OutboxStore = inner) =>
        sendDueMessages({
          config: {
            enabled: true,
            from: "Mango Works <sender@example.test>",
            environment: "test",
          },
          store,
          transport: provider,
          now: () => now,
          tenantId: shop.id,
        });
      // The same moment; the second server's clock is 3 minutes ahead.
      let ahead: Awaited<ReturnType<typeof send>> | undefined;
      const now = async (at: typeof moment) => {
        if (at === moment && !ahead) {
          ahead = {} as never;
          ahead = await send(plus(due, 3 * MINUTE));
        }
      };
      provider.beforeSend = () => now("sending");
      const behind = await send(due, {
        claim: async (...args) => {
          const answer = await inner.claim(...args);
          await now("claimed");
          return answer;
        },
        start: async (...args) => {
          const answer = await inner.start(...args);
          await now("started");
          return answer;
        },
        keep: (...args) => inner.keep(...args),
        finish: (...args) => inner.finish(...args),
      });
      expect(provider.sent).toHaveLength(1);
      expect(provider.conflicts).toBe(0);
      expect(behind.sent + ahead!.sent).toBe(1);
      expect(row(m.id).status).toBe("sent");
    },
  );

  it("a pin: the one whose clock is behind comes second: the message isn't free for it, and nothing is written", async () => {
    const m = await message();
    claim(plus(due, 3 * MINUTE));
    const before = row(m.id);
    expect(claim(due)).toEqual([]);
    expect(row(m.id)).toEqual(before);
  });

  it("a claim beside a start: the message is passed over, without waiting", async () => {
    const m = await message();
    claim(due);
    const holding = await holdAfter(null, startSql(m.id, 1, due));
    const other = answered(
      await runs(
        null,
        `platform.claim_outbox_messages(20, ${ts(plus(due, 10 * MINUTE))}, 120, '${shop.id}')`,
      ),
    ) as unknown as { messages: unknown[] };
    expect(other.messages).toEqual([]);
    expect(answered(await holding.finish())).toMatchObject({ ok: true });
  });
});

describe("a start beside a merge of the order's customer", () => {
  const merging = async (keep: string, merge: string) =>
    mergeSql(shop, await mergeRequest(keep, merge, { accept_lost: true }));

  it("the merge first: busy, without waiting; when it is done, the email is the kept customer's", async () => {
    const m = await message({ email: "merged@example.test" });
    const keep = await person(shop, { email: "kept@example.test" });
    claim(due);
    const merge = await holdAfter(
      shop.members.owner.id,
      await merging(keep, m.customer),
    );
    expect(answered(await runs(null, startSql(m.id, 1, due)))).toEqual(BUSY);
    expect(answered(await merge.finish()).ok).toBe(true);
    expect(answered(await runs(null, startSql(m.id, 1, due)))).toMatchObject({
      ok: true,
      message: { to: ["kept@example.test"] },
    });
    expect(row(m.id).customer_id).toBe(keep);
  });

  it("the start first: the merge waits for the message, then moves it; the retry has the same address or is canceled", async () => {
    const m = await message({ email: "merged@example.test" });
    const keep = await person(shop, { email: "kept@example.test" });
    claim(due);
    const start = await holdAfter(null, startSql(m.id, 1, due));
    const merge = await waits(
      shop.members.owner.id,
      await merging(keep, m.customer),
    );
    expect(answered(await start.finish())).toMatchObject({
      ok: true,
      message: { to: ["merged@example.test"] },
    });
    expect(answered(await merge.run).ok).toBe(true);
    expect(row(m.id).customer_id).toBe(keep);
  });

  it("the order was given to a customer who is being merged at that moment: busy, without waiting, in either order no deadlock", async () => {
    const m = await message();
    const next = await person(shop, { email: "next@example.test" });
    const keep = await person(shop, { email: "last@example.test" });
    asOwner(
      `update platform.orders set customer_id = '${next}' where id = '${m.orderId}';`,
    );
    claim(due);
    const merge = await holdAfter(
      shop.members.owner.id,
      await merging(keep, next),
    );
    expect(answered(await runs(null, startSql(m.id, 1, due)))).toEqual(BUSY);
    expect(answered(await merge.finish()).ok).toBe(true);

    const start = await holdAfter(null, startSql(m.id, 1, due));
    const back = await waits(
      shop.members.owner.id,
      await merging(await person(shop, {}), keep),
    );
    expect(answered(await start.finish())).toMatchObject({
      ok: true,
      message: { to: ["last@example.test"] },
    });
    expect(answered(await back.run).ok).toBe(true);
  });

  it("somebody saves the customer (their row held for no key update): the start doesn't mind", async () => {
    const m = await message();
    const next = await person(shop, { email: "saved@example.test" });
    asOwner(
      `update platform.orders set customer_id = '${next}' where id = '${m.orderId}';`,
    );
    claim(due);
    const held = await holdRow(
      `select 1 from platform.customers where id = '${next}' for no key update;`,
    );
    expect(answered(await runs(null, startSql(m.id, 1, due)))).toMatchObject({
      ok: true,
    });
    await held.release();
  });
});

describe("a start beside a renewal's correction", () => {
  const today = new Date("2035-09-10T03:00:00Z");
  async function reminder() {
    await message();
    const { data, error } = await shop.members.owner.db.rpc("record_renewal", {
      p_tenant_id: shop.id,
      p_renewal: {
        unit_id: await addUnit(shop, modelId),
        kind: "road_tax",
        expires_at: "2035-09-20",
      },
    });
    if (error) throw error;
    const renewal = (data as { id: string }).id;
    const { error: failed } = await service.rpc("queue_renewal_notifications", {
      p_now: today.toISOString(),
    });
    expect(failed).toBeNull();
    const [mine] = claim(today).filter(
      (c) => row(c.id).payload.renewal_id === renewal,
    );
    return { id: mine!.id, renewal };
  }
  const correct = (renewal: string) =>
    `platform.update_renewal('${shop.id}', '${JSON.stringify({
      id: renewal,
      kind: "road_tax",
      provider: null,
      reference_no: null,
      starts_at: null,
      expires_at: "2036-09-20",
    })}'::jsonb)`;

  it("the correction first: busy; when it is done, the old date is not sent", async () => {
    const m = await reminder();
    const first = await holdAfter(shop.members.staff.id, correct(m.renewal));
    expect(answered(await runs(null, startSql(m.id, 1, today)))).toEqual(BUSY);
    expect((await first.finish()).failed).toBe("");
    expect(answered(await runs(null, startSql(m.id, 1, today)))).toMatchObject({
      ok: false,
    });
    // In the sender's hands when it was corrected: stale from then on.
    expect(row(m.id).status).toBe("expired");
  });

  it("the start first: the correction waits for it, and the message is never tried again", async () => {
    const m = await reminder();
    const start = await holdAfter(null, startSql(m.id, 1, today));
    const second = await waits(shop.members.staff.id, correct(m.renewal));
    expect(answered(await start.finish())).toMatchObject({ ok: true });
    expect((await second.run).failed).toBe("");
    // In the sender's hands when it was corrected: stale from then on.
    expect(answered(await runs(null, startSql(m.id, 1, today)))).toMatchObject({
      ok: false,
    });
    expect(row(m.id).status).toBe("expired");
  });
});
