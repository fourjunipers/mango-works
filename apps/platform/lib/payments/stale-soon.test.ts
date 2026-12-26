/** What happens to a link's page after a press of the staff: later, and never in the press's way. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ config: {} as object | null, later: [] as (() => Promise<void>)[], close: vi.fn(), outside: false }));
vi.mock("next/server", () => ({
  after: (run: () => Promise<void>) => {
    if (s.outside) throw new Error("no request");
    s.later.push(run);
  },
}));
vi.mock("./config", () => ({ paymentsConfig: () => s.config }));
vi.mock("./engine", () => ({ paymentEngine: () => ({ name: "engine" }) }));
vi.mock("./link", () => ({ closeStalePages: s.close }));
const { closeStaleSoon } = await import("./stale-soon");

beforeEach(() => {
  Object.assign(s, { config: {}, later: [], outside: false });
  s.close.mockReset();
});

describe("closeStaleSoon()", () => {
  it("only once the answer has gone, for that one order", async () => {
    closeStaleSoon("t", "o");
    expect(s.close).not.toHaveBeenCalled();
    await s.later[0]();
    expect(s.close.mock.calls).toEqual([[{ name: "engine" }, { tenantId: "t", orderId: "o" }]]);
  });
  it("payments off: nothing", () => {
    s.config = null;
    closeStaleSoon("t", "o");
    expect(s.later).toEqual([]);
  });
  it("what goes wrong is logged and never thrown", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    s.close.mockRejectedValue(new Error("gone"));
    closeStaleSoon("t", "o");
    await s.later[0]();
    s.outside = true;
    closeStaleSoon("t", "o");
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });
});
