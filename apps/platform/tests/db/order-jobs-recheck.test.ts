/**
 * Phase 3, stage 8, the re-check of PR 105 (2 Dec 2026) and Mark's decision
 * of the same day: overdue messages are one per order, place, booked end and
 * alert day (staff and customer). Bikes due back together share one email;
 * no alert is lost. Also: one rule for days late and alert days, across the
 * clock changes; messages grouped by place, each in its own time zone; and
 * how the jobs sit beside stage 7's reads (20261204000100).
 *
 * Times are in 2035 (pg_cron's own runs never reach them), except the last
 * describe, which reads stage 7's today_board(), judged by now().
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import {
  customerWith,
  listed,
  outbox,
  outOrder,
  queueAndPress as queueDue,
  setShop,
  ts,
} from "./order-jobs";
import { answer, deadlocks, minutes, pickUp, vehicle } from "./order-status";
import { gear } from "./rental-changes";

let bangkok: TestTenant;
let newYork: TestTenant;
let deadlocksBefore: number;

beforeAll(async () => {
  deadlocksBefore = deadlocks();
  bangkok = await createTenant("jobs-n-bkk", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  newYork = await createTenant("jobs-n-nyc", {
    country: "US",
    currency: "USD",
    locale: "en-US",
    timezone: "America/New_York",
  });
});

afterAll(async () => {
  expect(deadlocks()).toBe(deadlocksBefore);
  await deleteTenant(bangkok);
  await deleteTenant(newYork);
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const at = (iso: string) => new Date(iso);
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);
const iso6 = (d: Date) => d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");

function setEnd(rentalId: string, endsAt: Date) {
  const done = sql(
    `update platform.rentals set ends_at = ${ts(endsAt)} where id = '${rentalId}';`,
  );
  if (done.failed) throw new Error(done.failed);
}

/** The order's staff alerts as "end|day" pairs, with what each lists. */
const staffAlerts = (tenant: TestTenant, orderId: string) =>
  outbox(tenant, "overdue_staff")
    .filter((x) => x.payload.order_id === orderId)
    .map((x) => ({
      key: `${String(x.payload.ends_at)}|${String(x.payload.days_overdue)}`,
      rentals: listed(x),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));

describe("overdue: one message per order, place, booked end and alert day (Mark, 2 Dec 2026)", () => {
  it("N1: two bikes on one order, the second due back two days later: each gets its own day 1, 3 and 15", async () => {
    const end = at("2035-07-01T03:00:00Z");
    const o = await outOrder(bangkok, 2, end, null);
    const [a, b] = o.rentalIds as [string, string];
    setEnd(b, plus(end, 2 * DAY));
    const late = plus(end, HOUR);
    for (const n of [1, 3, 5, 15, 17])
      await queueDue(bangkok, plus(late, n * DAY));
    const endA = iso6(end);
    const endB = iso6(plus(end, 2 * DAY));
    expect(staffAlerts(bangkok, o.orderId)).toEqual(
      [
        { key: `${endA}|1`, rentals: [a] },
        { key: `${endA}|3`, rentals: [a] },
        { key: `${endA}|15`, rentals: [a] },
        { key: `${endB}|1`, rentals: [b] },
        { key: `${endB}|3`, rentals: [b] },
        { key: `${endB}|15`, rentals: [b] },
      ].sort((x, y) => x.key.localeCompare(y.key)),
    );
  });

  it("N2: one bike, its day-1 alert queued, then extended five days and late again: a new day 1 about the new end, and the Dashboard says not queued until it is", async () => {
    const end = at("2035-07-10T03:00:00Z");
    const o = await outOrder(bangkok, 1, end, null);
    const id = o.rentalIds[0]!;
    await queueDue(bangkok, plus(end, HOUR + DAY));
    const newEnd = plus(end, 5 * DAY);
    setEnd(id, newEnd);
    const day1 = plus(newEnd, HOUR + DAY);
    const read = async () => {
      const { data, error } = await bangkok.members.staff.db.rpc(
        "overdue_alerts",
        { p_tenant_id: bangkok.id, p_now: day1.toISOString() },
      );
      if (error) throw new Error(error.message);
      return (
        data as unknown as {
          rental_id: string;
          alert_day: number;
          alert_queued: boolean;
        }[]
      ).find((x) => x.rental_id === id)!;
    };
    // Day 1 of the new lateness is reached; the old end's day-1 row is not
    // its alert.
    expect(await read()).toMatchObject({ alert_day: 1, alert_queued: false });
    await queueDue(bangkok, day1);
    expect(await read()).toMatchObject({ alert_day: 1, alert_queued: true });
    expect(staffAlerts(bangkok, o.orderId)).toEqual([
      { key: `${iso6(end)}|1`, rentals: [id] },
      { key: `${iso6(newEnd)}|1`, rentals: [id] },
    ]);
  });

  it("two bikes due back at the same moment: one message listing both, to the shop and to the customer", async () => {
    setShop(bangkok, "overdue_customer_days = '{1}'");
    const customer = await customerWith(bangkok, {
      email: "pair@example.test",
    });
    const end = at("2035-07-20T03:00:00Z");
    const o = await outOrder(bangkok, 2, end, customer);
    await queueDue(bangkok, plus(end, HOUR + DAY));
    for (const kind of ["overdue_staff", "overdue_customer"]) {
      const rows = outbox(bangkok, kind).filter(
        (x) => x.payload.order_id === o.orderId,
      );
      expect(rows, kind).toHaveLength(1);
      expect(listed(rows[0]!), kind).toEqual([...o.rentalIds].sort());
    }
    setShop(bangkok, "overdue_customer_days = '{}'");
  });

  it("two bikes due back at different hours of one day, reached in different 5-minute runs: each gets its alert, to the shop and to the customer", async () => {
    setShop(bangkok, "overdue_customer_days = '{1}'");
    const customer = await customerWith(bangkok, {
      email: "hours@example.test",
    });
    const end = at("2035-07-25T03:00:00Z");
    const o = await outOrder(bangkok, 2, end, customer);
    const [a, b] = o.rentalIds as [string, string];
    setEnd(b, plus(end, 3 * HOUR));
    // The run that sees the first reach day 1, then the one for the second.
    await queueDue(bangkok, plus(end, HOUR + DAY));
    await queueDue(bangkok, plus(end, HOUR + DAY + 5 * MINUTE));
    await queueDue(bangkok, plus(end, 4 * HOUR + DAY));
    const expected = [
      { key: `${iso6(end)}|1`, rentals: [a] },
      { key: `${iso6(plus(end, 3 * HOUR))}|1`, rentals: [b] },
    ];
    expect(staffAlerts(bangkok, o.orderId)).toEqual(expected);
    expect(
      outbox(bangkok, "overdue_customer")
        .filter((x) => x.payload.order_id === o.orderId)
        .map((x) => ({
          key: `${String(x.payload.ends_at)}|${String(x.payload.days_overdue)}`,
          rentals: listed(x),
        }))
        .sort((x, y) => x.key.localeCompare(y.key)),
    ).toEqual(expected);
    setShop(bangkok, "overdue_customer_days = '{}'");
  });

  it("alert_queued is about the rental: a bike back when its order's alert went out, then out again, shows not queued", async () => {
    const end = at("2035-07-28T03:00:00Z");
    const o = await outOrder(bangkok, 2, end, null);
    const [a, b] = o.rentalIds as [string, string];
    const out = (rentalId: string, state: string) => {
      const done = sql(
        `update platform.reservations set state = '${state}' where rental_id = '${rentalId}';`,
      );
      if (done.failed) throw new Error(done.failed);
    };
    out(b, "returned");
    const day1 = plus(end, HOUR + DAY);
    await queueDue(bangkok, day1);
    expect(staffAlerts(bangkok, o.orderId)).toEqual([
      { key: `${iso6(end)}|1`, rentals: [a] },
    ]);
    out(b, "out");
    const { data, error } = await bangkok.members.staff.db.rpc(
      "overdue_alerts",
      { p_tenant_id: bangkok.id, p_now: day1.toISOString() },
    );
    expect(error).toBeNull();
    const rows = data as unknown as {
      rental_id: string;
      alert_day: number;
      alert_queued: boolean;
    }[];
    expect(rows.find((x) => x.rental_id === a)).toMatchObject({
      alert_day: 1,
      alert_queued: true,
    });
    expect(rows.find((x) => x.rental_id === b)).toMatchObject({
      alert_day: 1,
      alert_queued: false,
    });
  });
});

describe("messages grouped by place: each in its own time zone (re-check of PR 105)", () => {
  it("one order with a bike at a Bangkok place and one at a Tokyo place, due back together: two messages of each kind, each with its place's time zone", async () => {
    const tokyo = sql(
      `insert into platform.locations (tenant_id, name, timezone) values ('${bangkok.id}', 'Tokyo branch', 'Asia/Tokyo') returning id;`,
    );
    expect(tokyo.failed).toBe("");
    const tokyoId = tokyo.out.split("\n")[0]!;
    const here = await vehicle(bangkok);
    const there = await vehicle({ ...bangkok, locationId: tokyoId });
    const customer = await customerWith(bangkok, { email: "two@example.test" });
    const from = minutes(-30).toISOString();
    const to = minutes(60).toISOString();
    const { data, error } = await bangkok.members.staff.db.rpc("create_order", {
      p_tenant_id: bangkok.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        customer_id: customer,
        lines: [
          {
            product_id: here.id,
            location_id: bangkok.locationId,
            starts_at: from,
            ends_at: to,
            quantity: 1,
            unit_ids: [here.units[0]],
          },
          {
            product_id: there.id,
            location_id: tokyoId,
            starts_at: from,
            ends_at: to,
            quantity: 1,
            unit_ids: [there.units[0]],
          },
        ],
      } as never,
    });
    expect(error).toBeNull();
    const made = data as unknown as { ok: boolean; order_id: string };
    expect(made.ok, JSON.stringify(made)).toBe(true);
    expect(
      (await answer(pickUp(bangkok.members.staff.db, bangkok, made.order_id)))
        .ok,
    ).toBe(true);
    const end = at("2035-08-01T03:00:00Z");
    sql(
      `update platform.rentals set ends_at = ${ts(end)} where order_id = '${made.order_id}';`,
    );
    await queueDue(bangkok, plus(end, MINUTE));
    await queueDue(bangkok, plus(end, HOUR + DAY));
    for (const kind of ["end_of_rental", "overdue_staff"]) {
      const rows = outbox(bangkok, kind).filter(
        (x) => x.payload.order_id === made.order_id,
      );
      expect(
        rows.map((x) => [x.payload.location_id, x.payload.timezone]).sort(),
        kind,
      ).toEqual(
        [
          [bangkok.locationId, "Asia/Bangkok"],
          [tokyoId, "Asia/Tokyo"],
        ].sort(),
      );
      for (const row of rows) expect(listed(row), kind).toHaveLength(1);
    }
  });
});

describe("one rule for days late and alert days: days_reached() (re-check of PR 105)", () => {
  /** How many 5-minute moments around each change break the rule. */
  const violations = (zone: string, starts: string[], formula: "new" | "old") =>
    Number(
      sql(`
        select count(*) from unnest(array[${starts.map((s) => `'${s}'::timestamptz`).join(", ")}]) f(start)
        cross join generate_series(f.start + interval '20 hours', f.start + interval '28 hours', interval '5 minutes') t(at)
        cross join lateral (select ${
          formula === "new"
            ? `platform_private.days_reached(f.start, t.at, '${zone}')`
            : `greatest(0, extract(day from (t.at at time zone '${zone}') - (f.start at time zone '${zone}')))::integer`
        } as d) r
        where not (platform_private.plus_local_days(f.start, r.d, '${zone}') <= t.at
          and (r.d = 0 or true)
          and platform_private.plus_local_days(f.start, r.d + 1, '${zone}') > t.at);`)
        .out,
    );

  // Late from 00:30, 01:30 and 02:30 local the day before each change:
  // day 1 then falls in, or beside, the skipped or repeated hour.
  const london = [
    "2035-03-24T00:30:00+00:00",
    "2035-03-24T01:30:00+00:00",
    "2035-03-24T02:30:00+00:00",
    "2035-10-27T00:30:00+01:00",
    "2035-10-27T01:30:00+01:00",
    "2035-10-27T02:30:00+01:00",
  ];
  const nyc = [
    "2035-03-10T00:30:00-05:00",
    "2035-03-10T01:30:00-05:00",
    "2035-03-10T02:30:00-05:00",
    "2035-11-03T00:30:00-04:00",
    "2035-11-03T01:30:00-04:00",
    "2035-11-03T02:30:00-04:00",
  ];

  it("days_reached() is exactly the days plus_local_days() has reached, every 5 minutes around the spring and autumn changes in London and New York", () => {
    expect(violations("Europe/London", london, "new")).toBe(0);
    expect(violations("America/New_York", nyc, "new")).toBe(0);
    // The wall-clock subtraction alone (the first round's rule) breaks it.
    expect(
      violations("Europe/London", london, "old") +
        violations("America/New_York", nyc, "old"),
    ).toBeGreaterThan(0);
  });

  it("the Dashboard and the queue agree minute by minute across the New York spring change: no '1 day late' before the day-1 alert is reached and queued", async () => {
    setShop(
      newYork,
      "late_return_grace_minutes = 0, overdue_alert_days = '{1}'",
    );
    // Ends 02:30 EST on Saturday 10 March 2035: day 1 would be 02:30 on the
    // Sunday, an hour the clocks skip.
    const end = at("2035-03-10T07:30:00Z");
    const o = await outOrder(newYork, 1, end, null);
    const id = o.rentalIds[0]!;
    // When day 1 is reached by the calendar rule itself (02:30 on the
    // Sunday does not exist: plus_local_days() puts it at 07:30 UTC).
    const day1 = new Date(
      sql(
        `select to_char(platform_private.plus_local_days(${ts(end)}, 1, 'America/New_York') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');`,
      ).out,
    );
    const seen: string[] = [];
    for (
      let t = at("2035-03-11T05:30:00Z");
      t <= at("2035-03-11T08:30:00Z");
      t = plus(t, 5 * MINUTE)
    ) {
      await queueDue(newYork, t);
      const { data, error } = await newYork.members.owner.db.rpc(
        "overdue_alerts",
        { p_tenant_id: newYork.id, p_now: t.toISOString() },
      );
      if (error) throw new Error(error.message);
      const row = (
        data as unknown as {
          rental_id: string;
          days_late: number;
          alert_day: number | null;
          alert_queued: boolean;
        }[]
      ).find((x) => x.rental_id === id)!;
      const queued = outbox(newYork, "overdue_staff").some(
        (x) => x.payload.order_id === o.orderId,
      );
      // Days late 1 exactly when the alert day is 1, and its row is there.
      expect(row.days_late >= 1, t.toISOString()).toBe(row.alert_day === 1);
      expect(queued, t.toISOString()).toBe(row.days_late >= 1);
      expect(row.alert_queued, t.toISOString()).toBe(row.days_late >= 1);
      // And both say what the calendar says, not only the same thing.
      expect(row.days_late >= 1, t.toISOString()).toBe(t >= day1);
      seen.push(`${row.days_late}`);
    }
    expect(seen).toContain("0");
    expect(seen).toContain("1");
  }, 120_000);
});

describe("beside stage 7's reads (20261204000100)", () => {
  it("today_board flags a return late at its end; overdue_alerts lists it once the grace has passed; extras only on the board", async () => {
    // Real times: today_board() is judged by now().
    setShop(bangkok, "late_return_grace_minutes = 60");
    const customer = await customerWith(bangkok, { email: null });
    const bike = await vehicle(bangkok);
    const lateBike = await vehicle(bangkok);
    const helmet = await gear(bangkok);
    const from = minutes(-300).toISOString();
    const to = minutes(60).toISOString();
    const make = async (lines: Record<string, unknown>[]) => {
      const { data, error } = await bangkok.members.staff.db.rpc(
        "create_order",
        {
          p_tenant_id: bangkok.id,
          p_order: {
            channel: "walk_in",
            mode: "staff",
            action: "reserve",
            customer_id: customer,
            lines,
          } as never,
        },
      );
      if (error) throw new Error(error.message);
      const made = data as unknown as { ok: boolean; order_id: string };
      if (!made.ok) throw new Error(JSON.stringify(made));
      expect(
        (await answer(pickUp(bangkok.members.staff.db, bangkok, made.order_id)))
          .ok,
      ).toBe(true);
      return made.order_id;
    };
    const line = (product: string, unit?: string, parent?: number) => ({
      product_id: product,
      location_id: bangkok.locationId,
      starts_at: from,
      ends_at: to,
      quantity: 1,
      ...(unit ? { unit_ids: [unit] } : {}),
      ...(parent !== undefined ? { parent } : {}),
    });
    // Ten minutes past its end (inside the grace), and two hours past (out
    // of it, with a helmet).
    const inGrace = await make([line(bike.id, bike.units[0])]);
    const pastGrace = await make([
      line(lateBike.id, lateBike.units[0]),
      line(helmet, undefined, 0),
    ]);
    const setEnds = (orderId: string, ago: number) =>
      sql(`
        update platform.rentals set ends_at = now() - interval '${ago} minutes' where order_id = '${orderId}';
        update platform.reservations set ends_at = now() - interval '${ago} minutes' where booking_id = '${orderId}';`);
    expect(setEnds(inGrace, 10).failed).toBe("");
    expect(setEnds(pastGrace, 120).failed).toBe("");

    const board = await bangkok.members.owner.db.rpc("today_board", {
      p_tenant_id: bangkok.id,
    });
    expect(board.error).toBeNull();
    const items = (
      board.data as unknown as {
        items: {
          tab: string;
          kind: string;
          order_id: string;
          rental_id: string;
        }[];
      }
    ).items;
    const lateOnBoard = items
      .filter((i) => i.tab === "late" && i.kind === "return")
      .filter((i) => [inGrace, pastGrace].includes(i.order_id));
    const alerts = await bangkok.members.owner.db.rpc("overdue_alerts", {
      p_tenant_id: bangkok.id,
    });
    expect(alerts.error).toBeNull();
    const alerted = (
      alerts.data as unknown as { order_id: string; rental_id: string }[]
    ).filter((a) => [inGrace, pastGrace].includes(a.order_id));
    // The board: all three late at once (two bikes and the helmet).
    expect(lateOnBoard.map((i) => i.order_id).sort()).toEqual(
      [inGrace, pastGrace, pastGrace].sort(),
    );
    // The alerts: only the bike past the grace, no helmet.
    expect(alerted.map((a) => a.order_id)).toEqual([pastGrace]);
    // Whatever the alerts list, the board lists as late too.
    for (const a of alerted)
      expect(lateOnBoard.map((i) => i.rental_id)).toContain(a.rental_id);
  });
});
