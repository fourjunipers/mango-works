/**
 * Stage 8's message keys after the re-check of PR 105 (finding 1; deposit
 * follow-ups item 6), written red first:
 *
 *   - end_of_rental, overdue_staff and overdue_customer are keyed and
 *     grouped on the rental's as-booked place (rentals.location_id), worded
 *     and counted in that place's time zone. Keyed on the live reservation's
 *     place, which move_unit() changes, an out bike moved to another place
 *     queued its order's day-N alert (and end of rental) a second time.
 *   - overdue_alerts()' alert_queued checks the alert day: a queued day-1
 *     message is not day 3's (mutation q7 of that review survived).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import {
  customerWith,
  outbox,
  outOrder,
  queueAndPress as queueDue,
  setShop,
} from "./order-jobs";
import { deadlocks } from "./order-status";

// Each scene makes many psql calls (each a docker exec): room for a busy PC.
vi.setConfig({ testTimeout: 90_000 });

let shop: TestTenant;
let deadlocksBefore: number;

beforeAll(async () => {
  deadlocksBefore = deadlocks();
  shop = await createTenant("jobs-place", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  setShop(
    shop,
    "overdue_alert_days = '{1,3}', overdue_customer_days = '{1}', late_return_grace_minutes = 0",
  );
});

afterAll(async () => {
  expect(deadlocks()).toBe(deadlocksBefore);
  await deleteTenant(shop);
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);

/** The order's rows of the three kinds, by kind: [location, timezone, day]. */
function messages(orderId: string) {
  return outbox(shop)
    .filter(
      (x) =>
        ["end_of_rental", "overdue_staff", "overdue_customer"].includes(
          x.kind,
        ) && x.payload.order_id === orderId,
    )
    .map((x) => ({
      kind: x.kind,
      place: x.payload.location_id,
      timezone: x.payload.timezone,
      day: x.payload.days_overdue ?? null,
      keyPlace: x.dedupe_key.split(":")[2],
    }))
    .sort((a, b) => `${a.kind}${a.day}`.localeCompare(`${b.kind}${b.day}`));
}

describe("the alert keys name the as-booked place (re-check of PR 105, finding 1)", () => {
  it("an out bike moved to other places (other time zones), after its end of rental and after its day-1 alerts: none of them queued again", async () => {
    const place = (name: string, timezone: string) =>
      sql(
        `insert into platform.locations (tenant_id, name, timezone) values ('${shop.id}', '${name}', '${timezone}') returning id;`,
      ).out.split("\n")[0]!;
    const tokyo = place("Tokyo branch", "Asia/Tokyo");
    const auckland = place("Auckland branch", "Pacific/Auckland");
    const end = new Date("2036-07-10T03:00:00Z");
    const o = await outOrder(
      shop,
      1,
      end,
      await customerWith(shop, { email: "late@example.test" }),
    );
    const [unit, product] = sql(
      `select b.unit_id || ',' || r.product_id from platform.reservations r
       join platform.unit_blocks b on b.reservation_id = r.id
       where r.rental_id = '${o.rentalIds[0]}' and r.state = 'out';`,
    ).out.split(",");
    /** The out bike, moved (same product) to `to`: its reservation goes too. */
    const move = async (to: string) => {
      const moved = await shop.members.owner.db.rpc("move_unit", {
        p_tenant_id: shop.id,
        p_unit_id: unit!,
        p_product_id: product!,
        p_location_id: to,
      });
      expect(moved.error).toBeNull();
      expect(moved.data, JSON.stringify(moved.data)).toMatchObject({
        ok: true,
      });
      expect(
        sql(
          `select location_id from platform.reservations where rental_id = '${o.rentalIds[0]}' and state = 'out';`,
        ).out,
      ).toBe(to);
    };
    const kinds = () => messages(o.orderId).map((m) => [m.kind, m.day]);

    // The end passes: end of rental. Moved to Tokyo, the next run adds none.
    await queueDue(shop, plus(end, HOUR));
    expect(kinds()).toEqual([["end_of_rental", null]]);
    await move(tokyo);
    await queueDue(shop, plus(end, 2 * HOUR));
    expect(kinds()).toEqual([["end_of_rental", null]]);

    // Day 1: one alert to the shop and one to the customer. Moved again, to
    // Auckland, the next run (still day 1) adds none.
    await queueDue(shop, plus(end, DAY + 2 * HOUR));
    const before = messages(o.orderId);
    expect(before.map((m) => [m.kind, m.day])).toEqual([
      ["end_of_rental", null],
      ["overdue_customer", 1],
      ["overdue_staff", 1],
    ]);
    await move(auckland);
    await queueDue(shop, plus(end, DAY + 3 * HOUR));
    const after = messages(o.orderId);
    expect(after).toEqual(before);
    // Every key and every message names the place it was booked at, in
    // that place's time zone.
    for (const m of after) {
      expect(m.place).toBe(shop.locationId);
      expect(m.keyPlace).toBe(shop.locationId);
      expect(m.timezone).toBe("Asia/Bangkok");
    }
    // The Dashboard counts in the same place's time zone, and sees it queued.
    const { data, error } = await shop.members.staff.db.rpc("overdue_alerts", {
      p_tenant_id: shop.id,
      p_now: plus(end, DAY + 3 * HOUR).toISOString(),
    });
    expect(error).toBeNull();
    expect(
      (
        data as unknown as {
          rental_id: string;
          timezone: string;
          alert_queued: boolean;
        }[]
      ).find((x) => x.rental_id === o.rentalIds[0]),
    ).toMatchObject({ timezone: "Asia/Bangkok", alert_queued: true });

    // Day 3 still comes, once.
    await queueDue(shop, plus(end, 3 * DAY + 2 * HOUR));
    expect(
      messages(o.orderId)
        .filter((m) => m.kind === "overdue_staff")
        .map((m) => m.day),
    ).toEqual([1, 3]);
  });
});

describe("overdue_alerts()' alert_queued checks the alert day (review of PR 105, q7)", () => {
  it("a queued day-1 alert is not day 3's: not queued at day 3 until day 3's is", async () => {
    const end = new Date("2036-08-10T03:00:00Z");
    const o = await outOrder(shop, 1, end, null);
    const read = async (now: Date) => {
      const { data, error } = await shop.members.staff.db.rpc(
        "overdue_alerts",
        { p_tenant_id: shop.id, p_now: now.toISOString() },
      );
      if (error) throw new Error(error.message);
      return (
        data as unknown as {
          rental_id: string;
          alert_day: number;
          alert_queued: boolean;
        }[]
      ).find((x) => x.rental_id === o.rentalIds[0])!;
    };
    const day1 = plus(end, DAY + HOUR);
    const day3 = plus(end, 3 * DAY + HOUR);
    await queueDue(shop, day1);
    expect(await read(day1)).toMatchObject({
      alert_day: 1,
      alert_queued: true,
    });
    expect(await read(day3)).toMatchObject({
      alert_day: 3,
      alert_queued: false,
    });
    await queueDue(shop, day3);
    expect(await read(day3)).toMatchObject({
      alert_day: 3,
      alert_queued: true,
    });
  });
});
