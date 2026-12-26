/** "Payment link" on the order: when it isn't there at all. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const on = vi.hoisted(() => ({ settings: true, read: null as unknown, asked: 0 }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/payments/config", () => ({ paymentsConfig: () => (on.settings ? {} : null) }));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/payments/link-staff", () => ({
  readStaffLink: async () => {
    on.asked += 1;
    return on.read;
  },
}));
vi.mock("./payment-link-window", () => ({ PaymentLinkButton: () => null }));
import { OrderPaymentLink } from "./order-payment-link";

const shown = () => OrderPaymentLink({ slug: "s", tenant: { id: "t", name: "Shop", timezone: "Asia/Bangkok" }, orderId: "o" });
const read = { ok: true, available: true, currency: "THB", open: 100, total: 100, paid: 0, link: null };
beforeEach(() => Object.assign(on, { settings: true, read, asked: 0 }));

describe("the payment link on an order", () => {
  it("is there with the site's settings, the shop's account and something open", async () => {
    expect(await shown()).not.toBeNull();
  });
  it("without the site's payment settings: nothing, and the database isn't asked", async () => {
    on.settings = false;
    expect(await shown()).toBeNull();
    expect(on.asked).toBe(0);
  });
  it.each([
    ["the shop has no payment account", { ...read, available: false }],
    ["nothing is open and no link lives", { ...read, open: 0 }],
    ["who may not see it", { ok: false, reason: "not_allowed" }],
  ])("nothing when %s", async (_why, answer) => {
    on.read = answer;
    expect(await shown()).toBeNull();
  });
});
