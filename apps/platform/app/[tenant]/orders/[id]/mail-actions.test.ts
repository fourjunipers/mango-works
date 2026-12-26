import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), soon: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => "db" }));
vi.mock("@/lib/session", () => ({ requireMembership: async () => ({ membership: { tenant: { id: "t" } } }) }));
vi.mock("@/lib/order-calls", () => ({ orderCall: mocks.call }));
vi.mock("@/lib/outbox/soon", () => ({ sendSoon: mocks.soon }));
import { sendOrderMail } from "./mail-actions";

const base = { slug: "s", orderId: "0b7c1d8e-0000-4000-8000-000000000001" };
const press = { key: "paper:1", email: "renter@example.test", last: null, again: false };
beforeEach(() => {
  vi.stubEnv("EMAIL_SENDING", "on");
  mocks.soon.mockReset();
  mocks.call.mockReset().mockResolvedValue({ ok: true, state: "waiting" });
});
afterEach(() => vi.unstubAllEnvs());

it("sends exactly what the screen showed, then starts one run", async () => {
  expect(await sendOrderMail(base, press)).toEqual({ ok: true });
  expect(mocks.call).toHaveBeenCalledWith("db", "send_order_mail", {
    p_tenant_id: "t",
    p_order_id: base.orderId,
    p_request: press,
  });
  expect(mocks.soon).toHaveBeenCalledTimes(1);
});
it("refused: the reason, and no run", async () => {
  mocks.call.mockResolvedValue({ ok: false, reason: "email_changed" });
  expect(await sendOrderMail(base, press)).toEqual({ ok: false, reason: "email_changed" });
  expect(mocks.soon).not.toHaveBeenCalled();
});
it("sending off: nothing is asked for", async () => {
  vi.stubEnv("EMAIL_SENDING", "");
  expect(await sendOrderMail(base, press)).toEqual({ ok: false, reason: "sending_off" });
  expect(mocks.call).not.toHaveBeenCalled();
});
