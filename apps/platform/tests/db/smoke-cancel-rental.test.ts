/**
 * Fable's F3 for the smoke checks (neon-move-plan.md, stage 5 build
 * outline, row 5.6). The live-safe check (d) calls platform.cancel_rental
 * with the nil uuid for every id and passes only on 42501. If the refusal
 * ever failed, the call must still write nothing: so here the same call is
 * made by a role that IS granted it, an owner's call through
 * `platform_server` on the new stack (priceWriterFetch()) and through the
 * owner's own token on Supabase, where `authenticated` keeps the 14. It
 * answers ok: false, not_allowed (the nil tenant is no shop of theirs), and
 * every table an order function writes has the same rows before and after.
 * Runs on both stacks.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  NEW_STACK,
  sqlValue,
  type TestTenant,
} from "./helpers";

const NIL = "00000000-0000-0000-0000-000000000000";

/** Every table an order function, the ledger or the audit writes. */
const TABLES = [
  "orders",
  "order_counters",
  "rentals",
  "reservations",
  "unit_blocks",
  "order_charges",
  "order_lines",
  "coupon_redemptions",
  "payments",
  "payment_allocations",
  "stock_movements",
  "notification_outbox",
  "audit_events",
];

const counts = () =>
  sqlValue(
    `select ${TABLES.map(
      (t) => `(select count(*) from platform.${t})`,
    ).join(" || '/' || ")};`,
  );

let shop: TestTenant;

beforeAll(async () => {
  shop = await createTenant("smoke-f3");
});

afterAll(async () => {
  await deleteTenant(shop);
});

describe("cancel_rental with the nil uuid, by a role granted it (F3)", () => {
  it(`an owner's call (${NEW_STACK ? "platform_server" : "authenticated"}) answers ok: false, not_allowed, and writes nothing`, async () => {
    const before = counts();
    const { data, error } = await shop.members.owner.db.rpc("cancel_rental", {
      p_tenant_id: NIL,
      p_order_id: NIL,
      p_rental_id: NIL,
      p_request: { priced_as: "booked" },
    });
    expect(error).toBeNull();
    expect(data).toEqual({ ok: false, reason: "not_allowed" });
    expect(counts()).toBe(before);
  });
});
