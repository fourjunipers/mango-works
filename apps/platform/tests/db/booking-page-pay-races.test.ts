/**
 * Paying when booking, at the same moment (migration 20270101003970): money
 * and "Back", two presses, two phones. Whatever comes first, never money
 * without a booking or a red line, and never two held bikes for one.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newPhone, onlineBike, pageOn, THAI, withBookingSecret } from "./booking-page";
import { afresh, payBook, stands, stop, takesShare } from "./booking-page-pay";
import { sha256 } from "./files";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { brokenInvariants } from "./ledger";
import { level, paid, redLines, standing, startPage, statusOf, sumsOf, withPaymentsSecret } from "./payment-books";

vi.setConfig({ testTimeout: 90_000 });
withBookingSecret();
withPaymentsSecret();

let shop: TestTenant;
let bike: string;
beforeAll(async () => {
  shop = await createTenant("page-pay-race", THAI);
  pageOn(shop);
  takesShare(shop);
  bike = (await onlineBike(shop, 12)).id;
}, 120_000);
beforeEach(() => afresh(shop));
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

describe("at the same moment", () => {
  it("money that comes after the page closed, and Back: booked and kept, or canceled with a red line", async () => {
    const ends: string[] = [];
    for (let round = 0; round < 8; round++) {
      const made = await payBook(shop, bike);
      const page = await startPage(shop, made.orderId, { amount: 16_000 });
      await level(page, standing(page, { state: "expired" }));
      const money = () => level(page, standing(page, { payments: [paid(16_000)] }));
      const back = () => stop(shop, made.key);
      const [first, second] = await Promise.all(round % 2 ? [money(), back()] : [back(), money()]);
      const [heard, stopped] = round % 2 ? [first, second] : [second, first];
      if (!heard.ok) await money();
      const status = statusOf(made.orderId);
      ends.push(status);
      expect(sumsOf(made.orderId)).toEqual([["payment", 16_000]]);
      if (status === "booked") {
        expect(stopped).toEqual({ ok: false, reason: expect.stringMatching(/^(paid|try_again)$/) });
        expect(redLines(made.orderId)).toEqual([]);
      } else {
        expect(status).toBe("canceled");
        expect(stopped).toEqual({ ok: true });
        expect(redLines(made.orderId)).toEqual(["order_canceled"]);
        expect(await stands(shop, made.key)).toMatchObject({ state: "too_late", paid: "16000" });
      }
    }
    expect(ends).toHaveLength(8);
  });

  it("the button pressed four times: one order, one hold, one answer", async () => {
    const [key, fingerprint, phone] = [randomUUID(), sha256("same"), newPhone()];
    const all = await Promise.all(
      Array.from({ length: 4 }, () => payBook(shop, bike, { key, fingerprint, customer: { phone } })),
    );
    expect(new Set(all.map((m) => JSON.stringify([m.ok, m.code, m.pay]))).size).toBe(1);
    expect(sqlValue(`select count(*) from platform.orders where tenant_id = '${shop.id}' and idempotency_key = '${key}';`)).toBe("1");
  });

  it("two keys of one phone number: one bike is held", async () => {
    const customer = { phone: newPhone() };
    const both = await Promise.all([payBook(shop, bike, { customer }), payBook(shop, bike, { customer })]);
    expect(both.map((m) => m.reason ?? "held").sort()).toEqual(["held", "limit"]);
  });

  it("Back twice at once: let go once, and both are told so", async () => {
    const made = await payBook(shop, bike);
    expect(await Promise.all([stop(shop, made.key), stop(shop, made.key)])).toEqual([{ ok: true }, { ok: true }]);
    expect(
      sqlValue(`select count(*) from platform.audit_events where tenant_id = '${shop.id}' and entity_id = '${made.orderId}' and action = 'cancel';`),
    ).toBe("1");
  });
});
