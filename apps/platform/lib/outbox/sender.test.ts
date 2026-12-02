import { describe, expect, it } from "vitest";
import { MAX_ATTEMPTS, retryAt } from "./backoff";
import { senderConfig } from "./config";
import { sendDueMessages } from "./sender";
import { FakeTransport } from "./transport";
import type { ClaimedMessage, Outcome, OutboxStore } from "./types";
import { emailLanguage, wordMessage } from "./wording";

const NOW = new Date("2035-03-25T10:00:00Z");

function message(over: Partial<ClaimedMessage> = {}): ClaimedMessage {
  return {
    id: 1,
    tenant_id: "t",
    kind: "end_of_rental",
    channel: "email",
    recipient: "customer",
    attempt: 1,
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
    ...over,
  };
}

/** An in-memory store: hands out `messages` once and records outcomes. */
function memoryStore(messages: ClaimedMessage[]) {
  const finished: { id: number; attempt: number; outcome: Outcome }[] = [];
  let claims = 0;
  const store: OutboxStore = {
    async claim() {
      claims++;
      return { expired: 2, messages: claims === 1 ? messages : [] };
    },
    async finish(id, attempt, outcome) {
      finished.push({ id, attempt, outcome });
    },
  };
  return { store, finished, claims: () => claims };
}

const ON = { enabled: true, from: "Mango Works <sender@example.test>" };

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
      config: { enabled: false, from: null },
      store: memory.store,
      transport: fake,
    });
    expect(report).toEqual({
      enabled: false,
      expired: 0,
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
        config: { enabled: true, from: null },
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
      sent: 2,
      retried: 0,
      failed: 0,
      left: 0,
      unrecorded: 0,
    });
    // Each attempt at a message carries its key, the same every time.
    expect(fake.sent.map((e) => e.idempotencyKey)).toEqual([
      "outbox-1",
      "outbox-2",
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
      message({ id: 1, attempt: 1 }),
      message({ id: 2, attempt: MAX_ATTEMPTS }),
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
