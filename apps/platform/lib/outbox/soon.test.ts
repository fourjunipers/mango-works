import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ after: vi.fn(), send: vi.fn() }));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("./sender", () => ({ sendDueMessages: mocks.send }));
vi.mock("./attachments", () => ({ databaseAttachments: () => "attach" }));
vi.mock("./store", () => ({ databaseOutboxStore: () => "store" }));
vi.mock("./transport", () => ({ resendTransport: (key: string) => `transport ${key}` }));

import { sendSoon } from "./soon";

const later = () => mocks.after.mock.calls[0]![0] as () => Promise<void>;
beforeEach(() => {
  mocks.after.mockReset();
  mocks.send.mockReset().mockResolvedValue({});
  vi.stubEnv("EMAIL_SENDING", "on");
  vi.stubEnv("RESEND_API_KEY", "key");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("one run of the sender right after a booking", () => {
  it("starts only once the answer has gone, and once", async () => {
    sendSoon();
    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.send).not.toHaveBeenCalled();
    await later()();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0]![0]).toMatchObject({ config: { enabled: true }, store: "store", transport: "transport key", attach: "attach" });
  });
  it("sending off, or no key: nothing is started", () => {
    vi.stubEnv("RESEND_API_KEY", "");
    sendSoon();
    vi.stubEnv("RESEND_API_KEY", "key");
    vi.stubEnv("EMAIL_SENDING", "");
    sendSoon();
    expect(mocks.after).not.toHaveBeenCalled();
  });
  it("a run that fails, or can't be started, touches nobody", async () => {
    mocks.send.mockRejectedValue(new Error("down"));
    sendSoon();
    await expect(later()()).resolves.toBeUndefined();
    mocks.after.mockImplementation(() => {
      throw new Error("outside a request");
    });
    expect(() => sendSoon()).not.toThrow();
  });
  it("the timer behind it runs every 5 minutes", () => {
    expect(readFileSync("netlify/functions/send-messages.mts", "utf8")).toContain('schedule: "*/5 * * * *"');
  });
});
