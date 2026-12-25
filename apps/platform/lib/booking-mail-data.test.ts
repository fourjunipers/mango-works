import { afterEach, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({ rpc }) }));
import { readBookedMailFailed } from "./booking-mail-data";

afterEach(() => vi.unstubAllEnvs());

it("'Booked' couldn't be sent: said only while sending is on, and never when it can't be read", async () => {
  rpc.mockResolvedValue({ data: true, error: null });
  vi.stubEnv("EMAIL_SENDING", "");
  expect(await readBookedMailFailed("t", "o")).toBe(false);
  expect(rpc).not.toHaveBeenCalled();
  vi.stubEnv("EMAIL_SENDING", "on");
  expect(await readBookedMailFailed("t", "o")).toBe(true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  rpc.mockResolvedValue({ data: null, error: { code: "57014" } });
  expect(await readBookedMailFailed("t", "o")).toBe(false);
});
