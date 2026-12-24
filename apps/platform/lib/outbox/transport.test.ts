import { describe, expect, it } from "vitest";
import { FakeClock, FakeTransport, KeyUsedError } from "./transport";
import type { Email } from "./types";

const email = (key: string, to = "a@example.test"): Email => ({
  from: "Mango Works <sender@example.test>",
  to: [to],
  subject: "s",
  text: "t",
  html: "<p>t</p>",
  idempotencyKey: key,
});

describe("the fake provider behaves as Resend does", () => {
  it("a key it has taken before is answered with the first result and sent once", async () => {
    const fake = new FakeTransport();
    const first = await fake.send(email("outbox-1"), { timeoutMs: 30_000 });
    const again = await fake.send(email("outbox-1"), { timeoutMs: 30_000 });
    expect(again).toEqual(first);
    expect(fake.sent).toHaveLength(1);
    expect(fake.repeats).toBe(1);
    await fake.send(email("outbox-2"), { timeoutMs: 30_000 });
    expect(fake.sent).toHaveLength(2);
  });

  it("a send slower than its timeout throws, takes the timeout on the clock, and may still have been taken", async () => {
    const clock = new FakeClock();
    const fake = new FakeTransport(clock);
    fake.latencyMs = 45_000;
    await expect(
      fake.send(email("outbox-3"), { timeoutMs: 30_000 }),
    ).rejects.toThrow(/timed out/);
    expect(clock.now()).toBe(30_000);
    expect(fake.sent).toHaveLength(1);
  });

  it("a provider that is down takes nothing", async () => {
    const fake = new FakeTransport();
    fake.failures = 1;
    await expect(
      fake.send(email("outbox-4"), { timeoutMs: 30_000 }),
    ).rejects.toThrow(/unavailable/);
    expect(fake.sent).toHaveLength(0);
  });
});

describe("the Resend transport", () => {
  it("sends the message's idempotency key and gives up after the timeout (fetch mocked: nothing leaves this machine)", async () => {
    const { resendTransport } = await import("./transport");
    const { vi } = await import("vitest");
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ id: "re_1" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const sent = await resendTransport("not-a-real-key").send(
        email("outbox-9"),
        { timeoutMs: 12_000 },
      );
      expect(sent).toEqual({ id: "re_1" });
      const [, init] = fetchMock.mock.calls[0] as unknown as [
        string,
        RequestInit,
      ];
      expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
        "outbox-9",
      );
      expect(init.signal).toBeInstanceOf(AbortSignal);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the same key with other words (Resend's 409)", () => {
  it("the fake refuses it as Resend does: an error of its own, never a repeat; nothing sent again", async () => {
    const fake = new FakeTransport();
    await fake.send(email("outbox-t-5"), { timeoutMs: 30_000 });
    const other = { ...email("outbox-t-5"), subject: "another language" };
    await expect(
      fake.send(other, { timeoutMs: 30_000 }),
    ).rejects.toBeInstanceOf(KeyUsedError);
    expect(fake.sent).toHaveLength(1);
    expect(fake.conflicts).toBe(1);
  });

  it("the Resend transport throws the same for 409 invalid_idempotent_request; any other 409 is an ordinary error (tried again later)", async () => {
    const { resendTransport } = await import("./transport");
    const { vi } = await import("vitest");
    const answers = [
      { name: "invalid_idempotent_request", message: "different payload" },
      { name: "concurrent_idempotent_requests", message: "in flight" },
    ];
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(answers.shift()), { status: 409 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const transport = resendTransport("not-a-real-key");
      const failed = () =>
        transport
          .send(email("outbox-t-6"), { timeoutMs: 1_000 })
          .catch((cause: unknown) => cause);
      expect(await failed()).toBeInstanceOf(KeyUsedError);
      const other = await failed();
      expect(other).not.toBeInstanceOf(KeyUsedError);
      expect(String(other)).toMatch(/409/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
