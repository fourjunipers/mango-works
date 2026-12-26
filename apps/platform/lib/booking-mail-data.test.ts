import { afterEach, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({ rpc }) }));
import { readBookedMailFailed, readCanceledMail } from "./booking-mail-data";

afterEach(() => {
  vi.unstubAllEnvs();
  rpc.mockReset();
});

it("'Booked' couldn't be sent: said only while sending is on, and never when it can't be read", async () => {
  rpc.mockResolvedValue({ data: true, error: null });
  vi.stubEnv("EMAIL_SENDING", "");
  expect(await readBookedMailFailed("t", "o")).toBe(false);
  expect(rpc).not.toHaveBeenCalled();
  vi.stubEnv("EMAIL_SENDING", "on");
  expect(await readBookedMailFailed("t", "o")).toBe(true);
  expect(rpc.mock.lastCall).toEqual(["booking_mail_failed", { p_tenant_id: "t", p_order_id: "o" }]);
  vi.stubEnv("EMAIL_SENDING_SINCE", "2027-01-05T09:00:00+07:00");
  await readBookedMailFailed("t", "o");
  expect(rpc.mock.lastCall![1]).toEqual({ p_tenant_id: "t", p_order_id: "o", p_since: "2027-01-05T02:00:00.000Z" });
  vi.stubEnv("EMAIL_SENDING_SINCE", "soon");
  await readBookedMailFailed("t", "o");
  expect(rpc.mock.lastCall![1]).toEqual({ p_tenant_id: "t", p_order_id: "o" });
  vi.spyOn(console, "error").mockImplementation(() => {});
  rpc.mockResolvedValue({ data: null, error: { code: "57014" } });
  expect(await readBookedMailFailed("t", "o")).toBe(false);
});

it("Send on a canceled booking: nothing is asked and nothing shown while sending is off", async () => {
  rpc.mockResolvedValue({ data: { state: "offer" }, error: null });
  vi.stubEnv("EMAIL_SENDING", "");
  expect(await readCanceledMail("t", "o")).toBeNull();
  expect(rpc).not.toHaveBeenCalled();
  vi.stubEnv("EMAIL_SENDING", "on");
  expect(await readCanceledMail("t", "o")).toEqual({ state: "offer" });
});
