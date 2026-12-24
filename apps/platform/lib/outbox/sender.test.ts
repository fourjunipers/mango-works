import { describe, expect, it, vi } from "vitest";
import { MAX_ATTEMPTS, retryAt } from "./backoff";
import { outboxKey, senderConfig } from "./config";
import {
  LEASE_SECONDS,
  MAX_MESSAGES,
  NEW_SENDS_FOR_MS,
  RUN_ENDS_WITHIN_MS,
  SEND_TIMEOUT_MS,
  sendDueMessages,
} from "./sender";
import { FakeClock, FakeTransport } from "./transport";
import type {
  Outcome,
  OutboxStore,
  SentWords,
  StartAnswer,
  StartedMessage,
} from "./types";
import { emailLanguage, wordMessage } from "./wording";

const NOW = new Date("2035-03-25T10:00:00Z");

function message(over: Partial<StartedMessage> = {}): StartedMessage {
  return {
    id: 1,
    tenant_id: "t",
    kind: "end_of_rental",
    channel: "email",
    recipient: "customer",
    attempt: 1,
    try: 1,
    due_at: "2035-03-24T10:00:00Z",
    payload: {
      order_number: 1042,
      rentals: [
        {
          rental_id: "r1",
          product_name: "Honda Click 125",
          plate: "1กข 234",
          ends_at: "2035-03-24T10:00:00.000000Z",
        },
      ],
      ends_at: "2035-03-24T10:00:00.000000Z",
      overdue_at: "2035-03-24T11:00:00.000000Z",
      timezone: "Europe/London",
      days_overdue: 3,
    },
    shop_name: "Riverside Rentals",
    language: "en",
    to: ["renter@example.test"],
    reply_to: "shop@example.test",
    words: null,
    ...over,
  };
}

/**
 * An in-memory store: hands out `messages` once, answers each start with
 * the message (or `answers[id]`), and records words and outcomes.
 */
function memoryStore(
  messages: StartedMessage[],
  answers: Record<number, StartAnswer> = {},
) {
  const finished: { id: number; attempt: number; outcome: Outcome }[] = [];
  const kept: { id: number; attempt: number; words: SentWords }[] = [];
  const started: number[] = [];
  const limits: number[] = [];
  let claims = 0;
  const store: OutboxStore = {
    async claim({ limit }) {
      claims++;
      limits.push(limit);
      return {
        expired: 2,
        cancelled: 0,
        failed: 0,
        messages: claims === 1 ? messages : [],
      };
    },
    async start(id) {
      started.push(id);
      return (
        answers[id] ?? {
          ok: true,
          message: messages.find((m) => m.id === id)!,
        }
      );
    },
    async keep(id, attempt, words) {
      kept.push({ id, attempt, words });
      return true;
    },
    async finish(id, attempt, outcome) {
      finished.push({ id, attempt, outcome });
      return true;
    },
  };
  return { store, finished, kept, started, limits, claims: () => claims };
}

const ON = {
  enabled: true,
  from: "Mango Works <sender@example.test>",
  environment: "test",
};

describe("the switch (decision 28)", () => {
  it("is on only for EMAIL_SENDING=on", () => {
    expect(senderConfig({}).enabled).toBe(false);
    expect(senderConfig({ EMAIL_SENDING: "true" }).enabled).toBe(false);
    expect(senderConfig({ EMAIL_SENDING: "ON" }).enabled).toBe(false);
    expect(senderConfig({ EMAIL_SENDING: "on" }).enabled).toBe(true);
    expect(senderConfig({ EMAIL_FROM: "  " }).from).toBeNull();
  });

  it("off: the store is not read and nothing reaches the transport", async () => {
    const memory = memoryStore([message()]);
    const fake = new FakeTransport();
    const report = await sendDueMessages({
      config: { enabled: false, from: null, environment: null },
      store: memory.store,
      transport: fake,
    });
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
    expect(memory.claims()).toBe(0);
    expect(fake.attempts).toBe(0);
  });

  it("on without a sender address: refuses to start", async () => {
    await expect(
      sendDueMessages({
        config: { enabled: true, from: null, environment: "test" },
        store: memoryStore([]).store,
        transport: new FakeTransport(),
      }),
    ).rejects.toThrow(/EMAIL_FROM/);
  });
});

describe("sending", () => {
  it("sends each claimed message once, from the neutral sender, replying to the shop, and records it", async () => {
    const memory = memoryStore([message(), message({ id: 2, reply_to: null })]);
    const fake = new FakeTransport();
    const report = await sendDueMessages({
      config: ON,
      store: memory.store,
      transport: fake,
      now: () => NOW,
    });
    expect(report).toEqual({
      enabled: true,
      expired: 2,
      canceled: 0,
      sent: 2,
      retried: 0,
      failed: 0,
      left: 0,
      unrecorded: 0,
    });
    // Each attempt at a message carries its key, the same every time.
    expect(fake.sent.map((e) => e.idempotencyKey)).toEqual([
      "outbox-test-1",
      "outbox-test-2",
    ]);
    expect(fake.sent[0]).toMatchObject({
      from: ON.from,
      to: ["renter@example.test"],
      replyTo: "shop@example.test",
    });
    expect(fake.sent[1]!.replyTo).toBeUndefined();
    expect(memory.finished.map((f) => f.outcome.outcome)).toEqual([
      "sent",
      "sent",
    ]);
  });

  it("a failure is retried with backoff, then failed at the last attempt", async () => {
    const memory = memoryStore([
      message({ id: 1, attempt: 7, try: 1 }),
      message({ id: 2, attempt: 9, try: MAX_ATTEMPTS }),
    ]);
    const fake = new FakeTransport();
    fake.failures = 2;
    const report = await sendDueMessages({
      config: ON,
      store: memory.store,
      transport: fake,
      now: () => NOW,
    });
    expect(report).toMatchObject({ sent: 0, retried: 1, failed: 1 });
    expect(memory.finished[0]!.outcome).toEqual({
      outcome: "retry",
      retryAt: new Date(NOW.getTime() + 60_000),
      error: "fake transport: provider unavailable",
    });
    expect(memory.finished[1]!.outcome).toEqual({
      outcome: "failed",
      error: "fake transport: provider unavailable",
    });
  });

  it("the provider knows the key with other words: failed at once with its own reason, on the first try too", async () => {
    const memory = memoryStore([message({ id: 1 }), message({ id: 2 })]);
    const fake = new FakeTransport();
    await fake.send(
      {
        from: ON.from,
        to: ["renter@example.test"],
        subject: "other",
        text: "other",
        html: "other",
        idempotencyKey: "outbox-test-1",
      },
      { timeoutMs: 1_000 },
    );
    const report = await sendDueMessages({
      config: ON,
      store: memory.store,
      transport: fake,
      now: () => NOW,
    });
    expect(report).toMatchObject({ sent: 1, failed: 1, retried: 0 });
    expect(memory.finished.map((f) => f.outcome)).toEqual([
      { outcome: "failed", error: "key_used_with_other_words" },
      { outcome: "sent" },
    ]);
  });

  it("a message that can't be worded reached nobody, so no try counts it: its claims do, and it ends", async () => {
    const bad = { try: 1, kind: "unknown" as never };
    const memory = memoryStore([
      message({ id: 1, attempt: 3, ...bad }),
      message({ id: 2, attempt: MAX_ATTEMPTS, ...bad }),
    ]);
    // Not a kind the wording knows.
    const fake = new FakeTransport();
    const report = await sendDueMessages({
      config: ON,
      store: memory.store,
      transport: fake,
      now: () => NOW,
    });
    expect(report).toMatchObject({ sent: 0, retried: 1, failed: 1 });
    expect(memory.finished[0]!.outcome).toMatchObject({
      outcome: "retry",
      retryAt: new Date(NOW.getTime() + 30 * 60_000),
    });
    expect(memory.finished[1]!.outcome).toMatchObject({ outcome: "failed" });
    expect(fake.attempts).toBe(0);
  });

  it("another run took the message over and recorded it: this run doesn't count it too", async () => {
    const memory = memoryStore([message({ id: 1 }), message({ id: 2 })]);
    const finish = memory.store.finish;
    memory.store.finish = async (id, ...rest) =>
      id === 1 ? false : finish(id, ...rest);
    const report = await sendDueMessages({
      config: ON,
      store: memory.store,
      transport: new FakeTransport(),
      now: () => NOW,
    });
    expect(report).toMatchObject({
      sent: 1,
      retried: 0,
      failed: 0,
      left: 0,
      unrecorded: 0,
    });
  });

  it("no address, or a channel not built yet: failed at once, never handed to the transport", async () => {
    const memory = memoryStore([
      message({ id: 1, to: [] }),
      message({ id: 2, channel: "line" }),
    ]);
    const fake = new FakeTransport();
    await sendDueMessages({ config: ON, store: memory.store, transport: fake });
    expect(fake.attempts).toBe(0);
    expect(memory.finished.map((f) => f.outcome)).toEqual([
      { outcome: "failed", error: "no_address" },
      { outcome: "failed", error: "channel_not_built" },
    ]);
  });
});

describe("just before each send, the database is asked", () => {
  const run = (memory: ReturnType<typeof memoryStore>, fake: FakeTransport) =>
    sendDueMessages({
      config: ON,
      store: memory.store,
      transport: fake,
      now: () => NOW,
    });

  it("only a yes sends: what the start ended is counted, what another run holds or a lock keeps is left", async () => {
    const ended = (
      status: "expired" | "cancelled" | "failed",
    ): StartAnswer => ({
      ok: false,
      reason: "ended",
      status,
      why: null,
    });
    const memory = memoryStore(
      [1, 2, 3, 4, 5, 6].map((id) => message({ id })),
      {
        1: { ok: false, reason: "stale_claim" },
        2: { ok: false, reason: "busy" },
        3: ended("expired"),
        4: ended("cancelled"),
        5: ended("failed"),
      },
    );
    const fake = new FakeTransport();
    expect(await run(memory, fake)).toEqual({
      enabled: true,
      expired: 3,
      canceled: 1,
      sent: 1,
      retried: 0,
      failed: 1,
      left: 2,
      unrecorded: 0,
    });
    expect(memory.started).toEqual([1, 2, 3, 4, 5, 6]);
    expect(fake.sent.map((e) => e.idempotencyKey)).toEqual(["outbox-test-6"]);
    // The database wrote down what became of the others.
    expect(memory.finished.map((f) => f.id)).toEqual([6]);
  });

  it("the first try's words are kept before the provider gets them; if they can't be, nothing is sent", async () => {
    const memory = memoryStore([
      message({ id: 1 }),
      message({ id: 2 }),
      message({ id: 3 }),
    ]);
    const fake = new FakeTransport();
    const keep = memory.store.keep;
    memory.store.keep = async (id, ...rest) => {
      expect(fake.sent.map((e) => e.idempotencyKey)).not.toContain(
        `outbox-test-${id}`,
      );
      if (id === 2) return false;
      if (id === 3) throw new Error("connection reset");
      return keep(id, ...rest);
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await run(memory, fake)).toMatchObject({
        sent: 1,
        left: 2,
        failed: 0,
      });
      expect(logged.mock.calls.map((c) => String(c[0]))).toEqual([
        "outbox: could not start message 3 (attempt 1): connection reset",
      ]);
    } finally {
      logged.mockRestore();
    }
    expect(fake.sent).toHaveLength(1);
    const { subject, text, html, from, replyTo } = fake.sent[0]!;
    expect(memory.kept).toEqual([
      {
        id: 1,
        attempt: 1,
        words: { from, reply_to: replyTo, subject, text, html },
      },
    ]);
  });

  it("a retry sends the kept words, not new ones", async () => {
    const words = {
      from: "Mango Works <old@example.test>",
      reply_to: "then@example.test",
      subject: "As it was",
      text: "As it was sent",
      html: "<p>As it was sent</p>",
    };
    const memory = memoryStore([message({ attempt: 2, try: 2, words })]);
    const fake = new FakeTransport();
    expect(await run(memory, fake)).toMatchObject({ sent: 1 });
    expect(memory.kept).toEqual([]);
    expect(fake.sent[0]).toEqual({
      from: words.from,
      replyTo: words.reply_to,
      subject: words.subject,
      text: words.text,
      html: words.html,
      to: ["renter@example.test"],
      idempotencyKey: "outbox-test-1",
    });
  });

  it("the start could not be asked: nothing is sent, the message is left, the log names its id only", async () => {
    const memory = memoryStore([message({ id: 7 })]);
    memory.store.start = async () => {
      throw new Error("connection reset");
    };
    const fake = new FakeTransport();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await run(memory, fake)).toMatchObject({
        sent: 0,
        left: 1,
        unrecorded: 0,
      });
      expect(logged.mock.calls).toEqual([
        ["outbox: could not start message 7 (attempt 1): connection reset"],
      ]);
    } finally {
      logged.mockRestore();
    }
    expect(fake.attempts).toBe(0);
  });
});

describe("the limits on time (Netlify's timer has 30 seconds)", () => {
  it("20 messages a run, 8 seconds a send, no new send after 15 seconds, the end within 25", () => {
    expect([
      MAX_MESSAGES,
      SEND_TIMEOUT_MS,
      NEW_SENDS_FOR_MS,
      RUN_ENDS_WITHIN_MS,
    ]).toEqual([20, 8_000, 15_000, 25_000]);
    // A run that is over never holds a lease the next one waits for.
    expect(LEASE_SECONDS * 1000).toBeGreaterThan(2 * RUN_ENDS_WITHIN_MS);
    expect(LEASE_SECONDS).toBeLessThan(5 * 60);
  });

  /** Every call takes its whole time limit, or `ms` if that is less. */
  function slow(ms: { claim: number; call: number; send: number }) {
    const clock = new FakeClock();
    const memory = memoryStore(
      Array.from({ length: 20 }, (_, i) => message({ id: i + 1 })),
    );
    const fake = new FakeTransport(clock);
    fake.latencyMs = ms.send;
    const { claim, start, keep, finish } = memory.store;
    const sendsAt: number[] = [];
    fake.beforeSend = async () => {
      sendsAt.push(clock.ms);
    };
    const take = (want: number, timeoutMs: number) => {
      clock.advance(Math.min(want, timeoutMs));
      if (want > timeoutMs) throw new Error("timed out");
    };
    memory.store.claim = async (o) => {
      take(ms.claim, o.timeoutMs);
      return claim(o);
    };
    memory.store.start = async (id, attempt, o) => {
      take(ms.call, o.timeoutMs);
      return start(id, attempt, o);
    };
    memory.store.keep = async (id, attempt, words, o) => {
      take(ms.call, o.timeoutMs);
      return keep(id, attempt, words, o);
    };
    memory.store.finish = async (id, attempt, outcome, o) => {
      take(ms.call, o.timeoutMs);
      return finish(id, attempt, outcome, o);
    };
    return { clock, memory, fake, sendsAt };
  }

  it.each([
    ["everything quick", { claim: 100, call: 20, send: 200 }],
    ["the provider slow", { claim: 500, call: 50, send: 7_900 }],
    ["the provider never answers", { claim: 500, call: 50, send: 60_000 }],
    ["the database slow", { claim: 4_000, call: 1_900, send: 1_000 }],
    ["both as slow as can be", { claim: 60_000, call: 60_000, send: 60_000 }],
    [
      "a send that starts at the last moment, then a dead database",
      { claim: 6_990, call: 4_000, send: 60_000 },
    ],
  ])(
    "%s: no send starts after 15 seconds and the run is over within 25",
    async (_, ms) => {
      const { clock, memory, fake, sendsAt } = slow(ms);
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await sendDueMessages({
          config: ON,
          store: memory.store,
          transport: fake,
          now: () => NOW,
          clock: clock.now,
        }).catch((cause: Error) => expect(cause.message).toBe("timed out"));
      } finally {
        quiet.mockRestore();
      }
      for (const at of sendsAt) expect(at).toBeLessThan(15_000);
      for (const t of fake.timeouts) expect(t).toBe(8_000);
      expect(clock.ms).toBeLessThanOrEqual(25_000);
    },
  );

  it("quick: all 20 go in one run, and it asked for no more than 20", async () => {
    const { memory, fake, clock } = slow({ claim: 100, call: 20, send: 200 });
    const report = await sendDueMessages({
      config: ON,
      store: memory.store,
      transport: fake,
      now: () => NOW,
      clock: clock.now,
    });
    expect(report).toMatchObject({ sent: 20, left: 0 });
    expect(memory.limits).toEqual([20]);
  });

  it("slow: what is not reached is left, not tried and not failed", async () => {
    const { memory, fake, clock } = slow({ claim: 500, call: 50, send: 7_000 });
    const report = await sendDueMessages({
      config: ON,
      store: memory.store,
      transport: fake,
      now: () => NOW,
      clock: clock.now,
    });
    expect(report).toMatchObject({ sent: 3, left: 17, failed: 0, retried: 0 });
    expect(memory.started).toEqual([1, 2, 3]);
  });
});

describe("the re-check of PR 105", () => {
  it("the key names the environment: OUTBOX_ENVIRONMENT from server config, letters, digits and dashes", () => {
    expect(senderConfig({ OUTBOX_ENVIRONMENT: "staging" }).environment).toBe(
      "staging",
    );
    expect(senderConfig({ OUTBOX_ENVIRONMENT: " live " }).environment).toBe(
      "live",
    );
    expect(senderConfig({}).environment).toBeNull();
    expect(senderConfig({ OUTBOX_ENVIRONMENT: "a b" }).environment).toBeNull();
    expect(senderConfig({ OUTBOX_ENVIRONMENT: "x:1" }).environment).toBeNull();
    expect(outboxKey("live", 42)).toBe("outbox-live-42");
  });

  it("sending on with no environment set: refuses to start, nothing claimed", async () => {
    const memory = memoryStore([message()]);
    await expect(
      sendDueMessages({
        config: { ...ON, environment: null },
        store: memory.store,
        transport: new FakeTransport(),
      }),
    ).rejects.toThrow(/OUTBOX_ENVIRONMENT/);
    expect(memory.claims()).toBe(0);
  });

  it("a finish that fails is counted unrecorded and logged with the message's id, never its address or words", async () => {
    const memory = memoryStore([message({ id: 7 })]);
    memory.store.finish = async () => {
      throw new Error("connection reset");
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const report = await sendDueMessages({
        config: ON,
        store: memory.store,
        transport: new FakeTransport(),
        now: () => NOW,
      });
      expect(report).toMatchObject({ sent: 0, unrecorded: 1 });
      expect(logged).toHaveBeenCalledTimes(1);
      const line = String(logged.mock.calls[0]![0]);
      expect(line).toBe(
        "outbox: could not record message 7 (attempt 1, sent): connection reset",
      );
      expect(line).not.toContain("example.test");
      expect(line).not.toContain("Honda");
    } finally {
      logged.mockRestore();
    }
  });

  it("several rentals: bring them back, in English and Thai", () => {
    const rentals = [
      { rental_id: "a", product_name: "Click", plate: "AB-1" },
      { rental_id: "b", product_name: "PCX", plate: "AB-2" },
    ];
    const payload = { ...message().payload, rentals };
    expect(wordMessage(message()).text).toContain("Please bring it back");
    expect(wordMessage(message({ payload })).text).toContain(
      "Please bring them back to Riverside Rentals. To keep them longer,",
    );
    expect(
      wordMessage(message({ kind: "overdue_customer", payload })).text,
    ).toContain("Please bring them back to Riverside Rentals as soon");
    expect(wordMessage(message({ payload, language: "th" })).text).toContain(
      "กรุณานำทั้ง 2 รายการมาคืนที่ Riverside Rentals",
    );
    expect(wordMessage(message({ language: "th" })).text).toContain(
      "กรุณานำมาคืนที่ Riverside Rentals",
    );
  });
});

describe("backoff", () => {
  it("1, 5, 30 and 120 minutes, then give up at the fifth failure", () => {
    const after = (n: number) =>
      (retryAt(n, NOW)!.getTime() - NOW.getTime()) / 60_000;
    expect([1, 2, 3, 4].map(after)).toEqual([1, 5, 30, 120]);
    expect(retryAt(5, NOW)).toBeNull();
    expect(retryAt(0, NOW)).toBeNull();
    expect(retryAt(1.5, NOW)).toBeNull();
  });
});

describe("wording, in the reader's language", () => {
  it("English or Thai by the language tag", () => {
    expect(emailLanguage("th")).toBe("th");
    expect(emailLanguage("th-TH")).toBe("th");
    expect(emailLanguage("TH")).toBe("th");
    expect(emailLanguage("en-GB")).toBe("en");
    expect(emailLanguage("thx")).toBe("en");
    expect(emailLanguage(null)).toBe("en");
  });

  it("end of rental: English, with the end in the place's own time (10:00 GMT)", () => {
    const words = wordMessage(message());
    expect(words.subject).toBe("Your rental from Riverside Rentals has ended");
    expect(words.text).toContain("Honda Click 125 (1กข 234)");
    expect(words.text).toContain("24 Mar 2035, 10:00");
    expect(words.text).toContain("Order #1042");
    expect(words.html.startsWith("<p>")).toBe(true);
  });

  it("one message per order lists its rentals, joined in the reader's language", () => {
    const rentals = [
      { rental_id: "a", product_name: "Click", plate: "AB-1" },
      { rental_id: "b", product_name: "PCX", plate: "AB-2" },
      { rental_id: "c", product_name: "Helmetless gear" },
    ];
    const payload = { ...message().payload, rentals };
    expect(wordMessage(message({ payload })).text).toContain(
      "Your rental of Click (AB-1), PCX (AB-2) and Helmetless gear ended",
    );
    // Thai joins with และ before the last (spacing is ICU's).
    const thai = wordMessage(message({ payload, language: "th" })).text;
    expect(thai).toMatch(
      /Click \(AB-1\)\s*,?\s*PCX \(AB-2\)\s*และ\s*Helmetless gear/,
    );
  });

  it("end of rental: Thai", () => {
    const words = wordMessage(message({ language: "th" }));
    expect(words.subject).toBe(
      "การเช่ากับ Riverside Rentals ของคุณสิ้นสุดแล้ว",
    );
    expect(words.text).toContain("ออเดอร์ #1042");
  });

  it("overdue, to the customer and to the shop, with the days", () => {
    expect(wordMessage(message({ kind: "overdue_customer" })).text).toContain(
      "is now 3 days late",
    );
    const staff = wordMessage(
      message({ kind: "overdue_staff", recipient: "shop", language: "en-GB" }),
    );
    expect(staff.subject).toBe("Overdue: order #1042, 3 days late");
    expect(staff.text).toContain(
      "Still out on order #1042, due back at 24 Mar 2035, 10:00: Honda Click 125 (1กข 234).",
    );
    expect(staff.text).toContain("Late since 24 Mar 2035, 11:00");
    expect(
      wordMessage(message({ kind: "overdue_staff", language: "th" })).subject,
    ).toContain("เกินมา 3 วัน");
  });

  it("renewals: reminder, expired and the month's digest", () => {
    const renewal = {
      plate: "AB-1",
      renewal_kind: "road_tax",
      expires_at: "2035-09-20",
      timezone: "Asia/Bangkok",
    };
    expect(
      wordMessage(
        message({
          kind: "renewal_reminder",
          recipient: "shop",
          payload: renewal,
        }),
      ).subject,
    ).toBe("AB-1: Road tax expires on 20 Sept 2035");
    expect(
      wordMessage(
        message({
          kind: "renewal_expired",
          recipient: "shop",
          payload: renewal,
        }),
      ).subject,
    ).toBe("AB-1: Road tax expired on 20 Sept 2035");
    const digest = wordMessage(
      message({
        kind: "renewal_digest",
        recipient: "shop",
        payload: {
          month: "2035-09",
          items: [renewal, { ...renewal, plate: null }],
        },
      }),
    );
    expect(digest.subject).toBe("Tax and insurance due in September 2035");
    expect(digest.text).toContain("AB-1: Road tax, 20 Sept 2035");
    expect(digest.text).toContain("no plate: Road tax");
  });

  it("text is escaped in the HTML", () => {
    const words = wordMessage(message({ shop_name: "<b>A & B</b>" }));
    expect(words.html).toContain("&lt;b&gt;A &amp; B&lt;/b&gt;");
    expect(words.html).not.toContain("<b>");
  });
});
