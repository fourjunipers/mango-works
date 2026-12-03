/**
 * Deposit follow-ups item 8 (Mark's decision, 3 Dec 2026, from the Fable
 * review of PR 106): a swap at a manual price is a price change, so it
 * needs staff_can_change_price, as staff_may() reads it (owners and
 * managers always; staff only with the setting on; the server, which has
 * no role, as order_view()'s `may.change_price` already says). Refused
 * `price_change_not_allowed`, before any lock, with nothing written. A
 * swap priced by the shop's options (remainder, prorated, no charge) is
 * not a price change and is unaffected.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  type Db,
  type TestTenant,
} from "./helpers";
import { brokenInvariants } from "./ledger";
import { chargesOf } from "./order-edits";
import { answer, minutes, order, pickUp, vehicle } from "./order-status";
import {
  rentalReservations,
  stockInStep,
  swapCharge,
  swapUnit,
} from "./rental-changes";

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("swap-manual", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 60_000);
afterAll(async () => {
  if (shop) expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

const t = (d: Date) => d.toISOString();
const changePrice = (on: boolean) => {
  const done = sql(
    `update platform.tenants set staff_can_change_price = ${on} where id = '${shop.id}';`,
  );
  if (done.failed) throw new Error(done.failed);
};

/** Bike `a` out since a day ago for ten days; bike `b` free to swap onto. */
async function scene() {
  const a = await vehicle(shop);
  const b = await vehicle(shop);
  const r = await order(
    shop,
    [
      {
        product: a.id,
        from: minutes(-24 * 60),
        to: minutes(10 * 24 * 60),
        unit: a.units[0],
      },
    ],
    { charge: 3000 },
  );
  expect((await answer(pickUp(shop.members.staff.db, shop, r.orderId))).ok).toBe(
    true,
  );
  const ends = sql(`
    update platform.rentals set picked_up_at = starts_at where order_id = '${r.orderId}';
    select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    from platform.rentals where id = '${r.rentalIds[0]}';`).out;
  return { a, b, r, endsAt: new Date(ends.split("\n").pop()!) };
}

/** A swap of the scene's rental onto `b`, as `client`, with this choice. */
async function swap(
  client: Db,
  s: Awaited<ReturnType<typeof scene>>,
  snapshot: Record<string, unknown>,
) {
  const at = new Date(Date.now() - 1000);
  return swapUnit(client, shop, s.r.orderId, s.r.rentalIds[0], {
    unit_id: s.b.units[0],
    was_unit_id: s.a.units[0],
    at: t(at),
    charge: swapCharge(s.b.id, s.a.id, at, s.endsAt, 0, 1500, snapshot),
  });
}

const manual = { option: "manual", manual_reason: "Our bike broke down" };

describe("a manual swap price needs staff_can_change_price (Mark, 3 Dec 2026)", () => {
  it("staff without the permission, a manual price: price_change_not_allowed, nothing written", async () => {
    changePrice(false);
    try {
      const s = await scene();
      const charges = chargesOf(s.r.orderId).length;
      expect(
        await answer(swap(shop.members.staff.db, s, manual)),
      ).toEqual({ ok: false, reason: "price_change_not_allowed" });
      expect(rentalReservations(s.r.rentalIds[0])).toBe(`out:${s.a.units[0]}`);
      expect(chargesOf(s.r.orderId)).toHaveLength(charges);
      expect(stockInStep(s.r.orderId)).toBe(true);
    } finally {
      changePrice(true);
    }
  });

  it("staff with the permission: a manual price is taken", async () => {
    changePrice(true);
    const s = await scene();
    expect(
      await answer(swap(shop.members.staff.db, s, manual)),
    ).toMatchObject({ ok: true, unit_id: s.b.units[0] });
  });

  it("with the permission off: a manager, an owner and the server still may (as staff_may() and order_view() treat them)", async () => {
    changePrice(false);
    try {
      for (const client of [
        shop.members.manager.db,
        shop.members.owner.db,
        serviceClient(),
      ]) {
        const s = await scene();
        expect(await answer(swap(client, s, manual))).toMatchObject({
          ok: true,
        });
      }
    } finally {
      changePrice(true);
    }
  });

  it("with the permission off: a swap priced by the shop's options is unaffected", async () => {
    changePrice(false);
    try {
      for (const option of ["no_charge", "remainder"]) {
        const s = await scene();
        expect(
          await answer(swap(shop.members.staff.db, s, { option })),
          option,
        ).toMatchObject({ ok: true });
      }
    } finally {
      changePrice(true);
    }
  });
});
