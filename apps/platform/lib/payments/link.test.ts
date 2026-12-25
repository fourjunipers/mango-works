/** A press of a link: what each answer of the engine becomes for the customer. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine } from "./engine";

const s = vi.hoisted(() => ({ opened: {} as object, asked: [] as unknown[] }));
vi.mock("./open", () => ({
  openPaymentPage: async (_engine: unknown, ask: unknown) => (s.asked.push(ask), s.opened),
  closeOrderPage: async () => ({ ok: true }),
}));
vi.mock("./look", () => ({ again: (run: () => unknown) => run(), lookAtPage: async () => ({ ok: true }) }));
const { isLinkSecret, linkAddress, pressLink, readLink } = await import("./link");

const SECRET = "0a".repeat(32);
const row = (more: object = {}) => ({
  ok: true, link_id: "l", tenant_id: "t", order_id: "o", state: "pay", shop: "Sea Bikes", amount: 5, currency: "THB", pages: ["p"], ...more,
});
const engineWith = (answer: object) => ({ doors: { link: async () => answer } }) as unknown as Engine;
const press = (answer: object = row()) => pressLink(engineWith(answer), SECRET, "en");
beforeEach(() => Object.assign(s, { opened: {}, asked: [] }));

describe("pressLink()", () => {
  it("asks for the link's page: the shop's name as title, no number of the order, PromptPay only in baht", async () => {
    s.opened = { ok: true, address: "https://provider.test/1" };
    expect(await press()).toEqual({ ok: true, address: "https://provider.test/1" });
    expect(s.asked[0]).toMatchObject({ part: "link", link_id: "l", title: "Sea Bikes", methods: ["promptpay", "card"], returnPath: "/pay/link/back", backPath: "/pay/link/back" });
    expect(JSON.stringify(s.asked)).not.toContain(SECRET);
    await press(row({ currency: "VND" }));
    expect(s.asked[1]).toMatchObject({ methods: ["card"] });
  });
  it.each([
    ["already_paid", "look_again"], ["nothing_to_pay", "look_again"], ["link_over", "look_again"], ["order_closed", "look_again"],
    ["being_paid", "checking"], ["no_answer", "try_again"], ["try_again", "try_again"], ["keep_open", "try_again"], ["failed", "failed"],
  ])("%s: %s", async (reason, says) => {
    s.opened = { ok: false, reason };
    expect(await press()).toEqual({ ok: false, reason: says });
  });
  it.each(["paid", "nothing", "over", "checking"])("a link that is %s opens nothing", async (state) => {
    expect((await press(row({ state }))).ok).toBe(false);
    expect((await press({ ok: false, reason: "not_found" })).ok).toBe(false);
    expect(s.asked).toEqual([]);
  });
});

describe("what a stranger learns", () => {
  it("the state, the shop, the amount and the currency: no id", async () => {
    expect(await readLink(engineWith(row()), SECRET)).toEqual({ state: "pay", shop: "Sea Bikes", amount: 5, currency: "THB" });
  });
  it("only 64 hex characters are a link's secret", () => {
    expect(isLinkSecret(SECRET)).toBe(true);
    for (const no of [SECRET.toUpperCase(), `${SECRET}0`, SECRET.slice(1), "", null, undefined, 5]) expect(isLinkSecret(no)).toBe(false);
    expect(linkAddress("https://site.test", SECRET)).toBe(`https://site.test/pay/link/${SECRET}`);
  });
});
