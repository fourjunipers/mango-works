/** The staff's four presses: who may, what is asked of the database, and what is never answered. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  role: "staff", engine: { config: { siteUrl: "https://site.test" } } as object | null,
  rpc: vi.fn(), stale: vi.fn(), back: vi.fn(), close: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireMembership: async () => ({ membership: { role: s.role, tenant: { id: "t1" } } }) }));
vi.mock("@/lib/payments/engine", () => ({ paymentEngine: () => s.engine }));
vi.mock("@/lib/payments/stale-soon", () => ({ closeStaleSoon: s.stale }));
vi.mock("@/lib/payments/link", () => ({ backFromLink: s.back, closeStalePages: s.close, linkAddress: (site: string, secret: string) => `${site}/pay/link/${secret}` }));
vi.mock("@/lib/qr", () => ({ qrSvg: async (text: string) => `<svg>${text}</svg>` }));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({ rpc: s.rpc }) }));
const a = await import("../app/[tenant]/payments/link-actions");

const ORDER = "1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9";
const LINK = "8f0e5b8c-2f6a-4d0b-8b8e-6a3e1c9d7f20";
const row = (more: object = {}) => ({ id: LINK, secret: "abc", part: "open", state: "pay", amount: 5, ends_at: "2027-01-01T00:00:00Z", ...more });
const answers = (...list: object[]) => list.forEach((data) => s.rpc.mockResolvedValueOnce({ data, error: null }));
const every = () => [
  a.openPaymentLinkAction("shop", ORDER), a.makePaymentLinkAction("shop", ORDER, { part: "open" }),
  a.readPaymentLinkAction("shop", ORDER, LINK, true), a.withdrawPaymentLinkAction("shop", LINK),
];

beforeEach(() => {
  Object.assign(s, { role: "staff", engine: { config: { siteUrl: "https://site.test" } } });
  for (const f of [s.rpc, s.stale, s.back, s.close]) f.mockReset();
});

describe("who may", () => {
  it.each(["mechanic", "driver"])("a %s: no, and nothing is asked", async (role) => {
    s.role = role;
    for (const answer of await Promise.all(every())) expect(answer).toEqual({ ok: false, reason: "not_allowed" });
    expect(s.rpc).not.toHaveBeenCalled();
  });
  it("payments off, or something that is no id: no", async () => {
    expect(await a.openPaymentLinkAction("shop", "x")).toEqual({ ok: false, reason: "not_allowed" });
    s.engine = null;
    for (const answer of await Promise.all(every())) expect(answer).toEqual({ ok: false, reason: "not_allowed" });
    expect(s.rpc).not.toHaveBeenCalled();
  });
});

describe("what is asked and answered", () => {
  it("made: the amount goes to the database, and the page of the link before it is closed", async () => {
    answers({ ok: true, link: row({ part: "amount" }) });
    const made = await a.makePaymentLinkAction("shop", ORDER, { part: "amount", amount: 5 });
    expect(s.rpc).toHaveBeenCalledWith("make_payment_link", { p_tenant_id: "t1", p_request: { part: "amount", amount: 5, order_id: ORDER } });
    expect(made).toMatchObject({ ok: true, link: { address: "https://site.test/pay/link/abc", amount: 5 } });
    expect(s.stale.mock.calls).toEqual([["t1", ORDER]]);
  });
  it("read: the provider only when it is time, and only while something can happen", async () => {
    answers({ ok: true, link: row() });
    await a.readPaymentLinkAction("shop", ORDER, LINK, false);
    expect(s.back).not.toHaveBeenCalled();
    answers({ ok: true, link: row() }, { ok: true, link: row({ state: "paid" }) });
    expect(await a.readPaymentLinkAction("shop", ORDER, LINK, true)).toEqual({ ok: true, state: "paid", amount: 5, endsAt: "2027-01-01T00:00:00Z" });
    expect(s.back.mock.calls).toEqual([[s.engine, "abc", null]]);
    answers({ ok: true, link: row({ state: "over" }) });
    await a.readPaymentLinkAction("shop", ORDER, LINK, true);
    expect(s.back).toHaveBeenCalledTimes(1);
  });
  it("withdrawn: its page is closed", async () => {
    answers({ ok: true, order_id: ORDER, link: row({ state: "over" }) });
    expect(await a.withdrawPaymentLinkAction("shop", LINK)).toMatchObject({ ok: true, state: "over" });
    expect(s.stale.mock.calls).toEqual([["t1", ORDER]]);
  });
  it("withdrawn for a Keep: its page is closed before the answer; if that fails, soon after", async () => {
    const withdraw = () => {
      answers({ ok: true, order_id: ORDER, link: row({ state: "over" }) });
      return a.withdrawPaymentLinkAction("shop", LINK, true);
    };
    s.close.mockResolvedValueOnce(1);
    expect(await withdraw()).toMatchObject({ ok: true });
    expect(s.close).toHaveBeenCalledWith(s.engine, { tenantId: "t1", orderId: ORDER });
    expect(s.stale).not.toHaveBeenCalled();
    s.close.mockRejectedValueOnce(new Error("no answer"));
    expect(await withdraw()).toMatchObject({ ok: true });
    expect(s.stale.mock.calls).toEqual([["t1", ORDER]]);
  });
  it("a busy lock, a lost answer, an unknown refusal", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [error, reason] of [[{ code: "55P03" }, "try_again"], [{ code: "" }, "no_answer"], [{ code: "XX000", message: "abc" }, "failed"]] as const) {
      s.rpc.mockResolvedValueOnce({ data: null, error });
      expect(await a.makePaymentLinkAction("shop", ORDER, { part: "open" })).toEqual({ ok: false, reason });
    }
    answers({ ok: false, reason: "bad_input" });
    expect(await a.makePaymentLinkAction("shop", ORDER, { part: "open" })).toEqual({ ok: false, reason: "failed" });
    expect(s.stale).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
