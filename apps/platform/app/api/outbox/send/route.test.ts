/**
 * /api/outbox/send (Phase 3 stage 8; review of PR 105). Called in-process
 * with fake values only; the sender is replaced by a mock, so nothing is
 * read or sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/outbox/sender", () => ({
  sendDueMessages: vi.fn(async () => ({ enabled: true, sent: 0 })),
}));
vi.mock("@/lib/outbox/store", () => ({ databaseOutboxStore: () => ({}) }));

import { POST } from "./route";
import { sendDueMessages } from "@/lib/outbox/sender";

const call = (authorization?: string) =>
  POST(
    new Request("http://localhost/api/outbox/send", {
      method: "POST",
      headers: authorization ? { authorization } : {},
    }),
  );

describe("/api/outbox/send", () => {
  beforeEach(() => {
    vi.stubEnv("EMAIL_SENDING", "on");
    vi.stubEnv("EMAIL_FROM", "sender@example.test");
    vi.stubEnv("RESEND_API_KEY", "not-a-real-key");
    vi.stubEnv("OUTBOX_SEND_SECRET", "test-secret");
    vi.mocked(sendDueMessages).mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("sending off: answers at once, whoever calls, and runs nothing", async () => {
    vi.stubEnv("EMAIL_SENDING", "");
    const answered = await call();
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual({ enabled: false });
    expect(sendDueMessages).not.toHaveBeenCalled();
  });

  it("no header, a wrong secret, one of the same length, the secret without Bearer: 401, nothing run", async () => {
    for (const header of [
      undefined,
      "Bearer nope",
      "Bearer test-secreX",
      "test-secret",
    ]) {
      const answered = await call(header);
      expect(answered.status, String(header)).toBe(401);
    }
    expect(sendDueMessages).not.toHaveBeenCalled();
  });

  it("a header as long as the right one but with a non-ASCII letter (more bytes than characters): 401, not an error", async () => {
    // 18 characters, as "Bearer test-secret", but 19 bytes in UTF-8.
    const header = "Bearer test-secreé";
    expect(header.length).toBe("Bearer test-secret".length);
    const answered = await call(header);
    expect(answered.status).toBe(401);
    expect(sendDueMessages).not.toHaveBeenCalled();
  });

  it("no secret set: nothing matches, not even 'Bearer '", async () => {
    vi.stubEnv("OUTBOX_SEND_SECRET", "");
    expect((await call("Bearer ")).status).toBe(401);
    expect((await call("Bearer")).status).toBe(401);
    expect(sendDueMessages).not.toHaveBeenCalled();
  });

  it("sending on, the right secret: the sender runs once", async () => {
    const answered = await call("Bearer test-secret");
    expect(answered.status).toBe(200);
    expect(sendDueMessages).toHaveBeenCalledTimes(1);
  });
});
