/**
 * Phase 3, stage 8: the email sender (apps/platform/lib/outbox) against the
 * real outbox (claim_outbox_messages, finish_outbox_message; migration
 * 20261205000100) and a fake transport (docs/phase-3-plan.md §3.6, §8 row
 * 8; decisions 16, 28). No message leaves this machine: the only
 * transport here is FakeTransport.
 *
 * Every run is limited to this file's shop (tenantId), so other files' rows
 * are never claimed.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createTenant,
  deleteTenant,
  sql,
  sqlAs,
  type TestTenant,
} from "./helpers";
import { customerWith, outbox, outUntil, queueAndPress as queueDue, ts } from "./order-jobs";
import { sendDueMessages } from "@/lib/outbox/sender";
import { databaseOutboxStore } from "@/lib/outbox/store";
import { FakeClock, FakeTransport } from "@/lib/outbox/transport";
import type { OutboxStore } from "@/lib/outbox/types";

let shop: TestTenant;

beforeAll(async () => {
  shop = await createTenant("jobs-sender", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  sql(
    `update platform.locations set email = 'shop@example.test', name = 'Riverside' where id = '${shop.locationId}';`,
  );
  // No staff alerts in this file: each test counts its own customer
  // messages, and earlier tests' rentals are late by a later test's time.
  sql(
    `update platform.tenants set overdue_alert_days = '{}' where id = '${shop.id}';`,
  );
});

afterAll(async () => {
  await deleteTenant(shop);
});

const MINUTE = 60_000;
const DAY = 86_400_000;
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);
const LIMIT = { timeoutMs: 10_000 };
const ON = {
  enabled: true,
  from: "Mango Works <sender@example.test>",
  environment: "test",
};

/** The database store, counting its claims. */
function countingStore() {
  const inner = databaseOutboxStore();
  const store: OutboxStore & { claims: number } = {
    claims: 0,
    claim(options) {
      store.claims++;
      return inner.claim(options);
    },
    start: (...args) => inner.start(...args),
    keep: (...args) => inner.keep(...args),
    finish: (...args) => inner.finish(...args),
  };
  return store;
}

const run = (
  transport: FakeTransport,
  now: Date,
  config: {
    enabled: boolean;
    from: string | null;
    environment: string | null;
  } = ON,
  store: OutboxStore = databaseOutboxStore(),
) =>
  sendDueMessages({
    config,
    store,
    transport,
    now: () => now,
    tenantId: shop.id,
  });

/** An order's message (one per order: Mark, 2 Dec 2026). */
const rowOf = (orderId: string, kind = "end_of_rental") =>
  outbox(shop, kind).find((x) => x.payload.order_id === orderId)!;

describe("sending off (Phase 3): nothing reaches the transport", () => {
  it("the outbox is not even read; every message stays queued 'sending off'", async () => {
    const end = new Date("2035-08-01T03:00:00Z");
    const r = await outUntil(
      shop,
      end,
      await customerWith(shop, { email: "off@example.test", language: "en" }),
    );
    await queueDue(shop, plus(end, MINUTE));
    const fake = new FakeTransport();
    const store = countingStore();
    const report = await run(
      fake,
      plus(end, 2 * MINUTE),
      { enabled: false, from: null, environment: null },
      store,
    );
    expect(report).toEqual({
      enabled: false,
      expired: 0,
      canceled: 0,
      sent: 0,
      retried: 0,
      failed: 0,
      left: 0,
      unrecorded: 0,
    });
    expect(store.claims).toBe(0);
    expect(fake.attempts).toBe(0);
    expect(rowOf(r.orderId)).toMatchObject({
      status: "queued",
      held_reason: "sending_off",
      attempts: 0,
    });
  });
});

describe("sending on (against the fake transport)", () => {
  // Each test sees only its own messages: what earlier tests left queued in
  // this shop is set aside first.
  beforeEach(() => {
    const done = sql(
      `update platform.notification_outbox set status = 'cancelled', held_reason = null where tenant_id = '${shop.id}' and status = 'queued';`,
    );
    if (done.failed) throw new Error(done.failed);
  });

  it("end of rental in the customer's language, English and Thai, from the neutral sender, replies to the shop", async () => {
    const end = new Date("2035-08-02T03:00:00Z");
    const en = await outUntil(
      shop,
      end,
      await customerWith(shop, { email: "en@example.test", language: "en-GB" }),
    );
    const th = await outUntil(
      shop,
      end,
      await customerWith(shop, { email: "th@example.test", language: "th" }),
    );
    await queueDue(shop, plus(end, MINUTE));
    const fake = new FakeTransport();
    const report = await run(fake, plus(end, 2 * MINUTE));
    expect(report.sent).toBeGreaterThanOrEqual(2);
    const toEn = fake.sent.find((e) => e.to[0] === "en@example.test")!;
    const toTh = fake.sent.find((e) => e.to[0] === "th@example.test")!;
    expect(toEn.subject).toBe("Your rental from Test jobs-sender has ended");
    expect(toEn.text).toContain(en.plate);
    // 10:00 in Bangkok, the end in the place's own time.
    expect(toEn.text).toMatch(/1 Aug 2035, 10:00|2 Aug 2035, 10:00/);
    expect(toTh.subject).toContain("สิ้นสุดแล้ว");
    expect(toTh.text).toContain("กรุณานำมาคืน");
    expect(toTh.text).toContain(th.plate);
    for (const email of [toEn, toTh]) {
      expect(email.from).toBe(ON.from);
      expect(email.replyTo).toBe("shop@example.test");
      expect(email.html).toContain("<p>");
    }
    for (const r of [en, th])
      expect(rowOf(r.orderId)).toMatchObject({
        status: "sent",
        held_reason: null,
        attempts: 1,
      });
    // Sent once: a second run sends nothing more.
    const again = await run(fake, plus(end, 3 * MINUTE));
    expect(again.sent).toBe(0);
  });

  it("renewal reminders go to the shop in its language", async () => {
    const r = await outUntil(shop, new Date("2035-09-30T03:00:00Z"), null);
    const unit = sql(
      `select unit_id from platform.unit_blocks b join platform.reservations s on s.id = b.reservation_id where s.rental_id = '${r.rentalIds[0]}' limit 1;`,
    ).out;
    // Recorded by the owner (the trigger takes the recorder from the claims).
    const inserted = sqlAs(
      shop.members.owner.id,
      `insert into platform.unit_renewals (tenant_id, unit_id, kind, expires_at) values ('${shop.id}', '${unit}', 'road_tax', '2035-09-20');`,
    );
    expect(inserted.failed).toBe("");
    const now = new Date("2035-09-10T03:00:00Z");
    const queued = sql(
      `select platform_private.queue_renewal_notifications(${ts(now)});`,
    );
    expect(queued.failed).toBe("");
    expect(
      outbox(shop, "renewal_reminder").map((x) => x.payload.plate),
    ).toContain(r.plate);
    const fake = new FakeTransport();
    await run(fake, now);
    const reminder = fake.sent.find((e) => e.text.includes(r.plate))!;
    expect(reminder.to).toEqual(["shop@example.test"]);
    expect(reminder.subject).toContain(r.plate);
    // The shop's locale is Thai.
    expect(reminder.subject).toContain("หมดอายุวันที่");
    expect(reminder.replyTo).toBeUndefined();
  });

  it("a provider that fails once: retried after the backoff, then sent", async () => {
    const end = new Date("2035-08-03T03:00:00Z");
    const r = await outUntil(
      shop,
      end,
      await customerWith(shop, { email: "retry@example.test" }),
    );
    await queueDue(shop, plus(end, MINUTE));
    const fake = new FakeTransport();
    fake.failures = 1;
    const t0 = plus(end, 2 * MINUTE);
    expect((await run(fake, t0)).retried).toBe(1);
    const waiting = rowOf(r.orderId);
    expect(waiting).toMatchObject({ status: "queued", attempts: 1 });
    expect(new Date(waiting.next_attempt_at!)).toEqual(plus(t0, MINUTE));
    expect(waiting.last_error).toContain("provider unavailable");
    // Not before the backoff.
    expect((await run(fake, plus(t0, 30_000))).sent).toBe(0);
    expect((await run(fake, plus(t0, MINUTE))).sent).toBe(1);
    expect(rowOf(r.orderId)).toMatchObject({
      status: "sent",
      attempts: 2,
    });
    expect(
      fake.sent.filter((e) => e.to[0] === "retry@example.test"),
    ).toHaveLength(1);
  });

  it("a provider that keeps failing: tried 5 times over the backoff, then failed", async () => {
    const end = new Date("2035-08-04T03:00:00Z");
    const r = await outUntil(
      shop,
      end,
      await customerWith(shop, { email: "down@example.test" }),
    );
    await queueDue(shop, plus(end, MINUTE));
    const fake = new FakeTransport();
    fake.failures = 99;
    let now = plus(end, 2 * MINUTE);
    for (const wait of [0, 1, 5, 30, 120]) {
      now = plus(now, wait * MINUTE);
      await run(fake, now);
    }
    expect(rowOf(r.orderId)).toMatchObject({
      status: "failed",
      attempts: 5,
    });
    expect(fake.attempts).toBe(5);
    // Failed is final.
    await run(fake, plus(now, DAY / 2));
    expect(fake.attempts).toBe(5);
  });

  it("sending turned on late: messages that went stale while it was off are expired, not sent; one still due is sent", async () => {
    const end = new Date("2035-08-05T03:00:00Z");
    const old = await outUntil(
      shop,
      end,
      await customerWith(shop, { email: "old@example.test" }),
    );
    await queueDue(shop, plus(end, MINUTE));
    const fresh = await outUntil(
      shop,
      plus(end, 2 * DAY),
      await customerWith(shop, { email: "fresh@example.test" }),
    );
    await queueDue(shop, plus(end, 2 * DAY + MINUTE));
    const fake = new FakeTransport();
    const report = await run(fake, plus(end, 2 * DAY + 2 * MINUTE));
    expect(report.expired).toBeGreaterThanOrEqual(1);
    expect(rowOf(old.orderId)).toMatchObject({
      status: "expired",
      held_reason: null,
    });
    expect(rowOf(fresh.orderId).status).toBe("sent");
    expect(fake.sent.map((e) => e.to[0])).not.toContain("old@example.test");
    expect(fake.sent.map((e) => e.to[0])).toContain("fresh@example.test");
  });

  it("a rental returned before sending: its message is expired, not sent", async () => {
    const end = new Date("2035-08-06T03:00:00Z");
    const r = await outUntil(
      shop,
      end,
      await customerWith(shop, { email: "back@example.test" }),
    );
    await queueDue(shop, plus(end, MINUTE));
    sql(
      `update platform.reservations set state = 'returned' where rental_id = '${r.rentalIds[0]}';`,
    );
    const fake = new FakeTransport();
    await run(fake, plus(end, 2 * MINUTE));
    expect(rowOf(r.orderId).status).toBe("expired");
    expect(fake.sent).toHaveLength(0);
  });

  it("no address any more: failed at once, not retried", async () => {
    const end = new Date("2035-08-07T03:00:00Z");
    const customer = await customerWith(shop, { email: "gone@example.test" });
    const r = await outUntil(shop, end, customer);
    await queueDue(shop, plus(end, MINUTE));
    sql(`update platform.customers set email = null where id = '${customer}';`);
    const fake = new FakeTransport();
    await run(fake, plus(end, 2 * MINUTE));
    expect(rowOf(r.orderId)).toMatchObject({
      status: "failed",
      attempts: 1,
      last_error: "no_address",
    });
    expect(fake.attempts).toBe(0);
  });

  it("two runs at once never claim one message twice (the lease)", async () => {
    const end = new Date("2035-08-08T03:00:00Z");
    for (let i = 0; i < 4; i++)
      await outUntil(
        shop,
        end,
        await customerWith(shop, { email: `lease${i}@example.test` }),
      );
    await queueDue(shop, plus(end, MINUTE));
    const store = databaseOutboxStore();
    const now = plus(end, 2 * MINUTE);
    const [a, b] = await Promise.all([
      store.claim({
        limit: 2,
        now,
        leaseSeconds: 300,
        tenantId: shop.id,
        timeoutMs: 10_000,
      }),
      store.claim({
        limit: 50,
        now,
        leaseSeconds: 300,
        tenantId: shop.id,
        timeoutMs: 10_000,
      }),
    ]);
    const ids = [...a.messages, ...b.messages].map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(4);
    // And after both have committed: a third claim at the same moment
    // finds every message leased (not left to the timing of the two above).
    const third = await store.claim({
      limit: 50,
      now,
      leaseSeconds: 300,
      tenantId: shop.id,
      timeoutMs: 10_000,
    });
    expect(third.messages).toEqual([]);
    // Only the claim that holds a message records it.
    const one = a.messages[0] ?? b.messages[0]!;
    await store.finish(one.id, one.attempt + 1, { outcome: "sent" }, LIMIT);
    expect(
      sql(
        `select status from platform.notification_outbox where id = ${one.id};`,
      ).out,
    ).toBe("queued");
    await store.finish(one.id, one.attempt, { outcome: "sent" }, LIMIT);
    expect(
      sql(
        `select status from platform.notification_outbox where id = ${one.id};`,
      ).out,
    ).toBe("sent");
  });

  it("R4a: a send the provider took whose outcome could not be recorded is sent again under the same key, and the provider sends it once", async () => {
    const end = new Date("2035-08-09T03:00:00Z");
    const r = await outUntil(
      shop,
      end,
      await customerWith(shop, { email: "twice-a@example.test" }),
    );
    await queueDue(shop, plus(end, MINUTE));
    const fake = new FakeTransport();
    const inner = databaseOutboxStore();
    let failFinish = 1;
    const store: OutboxStore = {
      claim: (o) => inner.claim(o),
      start: (...args) => inner.start(...args),
      keep: (...args) => inner.keep(...args),
      finish: (...args) =>
        failFinish-- > 0
          ? Promise.reject(new Error("connection reset"))
          : inner.finish(...args),
    };
    const first = await run(fake, plus(end, 2 * MINUTE), ON, store);
    expect(first).toMatchObject({ sent: 0, unrecorded: 1 });
    // Still claimed: not before its lease is over.
    expect((await run(fake, plus(end, 3 * MINUTE), ON, store)).sent).toBe(0);
    const second = await run(fake, plus(end, 8 * MINUTE), ON, store);
    expect(second.sent).toBe(1);
    expect(
      fake.sent.filter((e) => e.to.includes("twice-a@example.test")),
    ).toHaveLength(1);
    expect(fake.repeats).toBe(1);
    expect(rowOf(r.orderId)).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("a resend after the customer's language changed: the first try's words again, under the same key; the provider answers it as a repeat, no second email, not failed", async () => {
    const end = new Date("2035-08-12T03:00:00Z");
    const customer = await customerWith(shop, {
      email: "lang@example.test",
      language: "en",
    });
    const r = await outUntil(shop, end, customer);
    await queueDue(shop, plus(end, MINUTE));
    const fake = new FakeTransport();
    const inner = databaseOutboxStore();
    let failFinish = 1;
    const store: OutboxStore = {
      claim: (o) => inner.claim(o),
      start: (...args) => inner.start(...args),
      keep: (...args) => inner.keep(...args),
      finish: (...args) =>
        failFinish-- > 0
          ? Promise.reject(new Error("connection reset"))
          : inner.finish(...args),
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        (await run(fake, plus(end, 2 * MINUTE), ON, store)).unrecorded,
      ).toBe(1);
    } finally {
      quiet.mockRestore();
    }
    sql(
      `update platform.customers set language = 'th' where id = '${customer}';`,
    );
    const again = await run(fake, plus(end, 8 * MINUTE), ON, store);
    expect(again).toMatchObject({ sent: 1, failed: 0, retried: 0 });
    // 3.1: the words are kept at the first try, so the body is the same.
    expect([fake.repeats, fake.conflicts]).toEqual([1, 0]);
    expect(
      fake.sent.filter((e) => e.to.includes("lang@example.test")),
    ).toHaveLength(1);
    expect(rowOf(r.orderId)).toMatchObject({ status: "sent" });
  });

  it("R4b: a slow provider, and the next run starting at 310 s while the first is still sending: no customer gets two", async () => {
    const end = new Date("2035-08-10T03:00:00Z");
    const orders = [];
    for (let i = 0; i < 3; i++)
      orders.push(
        await outUntil(
          shop,
          end,
          await customerWith(shop, { email: `slow${i}@example.test` }),
        ),
      );
    await queueDue(shop, plus(end, MINUTE));
    const start = plus(end, 2 * MINUTE);
    // One provider for both runs, as Resend is.
    const provider = new FakeTransport();
    let second: Awaited<ReturnType<typeof run>> | undefined;
    provider.beforeSend = async (_email, call) => {
      // Inside the first run's second send, the next run starts, after the
      // first run's lease (300 s) is over by the database's clock.
      if (call === 2) second = await run(provider, plus(start, 310_000));
    };
    const first = await run(provider, start);
    const recipients = provider.sent.flatMap((e) => e.to).sort();
    expect(recipients).toEqual([
      "slow0@example.test",
      "slow1@example.test",
      "slow2@example.test",
    ]);
    // The second run took over the two messages still out, and the first
    // run's send of the one it was sending was answered as a repeat.
    expect(provider.repeats).toBeGreaterThanOrEqual(1);
    expect(second?.sent).toBeGreaterThanOrEqual(1);
    // Each email is counted once, though two runs handed one of them over.
    expect(first.sent + (second?.sent ?? 0)).toBe(3);
    for (const o of orders) expect(rowOf(o.orderId).status).toBe("sent");
  });

  it("a run starts no send after 15 seconds and gives each 8; the next run sends the rest, each once", async () => {
    const end = new Date("2035-08-11T03:00:00Z");
    for (let i = 0; i < 5; i++)
      await outUntil(
        shop,
        end,
        await customerWith(shop, { email: `lease-stop${i}@example.test` }),
      );
    await queueDue(shop, plus(end, MINUTE));
    const clock = new FakeClock();
    const provider = new FakeTransport(clock);
    provider.latencyMs = 7_000;
    const start = plus(end, 2 * MINUTE);
    const runWith = (now: Date) =>
      sendDueMessages({
        config: ON,
        store: databaseOutboxStore(),
        transport: provider,
        now: () => now,
        clock: clock.now,
        tenantId: shop.id,
      });
    // At 0, 7 and 14 seconds; the provider is too slow for the third.
    provider.beforeSend = async (_email, call) => {
      if (call === 3) provider.latencyMs = 9_000;
    };
    const first = await runWith(start);
    expect(first).toMatchObject({ sent: 2, retried: 1, left: 2 });
    expect(provider.timeouts).toEqual([8_000, 8_000, 8_000]);
    expect(clock.ms).toBe(22_000);
    // The next run sends the other two and the one that timed out, under
    // its key: the provider had taken it and answers it as a repeat.
    provider.beforeSend = undefined;
    provider.latencyMs = 0;
    const second = await runWith(plus(start, 5 * MINUTE));
    expect(second.sent).toBe(3);
    expect(provider.repeats).toBe(1);
    const recipients = provider.sent.flatMap((e) => e.to).sort();
    expect(recipients).toEqual(
      [0, 1, 2, 3, 4].map((i) => `lease-stop${i}@example.test`),
    );
  });

  it("the sender's two calls are the server's only", () => {
    const grants = sql(`
      select string_agg(r || ':' || has_function_privilege(r, f, 'execute'), ' ' order by f, r)
      from unnest(array['anon', 'authenticated', 'service_role']) r,
        unnest(array['platform.claim_outbox_messages(integer, timestamptz, integer, uuid)',
          'platform.finish_outbox_message(bigint, integer, text, timestamptz, text)']) f;`).out;
    expect(grants).toBe(
      "anon:false authenticated:false service_role:true anon:false authenticated:false service_role:true",
    );
  });
});
