/**
 * Phase 3, stage 8 (migration 20261205000100_platform_order_jobs): the
 * order settings writer, the message queue job and the Dashboard's overdue
 * read (docs/phase-3-plan.md §3.6, §6.3, §8 row 8; decisions 12, 21, 28).
 *
 * Times are in 2035 so that the local stack's own pg_cron runs (now()) never
 * reach them; the job is called with p_now, for one shop.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  sql,
  sqlAs,
  type TestTenant,
} from "./helpers";
import {
  customerWith,
  listed,
  markReturned,
  outbox,
  outOrder,
  outUntil,
  queueAndPress as queueDue,
  service,
  setShop,
  ts,
} from "./order-jobs";
import { deadlocks, order, vehicle } from "./order-status";

let london: TestTenant;
let bangkok: TestTenant;
/** A shop no test changes: the defaults. */
let fresh: TestTenant;
let deadlocksBefore: number;

beforeAll(async () => {
  deadlocksBefore = deadlocks();
  london = await createTenant("jobs-lon", {
    country: "GB",
    currency: "GBP",
    locale: "en-GB",
    timezone: "Europe/London",
  });
  bangkok = await createTenant("jobs-bkk", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  fresh = await createTenant("jobs-new", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  // The times below were written for a grace of 60 minutes, the default
  // before charge rules CR2 (now 0). Each order takes its shop's grace when
  // it is made.
  setShop(london, "late_return_grace_minutes = 60");
  setShop(bangkok, "late_return_grace_minutes = 60");
});

afterAll(async () => {
  expect(deadlocks()).toBe(deadlocksBefore);
  await deleteTenant(london);
  await deleteTenant(bangkok);
  await deleteTenant(fresh);
});

const at = (iso: string) => new Date(iso);
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);
const MINUTE = 60_000;
const DAY = 86_400_000;

// ------------------------------------------------------------------ settings

type Settings = Record<string, unknown>;

async function save(
  client: TestTenant["members"]["owner"]["db"],
  tenant: TestTenant,
  settings: unknown,
) {
  const { data, error } = await client.rpc("save_order_settings", {
    p_tenant_id: tenant.id,
    p_settings: settings as never,
  });
  return {
    data: data as {
      ok: boolean;
      reason?: string;
      setting?: string;
      settings?: Settings;
    } | null,
    error,
  };
}

const settingsOf = (tenant: TestTenant): Settings =>
  JSON.parse(
    sql(`select platform_private.order_settings('${tenant.id}');`).out,
  ) as Settings;

const auditCount = (tenant: TestTenant, entity: string) =>
  Number(
    sql(
      `select count(*) from platform.audit_events where tenant_id = '${tenant.id}' and entity = '${entity}';`,
    ).out,
  );

describe("save_order_settings: Settings › Orders (§3.6, §9.1, products-redesign §9.19)", () => {
  it("the new checks on the shop's row run as whoever writes it: an owner's own update of the row still works, and a bad day list is still refused", async () => {
    // The day lists' check calls platform_private.valid_day_list(); a check
    // runs with the writer's rights, so a member must be able to run it.
    const owner = bangkok.members.owner.db;
    const { error } = await owner
      .from("tenants")
      .update({ renewal_digest_day: 3 })
      .eq("id", bangkok.id);
    expect(error).toBeNull();
    await owner
      .from("tenants")
      .update({ renewal_digest_day: null })
      .eq("id", bangkok.id);
    const refused = sql(
      `update platform.tenants set overdue_alert_days = '{3,1}' where id = '${bangkok.id}';`,
    );
    expect(refused.failed).toContain("tenants_overdue_alert_days_check");
  });

  it("the defaults: 15-minute step, no grace, alerts on days 1, 3, 15, 30, no customer reminders, end-of-rental email on, archive after 7 days; 24-hour periods, no hourly late charge, a 60-minute no-show wait", () => {
    expect(settingsOf(fresh)).toEqual({
      time_step_minutes: 15,
      // 0 since charge rules CR2 (it was 60).
      late_return_grace_minutes: 0,
      no_show_wait_minutes: 60,
      day_counting: "periods_24h",
      late_hourly: false,
      overdue_alert_days: [1, 3, 15, 30],
      overdue_customer_days: [],
      end_of_rental_email: true,
      archive_after_days: 7,
      swap_options: ["remainder", "prorated", "no_charge", "manual"],
      swap_default: "remainder",
      swap_keep_discount: true,
      leftover_options: ["credit", "refund", "no_charge"],
      leftover_default: "credit",
    });
  });

  it("owner and manager may; staff (every staff permission on), a mechanic, a driver and another shop's owner may not; the server has no grant", async () => {
    setShop(
      bangkok,
      "staff_can_change_price = true, staff_can_waive_late_charge = true, staff_can_edit_return_time = true, staff_can_revert = true, staff_can_refund = true, staff_can_write_off_credit = true",
    );
    for (const role of ["owner", "manager"] as const) {
      const done = await save(bangkok.members[role].db, bangkok, {
        archive_after_days: role === "owner" ? 8 : 7,
      });
      expect(done.error, role).toBeNull();
      expect(done.data?.ok, role).toBe(true);
    }
    for (const role of ["staff", "mechanic", "driver"] as const) {
      const done = await save(bangkok.members[role].db, bangkok, {
        archive_after_days: 9,
      });
      expect(done.error?.code, role).toBe("42501");
    }
    const stranger = await save(london.members.owner.db, bangkok, {
      archive_after_days: 9,
    });
    expect(stranger.error?.code).toBe("42501");
    const server = await save(service as never, bangkok, {
      archive_after_days: 9,
    });
    expect(server.error?.message).toMatch(/permission denied/);
    expect(settingsOf(bangkok).archive_after_days).toBe(7);
    // A call that names one setting keeps every other as it was.
    expect(settingsOf(bangkok).overdue_alert_days).toEqual([1, 3, 15, 30]);
    expect(settingsOf(bangkok).overdue_customer_days).toEqual([]);
    expect(settingsOf(bangkok).swap_options).toEqual([
      "remainder",
      "prorated",
      "no_charge",
      "manual",
    ]);
    setShop(
      bangkok,
      "staff_can_revert = false, staff_can_refund = false, staff_can_write_off_credit = false",
    );
  });

  it("every value is checked; a bad one names its setting and nothing is written", async () => {
    const owner = bangkok.members.owner.db;
    const before = settingsOf(bangkok);
    const bad: [string, unknown][] = [
      ["time_step_minutes", 7],
      ["time_step_minutes", "15"],
      ["time_step_minutes", 15.5],
      ["late_return_grace_minutes", -1],
      ["late_return_grace_minutes", 1441],
      ["late_return_grace_minutes", null],
      ["overdue_alert_days", [0]],
      ["overdue_alert_days", [366]],
      ["overdue_alert_days", [1.5]],
      ["overdue_alert_days", "1,3"],
      ["overdue_alert_days", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]],
      ["overdue_customer_days", ["1"]],
      ["end_of_rental_email", "yes"],
      ["archive_after_days", 0],
      ["archive_after_days", 366],
      ["swap_options", []],
      ["swap_options", ["remainder", "remainder"]],
      ["swap_options", ["swap_it"]],
      ["swap_default", "half"],
      ["swap_keep_discount", 1],
      ["leftover_options", ["credit", "voucher"]],
      ["leftover_default", "voucher"],
      ["no_such_setting", 1],
    ];
    for (const [key, value] of bad) {
      const done = await save(owner, bangkok, {
        // A good value beside it: still nothing is written.
        late_return_grace_minutes:
          key === "late_return_grace_minutes" ? value : 30,
        [key]: value,
      });
      expect(done.error, key).toBeNull();
      expect(done.data, `${key} = ${JSON.stringify(value)}`).toEqual({
        ok: false,
        reason: "invalid_setting",
        setting: key,
      });
    }
    // A default outside its list, as stored or as sent.
    expect(
      (await save(owner, bangkok, { swap_options: ["prorated"] })).data,
    ).toEqual({
      ok: false,
      reason: "invalid_setting",
      setting: "swap_options",
    });
    expect(
      (
        await save(owner, bangkok, {
          leftover_options: ["refund"],
          leftover_default: "credit",
        })
      ).data,
    ).toEqual({
      ok: false,
      reason: "invalid_setting",
      setting: "leftover_default",
    });
    expect((await save(owner, bangkok, "x")).data?.reason).toBe(
      "invalid_setting",
    );
    expect(settingsOf(bangkok)).toEqual(before);
  });

  it("a whole number written 7.0 is taken as 7, and [1, 3.0] as [1, 3]; 7.5 and [1.5] name their setting (review of PR 105)", async () => {
    const owner = bangkok.members.owner.db;
    // Sent as raw JSON text: JSON.stringify(9.0) is "9", so a client call
    // could never send the ".0" this is about.
    const taken = sqlAs(
      bangkok.members.owner.id,
      `select platform.save_order_settings('${bangkok.id}', '{"archive_after_days": 9.0, "overdue_alert_days": [1, 3.0, 15, 30], "time_step_minutes": 15.0}'::jsonb)::text;`,
    );
    expect(taken.failed).toBe("");
    expect(
      // The answer, not set_config()'s echo of the claims.
      JSON.parse(taken.out.split("\n").find((l) => l.startsWith('{"ok"'))!),
    ).toMatchObject({ ok: true });
    expect(settingsOf(bangkok)).toMatchObject({
      archive_after_days: 9,
      overdue_alert_days: [1, 3, 15, 30],
      time_step_minutes: 15,
    });
    for (const [key, value] of [
      ["archive_after_days", 7.5],
      ["overdue_alert_days", [1.5]],
      ["late_return_grace_minutes", 60.25],
    ] as const) {
      const done = await save(owner, bangkok, { [key]: value });
      expect(done.error, key).toBeNull();
      expect(done.data, key).toEqual({
        ok: false,
        reason: "invalid_setting",
        setting: key,
      });
    }
    await save(owner, bangkok, { archive_after_days: 7 });
  });

  it("days are kept sorted without repeats; a list and its default change together; a shop with no pricing row gets one", async () => {
    const owner = london.members.owner.db;
    expect(
      Number(
        sql(
          `select count(*) from platform.pricing_settings where tenant_id = '${london.id}';`,
        ).out,
      ),
    ).toBe(0);
    const done = await save(owner, london, {
      overdue_alert_days: [30, 1, 3, 3],
      overdue_customer_days: [2],
      end_of_rental_email: false,
      late_return_grace_minutes: 0,
      time_step_minutes: 30,
      swap_options: ["prorated", "manual"],
      swap_default: "manual",
      swap_keep_discount: false,
      leftover_options: ["refund", "no_charge"],
      leftover_default: "refund",
    });
    expect(done.data?.ok).toBe(true);
    expect(done.data?.settings).toEqual({
      time_step_minutes: 30,
      late_return_grace_minutes: 0,
      overdue_alert_days: [1, 3, 30],
      overdue_customer_days: [2],
      end_of_rental_email: false,
      archive_after_days: 7,
      swap_options: ["prorated", "manual"],
      swap_default: "manual",
      swap_keep_discount: false,
      leftover_options: ["refund", "no_charge"],
      leftover_default: "refund",
      no_show_wait_minutes: 60,
      day_counting: "periods_24h",
      late_hourly: false,
    });
    expect(
      sql(
        `select currency from platform.pricing_settings where tenant_id = '${london.id}';`,
      ).out,
    ).toBe("GBP");
    // Back to what the other tests expect.
    expect(
      (
        await save(owner, london, {
          overdue_alert_days: [1, 3, 15, 30],
          overdue_customer_days: [],
          end_of_rental_email: true,
          late_return_grace_minutes: 60,
          time_step_minutes: 15,
        })
      ).data?.ok,
    ).toBe(true);
  });

  it("each change is audited with who, before and after; a call that changes nothing writes nothing", async () => {
    const manager = bangkok.members.manager;
    const tenants = auditCount(bangkok, "tenants");
    const pricing = auditCount(bangkok, "pricing_settings");
    expect(
      (
        await save(manager.db, bangkok, {
          late_return_grace_minutes: 45,
          leftover_default: "refund",
        })
      ).data?.ok,
    ).toBe(true);
    expect(auditCount(bangkok, "tenants")).toBe(tenants + 1);
    expect(auditCount(bangkok, "pricing_settings")).toBe(pricing + 1);
    const last = JSON.parse(
      sql(`
        select json_build_object('actor', actor, 'before', before ->> 'late_return_grace_minutes',
          'after', after ->> 'late_return_grace_minutes')
        from platform.audit_events where tenant_id = '${bangkok.id}' and entity = 'tenants'
        order by id desc limit 1;`).out,
    );
    expect(last).toEqual({ actor: manager.id, before: "60", after: "45" });
    // The same values again: no audit row, and the rows are not even
    // written (updated_at stays: the audit trigger alone would hide a
    // needless write).
    const stamps = () =>
      sql(
        `select t.updated_at || ' ' || coalesce(s.updated_at::text, '-') from platform.tenants t left join platform.pricing_settings s on s.tenant_id = t.id where t.id = '${bangkok.id}';`,
      ).out;
    const stamped = stamps();
    expect(
      (
        await save(manager.db, bangkok, {
          late_return_grace_minutes: 45,
          leftover_default: "refund",
        })
      ).data?.ok,
    ).toBe(true);
    expect(auditCount(bangkok, "tenants")).toBe(tenants + 1);
    expect(auditCount(bangkok, "pricing_settings")).toBe(pricing + 1);
    expect(stamps()).toBe(stamped);
    await save(manager.db, bangkok, {
      late_return_grace_minutes: 60,
      leftover_default: "credit",
    });
  });

  it("the time step is the pickers' only: changing it leaves every booking as it is, and an off-step time is still booked", async () => {
    const bike = await vehicle(bangkok, 2);
    const from = new Date(
      Math.ceil(Date.now() / DAY) * DAY + 7 * DAY + 7 * MINUTE,
    );
    const booked = await order(bangkok, [
      {
        product: bike.id,
        from,
        to: plus(from, 2 * DAY + 3 * MINUTE),
        unit: bike.units[0],
      },
    ]);
    const before = sql(
      `select starts_at || '|' || ends_at || '|' || status from platform.rentals where id = '${booked.rentalIds[0]}';`,
    ).out;
    expect(
      (await save(bangkok.members.owner.db, bangkok, { time_step_minutes: 60 }))
        .data?.ok,
    ).toBe(true);
    expect(
      sql(
        `select starts_at || '|' || ends_at || '|' || status from platform.rentals where id = '${booked.rentalIds[0]}';`,
      ).out,
    ).toBe(before);
    // Booked at 7 minutes past with a 60-minute step: accepted (the step is
    // the screens' input step, §9.1, not a rule on stored times).
    const again = await order(bangkok, [
      { product: bike.id, from, to: plus(from, DAY), unit: bike.units[1] },
    ]);
    expect(again.orderId).toBeTruthy();
    await save(bangkok.members.owner.db, bangkok, { time_step_minutes: 15 });
  });
});

// --------------------------------------------------------- queue_due_messages

describe("queue_due_messages: end of rental", () => {
  it("queued once when the booked end passes, to the customer, as facts with no address; due when Send is pressed, stale a day after the end, held 'sending off'", async () => {
    const customer = await customerWith(london, {
      email: "renter@example.test",
      language: "th",
    });
    const end = at("2035-06-01T10:00:00Z");
    const r = await outUntil(london, end, customer);
    expect((await queueDue(london, plus(end, -1000))).end_of_rental).toBe(0);
    expect((await queueDue(london, plus(end, MINUTE))).end_of_rental).toBe(1);
    // Run twice: written once.
    expect((await queueDue(london, plus(end, 2 * MINUTE))).end_of_rental).toBe(
      0,
    );
    const rows = outbox(london, "end_of_rental").filter(
      (x) => x.payload.order_id === r.orderId,
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({
      channel: "email",
      recipient: "customer",
      customer_id: customer,
      status: "queued",
      held_reason: "sending_off",
      attempts: 0,
    });
    expect(new Date(row.due_at)).toEqual(plus(end, MINUTE));
    expect(new Date(row.stale_after!)).toEqual(plus(end, DAY));
    expect(row.payload).toEqual({
      order_id: r.orderId,
      order_number: expect.any(Number),
      location_id: london.locationId,
      ends_at: "2035-06-01T10:00:00.000000Z",
      timezone: "Europe/London",
      rentals: [
        {
          rental_id: r.rentalIds[0],
          product_name: r.productName,
          plate: r.plate,
          ends_at: "2035-06-01T10:00:00.000000Z",
        },
      ],
    });
    expect(JSON.stringify(row.payload)).not.toContain("example.test");
  });

  it("not queued: the shop's switch off, a customer with no address, no customer, already a day old, an extra, a rental returned", async () => {
    const end = at("2035-06-02T10:00:00Z");
    const withEmail = await customerWith(london, { email: "a@example.test" });
    const noEmail = await customerWith(london, { email: null });
    const late = await outUntil(london, plus(end, -2 * DAY), withEmail);
    const nobody = await outUntil(london, end, null);
    const noAddress = await outUntil(london, end, noEmail);
    // A day old by the time the job first looks: never queued.
    await queueDue(london, plus(end, MINUTE));
    const keys = outbox(london, "end_of_rental").map((x) => x.payload.order_id);
    expect(keys).not.toContain(late.orderId);
    expect(keys).not.toContain(nobody.orderId);
    expect(keys).not.toContain(noAddress.orderId);
    // The shop's switch off.
    setShop(london, "end_of_rental_email = false");
    const off = await outUntil(london, plus(end, DAY), withEmail);
    await queueDue(london, plus(end, DAY + MINUTE));
    expect(
      outbox(london, "end_of_rental").map((x) => x.payload.order_id),
    ).not.toContain(off.orderId);
    setShop(london, "end_of_rental_email = true");
  });

  it("an extension moves the end: a new message at the new end", async () => {
    const customer = await customerWith(london, { email: "b@example.test" });
    const end = at("2035-06-05T10:00:00Z");
    const r = await outUntil(london, end, customer);
    await queueDue(london, plus(end, MINUTE));
    sql(
      `update platform.rentals set ends_at = ${ts(plus(end, 3 * DAY))} where id = '${r.rentalIds[0]}';`,
    );
    await queueDue(london, plus(end, 2 * MINUTE));
    await queueDue(london, plus(end, 3 * DAY + MINUTE));
    const ends = outbox(london, "end_of_rental")
      .filter((x) => x.payload.order_id === r.orderId)
      .map((x) => x.payload.ends_at);
    expect(ends).toEqual([
      "2035-06-05T10:00:00.000000Z",
      "2035-06-08T10:00:00.000000Z",
    ]);
  });
});

describe("one message per order, listing its rentals (Mark, 2 Dec 2026)", () => {
  it("end of rental: three bikes, a helmet with the first and a fourth bike given back early: one message, listing the three bikes still out", async () => {
    const customer = await customerWith(london, {
      email: "group@example.test",
    });
    const end = at("2035-06-20T10:00:00Z");
    const o = await outOrder(london, 4, end, customer, { extra: true });
    markReturned(o.rentalIds[3]!);
    await queueDue(london, plus(end, MINUTE));
    await queueDue(london, plus(end, 2 * MINUTE));
    const rows = outbox(london, "end_of_rental").filter(
      (x) => x.payload.order_id === o.orderId,
    );
    expect(rows).toHaveLength(1);
    // The helmet (an extra) and the bike back early are not listed.
    expect(listed(rows[0]!)).toEqual(o.rentalIds.slice(0, 3).sort());
    expect(rows[0]!.customer_id).toBe(customer);
  });

  it("overdue: one message per order per alert day for each recipient, listing the late bikes, never the extra or a bike given back", async () => {
    setShop(bangkok, "overdue_customer_days = '{1,3}'");
    const customer = await customerWith(bangkok, {
      email: "late@example.test",
    });
    const end = at("2035-06-20T03:00:00Z");
    const o = await outOrder(bangkok, 4, end, customer, { extra: true });
    markReturned(o.rentalIds[3]!);
    const late = plus(end, 60 * MINUTE);
    await queueDue(bangkok, plus(late, DAY));
    await queueDue(bangkok, plus(late, DAY + MINUTE));
    await queueDue(bangkok, plus(late, 3 * DAY));
    for (const kind of ["overdue_staff", "overdue_customer"]) {
      const rows = outbox(bangkok, kind).filter(
        (x) => x.payload.order_id === o.orderId,
      );
      expect(
        rows.map((x) => x.payload.days_overdue),
        kind,
      ).toEqual([1, 3]);
      for (const row of rows)
        expect(listed(row), kind).toEqual(o.rentalIds.slice(0, 3).sort());
    }
    setShop(bangkok, "overdue_customer_days = '{}'");
  });
});

describe("queue_due_messages: overdue alerts on the shop's days, in its own calendar (§3.6, §6.3)", () => {
  const staffDays = (tenant: TestTenant, orderId: string) =>
    outbox(tenant, "overdue_staff")
      .filter((x) => x.payload.order_id === orderId)
      .map((x) => x.payload.days_overdue);

  it("Europe/London, the March change: day 1 is 23 hours after the end plus the grace", async () => {
    // Ends Saturday 24 March 2035 at 10:00 (GMT); late from 11:00 (60
    // minutes' grace). The clocks go forward that night: day 1 is Sunday
    // at 11:00 BST, 10:00 UTC.
    const r = await outUntil(london, at("2035-03-24T10:00:00Z"), null);
    await queueDue(london, at("2035-03-25T09:59:59Z"));
    expect(staffDays(london, r.orderId)).toEqual([]);
    await queueDue(london, at("2035-03-25T10:00:00Z"));
    expect(staffDays(london, r.orderId)).toEqual([1]);
    const row = outbox(london, "overdue_staff").find(
      (x) => x.payload.order_id === r.orderId,
    )!;
    expect(row).toMatchObject({
      recipient: "shop",
      customer_id: null,
      status: "queued",
    });
    expect(new Date(row.due_at)).toEqual(at("2035-03-25T10:00:00Z"));
    expect(row.payload.overdue_at).toBe("2035-03-24T11:00:00.000000Z");
  });

  it("Europe/London, the October change: day 1 is 25 hours after", async () => {
    // Ends Saturday 27 October 2035 at 10:00 BST (09:00 UTC); late from
    // 11:00 BST. The clocks go back that night: day 1 is Sunday at 11:00
    // GMT, 11:00 UTC.
    const r = await outUntil(london, at("2035-10-27T09:00:00Z"), null);
    await queueDue(london, at("2035-10-28T10:59:59Z"));
    expect(staffDays(london, r.orderId)).toEqual([]);
    await queueDue(london, at("2035-10-28T11:00:00Z"));
    expect(staffDays(london, r.orderId)).toEqual([1]);
  });

  it("Asia/Bangkok: day 1 is 24 hours after; days 1, 3, 15 and 30; a run that finds several reached queues the latest; each once", async () => {
    const end = at("2035-03-24T03:00:00Z");
    const late = plus(end, 60 * MINUTE);
    const r = await outUntil(bangkok, end, null);
    await queueDue(bangkok, plus(late, DAY - 1000));
    expect(staffDays(bangkok, r.orderId)).toEqual([]);
    await queueDue(bangkok, plus(late, DAY));
    await queueDue(bangkok, plus(late, DAY));
    expect(staffDays(bangkok, r.orderId)).toEqual([1]);
    await queueDue(bangkok, plus(late, 3 * DAY));
    expect(staffDays(bangkok, r.orderId)).toEqual([1, 3]);
    // Days 15 and 30 reached together (the job was down): only 30.
    await queueDue(bangkok, plus(late, 31 * DAY));
    await queueDue(bangkok, plus(late, 32 * DAY));
    expect(staffDays(bangkok, r.orderId)).toEqual([1, 3, 30]);
  });

  it("the grace is respected: 120 minutes moves every alert by an hour", async () => {
    setShop(bangkok, "late_return_grace_minutes = 120");
    const end = at("2035-04-10T03:00:00Z");
    const r = await outUntil(bangkok, end, null);
    await queueDue(bangkok, plus(end, DAY + 119 * MINUTE));
    expect(staffDays(bangkok, r.orderId)).toEqual([]);
    await queueDue(bangkok, plus(end, DAY + 120 * MINUTE));
    expect(staffDays(bangkok, r.orderId)).toEqual([1]);
    setShop(bangkok, "late_return_grace_minutes = 60");
  });

  it("customer reminders follow their own list, off by default, and need an address", async () => {
    const customer = await customerWith(bangkok, { email: "c@example.test" });
    const end = at("2035-05-01T03:00:00Z");
    const r = await outUntil(bangkok, end, customer);
    await queueDue(bangkok, plus(end, 3 * DAY));
    expect(
      outbox(bangkok, "overdue_customer").filter(
        (x) => x.payload.order_id === r.orderId,
      ),
    ).toEqual([]);
    setShop(bangkok, "overdue_customer_days = '{2}'");
    await queueDue(bangkok, plus(end, 3 * DAY));
    const rows = outbox(bangkok, "overdue_customer").filter(
      (x) => x.payload.order_id === r.orderId,
    );
    expect(
      rows.map((x) => [x.recipient, x.customer_id, x.payload.days_overdue]),
    ).toEqual([["customer", customer, 2]]);
    setShop(bangkok, "overdue_customer_days = '{}'");
  });

  it("a rental returned is no longer late: nothing more is queued", async () => {
    const end = at("2035-05-10T03:00:00Z");
    const r = await outUntil(bangkok, end, null);
    await queueDue(bangkok, plus(end, DAY + 61 * MINUTE));
    expect(staffDays(bangkok, r.orderId)).toEqual([1]);
    sql(
      `update platform.reservations set state = 'returned' where rental_id = '${r.rentalIds[0]}';`,
    );
    await queueDue(bangkok, plus(end, 4 * DAY));
    expect(staffDays(bangkok, r.orderId)).toEqual([1]);
  });
});

// ------------------------------------------------------------ the Dashboard

describe("overdue_alerts: late rentals on the Dashboard (decision 28)", () => {
  type Alert = {
    rental_id: string;
    order_number: number;
    plate: string;
    days_late: number;
    alert_day: number | null;
    alert_queued: boolean;
  };
  const alerts = async (
    client: TestTenant["members"]["owner"]["db"],
    tenant: TestTenant,
    now: Date,
  ) => {
    const { data, error } = await client.rpc("overdue_alerts", {
      p_tenant_id: tenant.id,
      p_now: now.toISOString(),
    });
    if (error) throw new Error(`${error.code} ${error.message}`);
    return data as unknown as Alert[];
  };

  it("listed once late (past the grace), with whole days late in the shop's calendar and its alert; for everyone in the shop, no customer or money; never another shop", async () => {
    const end = at("2035-03-24T10:00:00Z");
    const r = await outUntil(
      london,
      end,
      await customerWith(london, { email: "d@example.test" }),
    );
    const mine = (list: Alert[]) =>
      list.filter((a) => a.rental_id === r.rentalIds[0]);
    // In the grace: not late yet.
    expect(
      mine(
        await alerts(london.members.staff.db, london, plus(end, 59 * MINUTE)),
      ),
    ).toEqual([]);
    expect(
      mine(
        await alerts(
          london.members.mechanic.db,
          london,
          plus(end, 61 * MINUTE),
        ),
      ),
    ).toEqual([
      expect.objectContaining({
        plate: r.plate,
        days_late: 0,
        alert_day: null,
        alert_queued: false,
      }),
    ]);
    // Day 1 across the March change (10:00 UTC on the 25th), before and
    // after the job has queued it.
    const day1 = at("2035-03-25T10:00:00Z");
    expect(
      mine(await alerts(london.members.driver.db, london, day1))[0],
    ).toMatchObject({
      days_late: 1,
      alert_day: 1,
      alert_queued: false,
    });
    await queueDue(london, day1);
    const shown = mine(await alerts(london.members.staff.db, london, day1))[0]!;
    expect(shown).toMatchObject({
      days_late: 1,
      alert_day: 1,
      alert_queued: true,
    });
    expect(Object.keys(shown).sort()).toEqual(
      [
        "alert_day",
        "alert_queued",
        "days_late",
        "ends_at",
        "order_id",
        "order_number",
        "overdue_at",
        "plate",
        "product_name",
        "rental_id",
        "timezone",
      ].sort(),
    );
    await expect(
      alerts(bangkok.members.owner.db, london, day1),
    ).rejects.toThrow(/42501/);
  });

  it("anon and other roles' callers have no way in: no execute for anon", () => {
    const grants = sql(`
      select has_function_privilege('anon', 'platform.overdue_alerts(uuid, timestamptz)', 'execute')
        || ' ' || has_function_privilege('authenticated', 'platform.overdue_alerts(uuid, timestamptz)', 'execute');`).out;
    expect(grants).toBe("false true");
    // A signed-in user of no shop.
    const denied = sqlAs(
      london.members.owner.id,
      `select platform.overdue_alerts('${bangkok.id}', now());`,
    );
    expect(denied.failed).toContain("not_allowed");
  });
});

describe("overdue_alerts stays cheap (review of PR 105)", () => {
  it("50 late rentals are read in under 500 ms (the best of three calls)", async () => {
    const end = at("2035-12-01T03:00:00Z");
    const o = await outOrder(bangkok, 50, end, null);
    const now = plus(end, 5 * DAY);
    const times: number[] = [];
    let mine = 0;
    for (let i = 0; i < 3; i++) {
      const started = Date.now();
      const { data, error } = await bangkok.members.owner.db.rpc(
        "overdue_alerts",
        { p_tenant_id: bangkok.id, p_now: now.toISOString() },
      );
      times.push(Date.now() - started);
      expect(error).toBeNull();
      const rows = data as unknown as {
        rental_id: string;
        days_late: number;
      }[];
      const ours = rows.filter((a) => o.rentalIds.includes(a.rental_id));
      mine = ours.length;
      // Late from 04:00 UTC on 1 December (the grace): 4 whole days at
      // 03:00 on the 6th.
      expect(new Set(ours.map((a) => a.days_late))).toEqual(new Set([4]));
    }
    expect(mine).toBe(50);
    expect(Math.min(...times), times.join(",")).toBeLessThan(500);
  }, 120_000);
});

describe("run again and again: each message once", () => {
  it("four runs at the same moment write each alert once (the true race is in order-jobs-races.test.ts)", async () => {
    const end = at("2035-07-01T03:00:00Z");
    const rentals = [];
    for (let i = 0; i < 3; i++)
      rentals.push(await outUntil(bangkok, end, null));
    const now = plus(end, DAY + 61 * MINUTE);
    // The shop's earlier rentals are late too by then; the second to fourth
    // runs add nothing at all.
    await queueDue(bangkok, now);
    for (let i = 0; i < 3; i++)
      expect(await queueDue(bangkok, now)).toEqual({
        ran: true,
        end_of_rental: 0,
        overdue_staff: 0,
        overdue_customer: 0,
      });
    for (const r of rentals)
      expect(
        outbox(bangkok, "overdue_staff").filter(
          (x) => x.payload.order_id === r.orderId,
        ),
      ).toHaveLength(1);
  });
});
