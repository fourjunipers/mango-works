/**
 * The email faults (migration 20270101003200_platform_outbox_faults;
 * mango-works-plans/documents-and-emails.md, section 11, part 3.1): an email
 * with yesterday's facts, an email to the wrong person, one email sent twice.
 *
 * Just before each send the sender asks start_outbox_send(id, attempt), and
 * only a yes sends. The real outbox, a fake provider: no message leaves this
 * machine. Every run is limited to one of this file's shops.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { sendDueMessages } from "@/lib/outbox/sender";
import { databaseOutboxStore } from "@/lib/outbox/store";
import { FakeTransport } from "@/lib/outbox/transport";
import type { OutboxStore } from "@/lib/outbox/types";
import { deleteCustomer } from "./customer-delete";
import { mergeInto, person } from "./customer-merge";
import {
  addModel,
  addPlace,
  addUnit,
  asOwner,
  BANGKOK_SHOP,
  service,
} from "./fleet-care";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { saveOrder } from "./order-edits";
import {
  archiveSettled,
  closeHolds,
  listed,
  markReturned,
  outbox,
  outOrder,
  outUntil,
  queueAndPress as queueDue,
  setShop,
  sweep,
  ts,
  type OutboxRow,
} from "./order-jobs";
import { answer } from "./order-status";
import { addStaffCharge, done, voidStaffCharge } from "./staff-charges";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let modelId: string;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);
/** 10:00 in Bangkok on that day. */
const at = (day: string) => new Date(`${day}T03:00:00Z`);

const CONFIG = {
  enabled: true,
  from: "Mango Works <sender@example.test>",
  environment: "test",
};

const send = (
  transport: FakeTransport,
  now: Date,
  store: OutboxStore = databaseOutboxStore(),
) =>
  sendDueMessages({
    config: CONFIG,
    store,
    transport,
    now: () => now,
    tenantId: shop.id,
  });

/** The database's store, with something done after a claim or before a finish. */
function storeWith(hooks: {
  claimed?: () => unknown;
  finishing?: () => unknown;
}): OutboxStore {
  const inner = databaseOutboxStore();
  return {
    claim: async (options) => {
      const answered = await inner.claim(options);
      await hooks.claimed?.();
      return answered;
    },
    start: (...args) => inner.start(...args),
    keep: (...args) => inner.keep(...args),
    finish: async (...args) => {
      await hooks.finishing?.();
      return inner.finish(...args);
    },
  };
}
/** A store whose first outcome is lost: the provider has the email, we don't know. */
const forgetful = () => {
  let lost = false;
  return storeWith({
    finishing: () => {
      if (lost) return;
      lost = true;
      throw new Error("connection reset");
    },
  });
};
async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    return await fn();
  } finally {
    quiet.mockRestore();
  }
}

const rows = (orderId: string, kind: string) =>
  outbox(shop, kind).filter((x) => x.payload.order_id === orderId);
/** "status why", in the order they were queued. */
const ends = (found: OutboxRow[]) =>
  found.map((x) => `${x.status} ${x.last_error ?? "-"}`);
const moveEnd = (rentalId: string, end: Date) =>
  asOwner(
    `update platform.rentals set ends_at = ${ts(end)} where id = '${rentalId}';`,
  );
const giveTo = async (orderId: string, customer: string) => {
  const saved = await answer(
    saveOrder(shop.members.staff.db, shop, orderId, { customer_id: customer }),
  );
  expect(saved.ok, JSON.stringify(saved)).toBe(true);
};

beforeAll(async () => {
  shop = await createTenant("outbox-faults", BANGKOK_SHOP);
  asOwner(
    `update platform.locations set email = 'shop@example.test' where id = '${shop.locationId}';`,
  );
  modelId = await addModel(shop);
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
});

// Each test sees its own messages only: what others left is put away, and
// their rentals are given back.
beforeEach(() => {
  setShop(shop, "overdue_alert_days = '{}', overdue_customer_days = '{}'");
  asOwner(`
    update platform.reservations set state = 'returned' where tenant_id = '${shop.id}' and state = 'out';
    update platform.notification_outbox set status = 'cancelled', held_reason = null, claimed_until = null
    where tenant_id = '${shop.id}' and status = 'queued';`);
});

describe("the booked end moved", () => {
  // 3 Aug 2035 is a Friday.
  const friday = at("2035-08-03");
  const sunday = at("2035-08-05");

  it("due Friday, extended to Sunday, to the customer: the waiting message is canceled, never sent; on Sunday the job writes a new one, and that one goes", async () => {
    const customer = await person(shop, {
      email: "fri@example.test",
      language: "en",
    });
    const out = await outUntil(shop, friday, customer);
    await queueDue(shop, plus(friday, MINUTE));
    moveEnd(out.rentalIds[0], sunday);
    const fake = new FakeTransport();
    const report = await send(fake, plus(friday, 2 * MINUTE));
    expect(report).toMatchObject({
      sent: 0,
      canceled: 1,
      expired: 0,
      failed: 0,
    });
    expect(fake.attempts).toBe(0);
    expect(ends(rows(out.orderId, "end_of_rental"))).toEqual([
      "cancelled no_longer_true",
    ]);

    await queueDue(shop, plus(sunday, MINUTE));
    expect(await send(fake, plus(sunday, 2 * MINUTE))).toMatchObject({
      sent: 1,
    });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.text).toContain("5 Aug 2035, 10:00");
    expect(fake.sent[0]!.text).not.toContain("3 Aug 2035");
  });

  it("the overdue emails, to the shop and to the customer: canceled the same way", async () => {
    setShop(
      shop,
      "overdue_alert_days = '{1}', overdue_customer_days = '{1}', end_of_rental_email = false",
    );
    try {
      const customer = await person(shop, { email: "late@example.test" });
      const out = await outUntil(shop, friday, customer);
      const saturday = plus(friday, DAY + 61 * MINUTE);
      await queueDue(shop, saturday);
      for (const kind of ["overdue_staff", "overdue_customer"])
        expect(ends(rows(out.orderId, kind)), kind).toEqual(["queued -"]);
      moveEnd(out.rentalIds[0], sunday);
      const fake = new FakeTransport();
      expect(await send(fake, plus(saturday, MINUTE))).toMatchObject({
        sent: 0,
        canceled: 2,
      });
      expect(fake.attempts).toBe(0);
      for (const kind of ["overdue_staff", "overdue_customer"])
        expect(ends(rows(out.orderId, kind)), kind).toEqual([
          "cancelled no_longer_true",
        ]);
    } finally {
      setShop(shop, "end_of_rental_email = true");
    }
  });

  it("extended after the run took the message, just before the send: start_outbox_send() says no", async () => {
    const out = await outUntil(
      shop,
      friday,
      await person(shop, { email: "just@example.test" }),
    );
    await queueDue(shop, plus(friday, MINUTE));
    const fake = new FakeTransport();
    const report = await send(
      fake,
      plus(friday, 2 * MINUTE),
      storeWith({ claimed: () => moveEnd(out.rentalIds[0], sunday) }),
    );
    expect(report).toMatchObject({ sent: 0, canceled: 1 });
    expect(fake.attempts).toBe(0);
    expect(ends(rows(out.orderId, "end_of_rental"))).toEqual([
      "cancelled no_longer_true",
    ]);
  });

  it("a pin: a bike moved to another place while it is out keeps its message, about the place it was booked at", async () => {
    const out = await outUntil(
      shop,
      friday,
      await person(shop, { email: "moved-bike@example.test" }),
    );
    await queueDue(shop, plus(friday, MINUTE));
    const other = await addPlace(shop, "Asia/Tokyo");
    asOwner(
      `update platform.reservations set location_id = '${other}' where rental_id = '${out.rentalIds[0]}';`,
    );
    const fake = new FakeTransport();
    expect(await send(fake, plus(friday, 2 * MINUTE))).toMatchObject({
      sent: 1,
    });
  });

  it("two bikes in one message, one of them extended: the email names only the one that is still due then", async () => {
    const customer = await person(shop, {
      email: "two@example.test",
      language: "en",
    });
    const out = await outOrder(shop, 2, friday, customer);
    await queueDue(shop, plus(friday, MINUTE));
    const [row] = rows(out.orderId, "end_of_rental");
    expect(listed(row!)).toEqual([...out.rentalIds].sort());
    moveEnd(out.rentalIds[0]!, sunday);
    const fake = new FakeTransport();
    expect(await send(fake, plus(friday, 2 * MINUTE))).toMatchObject({
      sent: 1,
    });
    const plateOf = (rental: string) =>
      sqlValue(`select u.plate from platform.unit_blocks b join platform.units u on u.id = b.unit_id
        join platform.reservations r on r.id = b.reservation_id where r.rental_id = '${rental}' limit 1;`);
    expect(fake.sent[0]!.text).toContain(plateOf(out.rentalIds[1]!));
    expect(fake.sent[0]!.text).not.toContain(plateOf(out.rentalIds[0]!));
    // What was sent is what the row says.
    expect(listed(rows(out.orderId, "end_of_rental")[0]!)).toEqual([
      out.rentalIds[1],
    ]);
  });

  it("two bikes of one order due at different times, both past: each email names only its own bike", async () => {
    const customer = await person(shop, { email: "apart@example.test" });
    const out = await outOrder(shop, 2, friday, customer);
    moveEnd(out.rentalIds[1]!, plus(friday, -HOUR));
    await queueDue(shop, plus(friday, MINUTE));
    const fake = new FakeTransport();
    expect(await send(fake, plus(friday, 2 * MINUTE))).toMatchObject({
      sent: 2,
    });
    expect(rows(out.orderId, "end_of_rental").map(listed).sort()).toEqual(
      out.rentalIds.map((id) => [id]).sort(),
    );
  });

  it("the claim itself ends a message whose end moved: it takes none of a run's 20 places", async () => {
    const out = await outUntil(
      shop,
      friday,
      await person(shop, { email: "place@example.test" }),
    );
    await queueDue(shop, plus(friday, MINUTE));
    moveEnd(out.rentalIds[0], sunday);
    expect(
      JSON.parse(
        sqlValue(
          `select platform.claim_outbox_messages(20, ${ts(plus(friday, 2 * MINUTE))}, 120, '${shop.id}');`,
        ),
      ),
    ).toEqual({ expired: 0, cancelled: 1, failed: 0, messages: [] });
  });

  it("two bikes, one extended between two tries: the first try's email is no longer true, so it isn't sent again", async () => {
    const out = await outOrder(
      shop,
      2,
      friday,
      await person(shop, { email: "twotry@example.test" }),
    );
    await queueDue(shop, plus(friday, MINUTE));
    const fake = new FakeTransport();
    fake.failures = 1;
    expect(await send(fake, plus(friday, 2 * MINUTE))).toMatchObject({
      retried: 1,
    });
    moveEnd(out.rentalIds[0]!, sunday);
    expect(await send(fake, plus(friday, 4 * MINUTE))).toMatchObject({
      sent: 0,
      canceled: 1,
    });
    expect(fake.attempts).toBe(1);
    expect(ends(rows(out.orderId, "end_of_rental"))).toEqual([
      "cancelled facts_changed",
    ]);
  });
});

// No message names an amount (lib/outbox/wording.ts): what is owed may change
// between two tries, and the email stays true.
// The charge below is ฿777: that amount as somebody would write it, or as the
// database keeps it (77700). Never three digits anywhere: an order's random id
// in the email's link, or a time's fraction, can hold 777 too.
const AMOUNT = /(?<![\w.-])(?:777(?:\.00)?|77,?700)(?![\w-])/;

describe("an extra charge typed by staff", () => {
  it("the search below finds the amount as it would be written, and not in an id or a time", () => {
    for (const written of ["฿777", "THB 777.00", "777 baht.", '"owed": 77700}', "77,700"])
      expect(written).toMatch(AMOUNT);
    for (const other of ["/orders/1777a0c2-0777-4777-8777-777123456777", "10:00:00.777+00", "10:00:00.777001"])
      expect(other).not.toMatch(AMOUNT);
  });

  it("added or removed between two tries: the same email goes, and no amount is in it or in its facts", async () => {
    const end = at("2035-08-06");
    const out = await outUntil(
      shop,
      end,
      await person(shop, { email: "extra@example.test", language: "en" }),
    );
    const staff = shop.members.staff.db;
    const unit = sqlValue(`select b.unit_id from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id
      where r.rental_id = '${out.rentalIds[0]}' limit 1;`);
    const charge = async () =>
      String(
        done(
          await addStaffCharge(staff, shop, {
            order_id: out.orderId,
            unit_id: unit,
            reason: "fuel",
            amount: 77_700,
          }),
        ).charge_id,
      );
    const removed = await charge();
    await queueDue(shop, plus(end, MINUTE));
    const fake = new FakeTransport();
    fake.failures = 1;
    expect(await send(fake, plus(end, 2 * MINUTE))).toMatchObject({
      retried: 1,
    });
    const kept = () =>
      sqlValue(
        `select words::text || tried_payload::text from platform.notification_outbox where id = ${rows(out.orderId, "end_of_rental")[0]!.id};`,
      );
    const first = kept();
    await charge();
    done(await voidStaffCharge(staff, shop, removed));
    expect(await send(fake, plus(end, 4 * MINUTE))).toMatchObject({
      sent: 1,
      canceled: 0,
    });
    expect(kept()).toBe(first);
    for (const text of [fake.sent[0]!.text, first]) {
      expect(text).not.toMatch(AMOUNT);
      expect(text).not.toMatch(/THB|฿/);
    }
    expect(first).not.toMatch(/amount|total/);
  });
});

describe("a return undone", () => {
  it("a pin: undone after its message expired: the message stays expired, the job writes no second one, nothing is sent", async () => {
    const end = at("2035-08-07");
    const out = await outUntil(
      shop,
      end,
      await person(shop, { email: "undone@example.test" }),
    );
    await queueDue(shop, plus(end, MINUTE));
    markReturned(out.rentalIds[0]);
    const fake = new FakeTransport();
    expect(await send(fake, plus(end, 2 * MINUTE))).toMatchObject({
      sent: 0,
      expired: 1,
    });
    asOwner(
      `update platform.reservations set state = 'out' where rental_id = '${out.rentalIds[0]}';`,
    );
    await queueDue(shop, plus(end, 3 * MINUTE));
    expect(await send(fake, plus(end, 4 * MINUTE))).toMatchObject({ sent: 0 });
    expect(ends(rows(out.orderId, "end_of_rental"))).toEqual(["expired -"]);
    expect(fake.attempts).toBe(0);
  });
});

describe("a vehicle sold, retired or lost, or a renewal renewed", () => {
  const today = at("2035-09-10");
  const run = async (now: Date) => {
    const { error } = await service.rpc("queue_renewal_notifications", {
      p_now: now.toISOString(),
    });
    expect(error).toBeNull();
  };
  async function renewal(expires_at: string, unit?: string) {
    const unit_id = unit ?? (await addUnit(shop, modelId));
    const { data, error } = await shop.members.owner.db.rpc("record_renewal", {
      p_tenant_id: shop.id,
      p_renewal: { unit_id, kind: "road_tax", expires_at },
    });
    if (error) throw error;
    return {
      id: (data as { id: string }).id,
      unit: unit_id,
      plate: sqlValue(
        `select plate from platform.units where id = '${unit_id}';`,
      ),
    };
  }
  const of = (id: string) =>
    outbox(shop).filter((x) => x.payload.renewal_id === id);
  const setUnit = (unit: string, status: string) =>
    asOwner(
      `update platform.units set status = '${status}' where id = '${unit}';`,
    );

  beforeEach(() => {
    asOwner(`delete from platform.unit_renewals where tenant_id = '${shop.id}';
      update platform.tenants set renewal_digest_day = null where id = '${shop.id}';`);
  });

  it.each(["sold", "retired", "lost"])(
    "%s after the reminder was queued: canceled, not sent, and the renewal job doesn't write it again",
    async (status) => {
      const r = await renewal("2035-09-20");
      await run(today);
      expect(ends(of(r.id))).toEqual(["queued -"]);
      setUnit(r.unit, status);
      const fake = new FakeTransport();
      expect(await send(fake, plus(today, MINUTE))).toMatchObject({
        sent: 0,
        canceled: 1,
      });
      await run(plus(today, HOUR));
      await send(fake, plus(today, HOUR + MINUTE));
      expect(ends(of(r.id))).toEqual(["cancelled no_longer_true"]);
      expect(fake.attempts).toBe(0);
    },
  );

  it("sold after the run took the message, just before the send: not sent", async () => {
    const r = await renewal("2035-09-20");
    await run(today);
    const fake = new FakeTransport();
    const report = await send(
      fake,
      plus(today, MINUTE),
      storeWith({ claimed: () => setUnit(r.unit, "sold") }),
    );
    expect(report).toMatchObject({ sent: 0, canceled: 1 });
    expect(fake.attempts).toBe(0);
  });

  it("renewed (a later renewal of the same kind recorded): the old reminder and the old 'expired' are canceled", async () => {
    const soon = await renewal("2035-09-20");
    const past = await renewal("2035-09-08");
    await run(today);
    expect(of(past.id)[0]!.kind).toBe("renewal_expired");
    await renewal("2036-09-20", soon.unit);
    await renewal("2036-09-08", past.unit);
    const fake = new FakeTransport();
    expect(await send(fake, plus(today, MINUTE))).toMatchObject({
      sent: 0,
      canceled: 2,
    });
    expect(fake.attempts).toBe(0);
  });

  it.each([
    ["renewal_reminder", "2035-09-20"],
    ["renewal_expired", "2035-09-08"],
  ])(
    "%s: the plate is corrected between two tries and the renewal job queues the message again: the first try's email, with the old plate, never goes; corrected back, it does",
    async (kind, expires_at) => {
      const plate = (unit: string, to: string) =>
        asOwner(
          `update platform.units set plate = '${to}' where id = '${unit}';`,
        );
      const r = await renewal(expires_at);
      const [wrong, right] = [`ABC-${kind}`, `ABD-${kind}`];
      plate(r.unit, wrong);
      await run(today);
      const fake = new FakeTransport();
      fake.failures = 1;
      expect(await send(fake, today)).toMatchObject({ retried: 1 });
      expect(of(r.id)[0]!.kind).toBe(kind);

      plate(r.unit, right);
      expect(await send(fake, plus(today, 5 * MINUTE))).toMatchObject({
        sent: 0,
        canceled: 1,
      });
      expect(ends(of(r.id))).toEqual(["cancelled facts_changed"]);

      for (const hour of [1, 2]) {
        await run(plus(today, hour * HOUR));
        expect(ends(of(r.id))).toEqual(["queued -"]);
        // The job wrote today's facts over the first try's.
        expect(of(r.id)[0]!.payload.plate).toBe(right);
        expect(
          await send(fake, plus(today, hour * HOUR + 5 * MINUTE)),
        ).toMatchObject({ sent: 0, canceled: 1 });
        expect(ends(of(r.id))).toEqual(["cancelled facts_changed"]);
      }
      expect(fake.attempts).toBe(1);

      plate(r.unit, wrong);
      await run(plus(today, 3 * HOUR));
      expect(
        await send(fake, plus(today, 3 * HOUR + 5 * MINUTE)),
      ).toMatchObject({ sent: 1 });
      expect(fake.sent[0]!.text).toContain(wrong);
    },
  );

  it("the month's list with one vehicle fewer between two tries: canceled, and not made again", async () => {
    setShop(shop, "renewal_reminder_days = '{}', renewal_digest_day = 5");
    asOwner(
      `delete from platform.notification_outbox where tenant_id = '${shop.id}' and kind = 'renewal_digest';`,
    );
    try {
      const sold = await renewal("2035-09-22");
      await renewal("2035-09-25");
      await run(today);
      const fake = new FakeTransport();
      fake.failures = 1;
      expect(await send(fake, today)).toMatchObject({ retried: 1 });
      setUnit(sold.unit, "sold");
      expect(await send(fake, plus(today, 5 * MINUTE))).toMatchObject({
        sent: 0,
        canceled: 1,
      });
      await run(plus(today, HOUR));
      await send(fake, plus(today, HOUR + MINUTE));
      expect(ends(outbox(shop, "renewal_digest"))).toEqual([
        "cancelled facts_changed",
      ]);
      expect(fake.attempts).toBe(1);
    } finally {
      asOwner(
        `delete from platform.notification_outbox where tenant_id = '${shop.id}' and kind = 'renewal_digest';`,
      );
      setShop(
        shop,
        "renewal_reminder_days = '{45,30,14,7}', renewal_digest_day = null",
      );
    }
  });

  it("the month's list is made again when it is sent: without the one sold, with the one recorded since; and canceled when nothing is left", async () => {
    setShop(shop, "renewal_reminder_days = '{}', renewal_digest_day = 5");
    try {
      const sold = await renewal("2035-09-22");
      const kept = await renewal("2035-09-25");
      await run(today);
      setUnit(sold.unit, "sold");
      const added = await renewal("2035-09-28");
      const fake = new FakeTransport();
      expect(await send(fake, plus(today, MINUTE))).toMatchObject({ sent: 1 });
      expect(fake.sent[0]!.text).toContain(kept.plate);
      expect(fake.sent[0]!.text).toContain(added.plate);
      expect(fake.sent[0]!.text).not.toContain(sold.plate);

      asOwner(
        `delete from platform.notification_outbox where tenant_id = '${shop.id}' and kind = 'renewal_digest';`,
      );
      await run(today);
      setUnit(kept.unit, "sold");
      setUnit(added.unit, "sold");
      expect(await send(fake, plus(today, 2 * MINUTE))).toMatchObject({
        sent: 0,
        canceled: 1,
      });
      expect(fake.sent).toHaveLength(1);
      expect(ends(outbox(shop, "renewal_digest"))).toEqual([
        "cancelled no_longer_true",
      ]);
    } finally {
      setShop(
        shop,
        "renewal_reminder_days = '{45,30,14,7}', renewal_digest_day = null",
      );
    }
  });
});

describe("the day sending is switched on, much may be waiting", () => {
  it("a claim with 2,000 waiting renewal reminders and 1,000 vehicles takes well under its 10 seconds", () => {
    const took = Number(
      sqlValue(`
        begin;
        select set_config('request.jwt.claims', '{"sub":"${shop.members.owner.id}","role":"authenticated"}', true);
        create temp table u on commit drop as select gen_random_uuid() as id, g from generate_series(1, 1000) g;
        insert into platform.units (id, tenant_id, product_id, location_id, plate)
        select u.id, '${shop.id}', '${modelId}', '${shop.locationId}', 'SPEED-' || g from u;
        create temp table r on commit drop as
        select gen_random_uuid() as id, u.id as unit_id, k.kind
        from u, (values ('road_tax'), ('compulsory_insurance')) k(kind);
        insert into platform.unit_renewals (id, tenant_id, unit_id, kind, expires_at)
        select r.id, '${shop.id}', unit_id, kind, date '2035-09-20' from r;
        insert into platform.notification_outbox (tenant_id, kind, dedupe_key, payload, due_at, stale_after)
        select '${shop.id}', 'renewal_reminder', platform_private.renewal_message_key(r.id, kind, date '2035-09-20', '14'),
          jsonb_build_object('renewal_id', r.id, 'unit_id', unit_id, 'renewal_kind', kind, 'expires_at', '2035-09-20', 'plate', null),
          '2035-09-06', '2035-09-21'
        from r;
        analyze platform.unit_renewals;
        create temp table t on commit drop as select clock_timestamp() as began;
        select 'claimed ' || jsonb_array_length(platform.claim_outbox_messages(20, '2035-09-10', 120, '${shop.id}') -> 'messages');
        select round(extract(epoch from clock_timestamp() - began) * 1000) from t;
        rollback;`)
        .split("\n")
        .filter((line) => /^\d+$/.test(line))
        .pop(),
    );
    expect(took).toBeGreaterThan(0);
    expect(took).toBeLessThan(3_000);
  });
});

describe("the right person", () => {
  const end = at("2035-08-10");
  const due = plus(end, 2 * MINUTE);
  const ready = async (fields: Record<string, unknown>) => {
    const customer = await person(shop, fields);
    const out = await outUntil(shop, end, customer);
    await queueDue(shop, plus(end, MINUTE));
    return { customer, orderId: out.orderId };
  };
  const only = (orderId: string) => {
    const found = rows(orderId, "end_of_rental");
    expect(found).toHaveLength(1);
    return found[0]!;
  };

  it("the order got another customer: the first try goes to the customer of now, in their language; the row names them", async () => {
    const { orderId } = await ready({
      email: "first@example.test",
      language: "en",
    });
    const now = await person(shop, {
      email: "now@example.test",
      language: "th",
    });
    await giveTo(orderId, now);
    const fake = new FakeTransport();
    expect(await send(fake, due)).toMatchObject({ sent: 1 });
    expect(fake.sent.map((e) => e.to)).toEqual([["now@example.test"]]);
    expect(fake.sent[0]!.subject).toContain("สิ้นสุดแล้ว");
    expect(only(orderId)).toMatchObject({ status: "sent", customer_id: now });
  });

  it("the order's customer changed between two tries: canceled, never re-addressed", async () => {
    const { orderId, customer } = await ready({ email: "try1@example.test" });
    const fake = new FakeTransport();
    fake.failures = 1;
    expect(await send(fake, due)).toMatchObject({ retried: 1 });
    await giveTo(orderId, await person(shop, { email: "try2@example.test" }));
    expect(await send(fake, plus(due, 2 * MINUTE))).toMatchObject({
      sent: 0,
      canceled: 1,
    });
    expect(fake.attempts).toBe(1);
    expect(only(orderId)).toMatchObject({
      status: "cancelled",
      last_error: "customer_changed",
      customer_id: customer,
    });
  });

  it("another customer with the same address, between two tries: canceled too", async () => {
    const { orderId } = await ready({ email: "same@example.test" });
    const fake = new FakeTransport();
    fake.failures = 1;
    await send(fake, due);
    await giveTo(orderId, await person(shop, { email: "same@example.test" }));
    expect(await send(fake, plus(due, 2 * MINUTE))).toMatchObject({
      sent: 0,
      canceled: 1,
    });
    expect(only(orderId).last_error).toBe("customer_changed");
  });

  it.each([
    ["changed", "update platform.customers set email = 'new@example.test'"],
    ["taken away", "update platform.customers set email = null"],
  ])(
    "the customer's address was %s between two tries: canceled, nothing sent to either",
    async (_, change) => {
      const { orderId, customer } = await ready({ email: "old@example.test" });
      const fake = new FakeTransport();
      fake.failures = 1;
      await send(fake, due);
      asOwner(`${change} where id = '${customer}';`);
      expect(await send(fake, plus(due, 2 * MINUTE))).toMatchObject({
        sent: 0,
        canceled: 1,
      });
      expect(fake.attempts).toBe(1);
      expect(only(orderId)).toMatchObject({
        status: "cancelled",
        last_error: "address_changed",
      });
    },
  );

  it("the shop's address changed between two tries of an email to the shop: canceled", async () => {
    setShop(shop, "overdue_alert_days = '{1}'");
    const out = await outUntil(shop, end, null);
    const late = plus(end, DAY + 61 * MINUTE);
    await queueDue(shop, late);
    const fake = new FakeTransport();
    fake.failures = 1;
    expect(await send(fake, late)).toMatchObject({ retried: 1 });
    const address = (email: string) =>
      asOwner(
        `update platform.locations set email = '${email}' where id = '${shop.locationId}';`,
      );
    address("moved@example.test");
    try {
      expect(await send(fake, plus(late, 2 * MINUTE))).toMatchObject({
        sent: 0,
        canceled: 1,
      });
      expect(fake.attempts).toBe(1);
      expect(ends(rows(out.orderId, "overdue_staff"))).toEqual([
        "cancelled address_changed",
      ]);
    } finally {
      address("shop@example.test");
    }
  });

  it("a shop without an address for its place: an owner leaves between two tries of an email to the owners and managers: canceled, sent to nobody", async () => {
    setShop(shop, "overdue_alert_days = '{1}'");
    const leaving = shop.members.manager.id;
    asOwner(`update platform.locations set email = null where id = '${shop.locationId}';
      update platform.memberships set role = 'owner' where tenant_id = '${shop.id}' and user_id = '${leaving}';`);
    try {
      const out = await outUntil(shop, end, null);
      const late = plus(end, DAY + 61 * MINUTE);
      await queueDue(shop, late);
      const fake = new FakeTransport();
      const to: string[][] = [];
      fake.beforeSend = async (email) => {
        to.push(email.to);
        throw new Error("fake transport: provider unavailable");
      };
      expect(await send(fake, late)).toMatchObject({ retried: 1 });
      expect(to).toHaveLength(1);
      expect(to[0]!.length).toBeGreaterThanOrEqual(2);
      asOwner(
        `delete from platform.memberships where tenant_id = '${shop.id}' and user_id = '${leaving}';`,
      );
      expect(await send(fake, plus(late, 2 * MINUTE))).toMatchObject({
        sent: 0,
        canceled: 1,
      });
      expect(to).toHaveLength(1);
      expect(ends(rows(out.orderId, "overdue_staff"))).toEqual([
        "cancelled address_changed",
      ]);
    } finally {
      asOwner(`insert into platform.memberships (tenant_id, user_id, role) values ('${shop.id}', '${leaving}', 'manager')
          on conflict (tenant_id, user_id) do update set role = 'manager';
        update platform.locations set email = 'shop@example.test' where id = '${shop.locationId}';`);
    }
  });

  it.each([
    ["before the first try: ended with them", false],
    ["between two tries: ended with them", true],
  ])(
    "the customer is deleted %s; their address is nowhere in the row",
    async (_, tried) => {
      const address = `deleted-${tried}@example.test`;
      const { orderId, customer } = await ready({ email: address });
      const fake = new FakeTransport();
      if (tried) {
        fake.failures = 1;
        expect(await send(fake, due)).toMatchObject({ retried: 1 });
      }
      // Only a customer with nothing out can be deleted; the return is undone after.
      const rental = sqlValue(
        `select id from platform.rentals where order_id = '${orderId}';`,
      );
      markReturned(rental);
      expect(
        await deleteCustomer(shop, customer, { acknowledge_money: true }),
      ).toMatchObject({ ok: true });
      asOwner(
        `update platform.reservations set state = 'out' where rental_id = '${rental}';`,
      );
      // The delete ended it (20270101004070): the sender finds nothing to try.
      expect(await send(fake, plus(due, 5 * MINUTE))).toMatchObject({
        sent: 0,
        canceled: 0,
        failed: 0,
      });
      expect(fake.attempts).toBe(tried ? 1 : 0);
      expect(only(orderId)).toMatchObject({
        status: "cancelled",
        last_error: "customer_deleted",
      });
      const whole = sqlValue(
        `select to_jsonb(x) from platform.notification_outbox x where id = ${only(orderId).id};`,
      );
      expect(whole).not.toContain(address);
      // What stays until part 1.3 erases it: the email's words and the facts. The
      // address's fingerprint goes with the customer.
      const kept = JSON.parse(whole) as Record<string, unknown>;
      expect([kept.words !== null, kept.first_tried_at !== null]).toEqual([
        tried,
        tried,
      ]);
      // Never started: not even that.
      if (!tried)
        return expect([kept.tried_address, kept.tried_payload]).toEqual([null, null]);
      expect(kept.tried_address).toBeNull();
      expect(kept.tried_payload).toMatchObject({ order_id: orderId });
    },
  );

  it("a pin: the renewal job queues a canceled reminder again, but its retry stays what it was: never to the new address, and after 23 hours never again", async () => {
    asOwner(
      `delete from platform.unit_renewals where tenant_id = '${shop.id}';`,
    );
    const { data, error } = await shop.members.owner.db.rpc("record_renewal", {
      p_tenant_id: shop.id,
      p_renewal: {
        unit_id: await addUnit(shop, modelId),
        kind: "road_tax",
        expires_at: "2035-08-20",
      },
    });
    if (error) throw error;
    const job = async (now: Date) =>
      expect(
        (
          await service.rpc("queue_renewal_notifications", {
            p_now: now.toISOString(),
          })
        ).error,
      ).toBeNull();
    const mine = () =>
      ends(
        outbox(shop).filter(
          (x) => x.payload.renewal_id === (data as { id: string }).id,
        ),
      );
    const today = at("2035-08-10");
    await job(today);
    const fake = new FakeTransport();
    fake.failures = 1;
    expect(await send(fake, today)).toMatchObject({ retried: 1 });
    asOwner(
      `update platform.locations set email = 'moved@example.test' where id = '${shop.locationId}';`,
    );
    try {
      for (const hour of [1, 2]) {
        const now = plus(today, hour * HOUR);
        await job(now);
        expect(await send(fake, now)).toMatchObject({ sent: 0, canceled: 1 });
        expect(mine()).toEqual(["cancelled address_changed"]);
      }
      await job(plus(today, 23 * HOUR));
      await send(fake, plus(today, 23 * HOUR));
      expect(mine()).toEqual(["failed may_have_been_sent"]);
      await job(plus(today, 24 * HOUR));
      await send(fake, plus(today, 24 * HOUR));
      expect(mine()).toEqual(["failed may_have_been_sent"]);
      expect(fake.attempts).toBe(1);
    } finally {
      asOwner(
        `update platform.locations set email = 'shop@example.test' where id = '${shop.locationId}';`,
      );
    }
  });

  it("merged before the first try: to the kept customer", async () => {
    const { orderId, customer } = await ready({ email: "merged@example.test" });
    const keep = await person(shop, { email: "kept@example.test" });
    expect(
      (await mergeInto(shop, keep, customer, { accept_lost: true })).ok,
    ).toBe(true);
    const fake = new FakeTransport();
    expect(await send(fake, due)).toMatchObject({ sent: 1 });
    expect(fake.sent.map((e) => e.to)).toEqual([["kept@example.test"]]);
    expect(only(orderId).customer_id).toBe(keep);
  });

  it("a message that still names the emptied customer (queued while the merge ran): to the kept one, found through merged_into_id", async () => {
    const { orderId, customer } = await ready({
      email: "emptied@example.test",
    });
    const keep = await person(shop, {});
    expect((await mergeInto(shop, keep, customer)).ok).toBe(true);
    // As the queue leaves it when it waited for the merge.
    asOwner(
      `update platform.notification_outbox set customer_id = '${customer}' where id = ${only(orderId).id};`,
    );
    const fake = new FakeTransport();
    expect(await send(fake, due)).toMatchObject({ sent: 1, failed: 0 });
    expect(fake.sent.map((e) => e.to)).toEqual([["emptied@example.test"]]);
    expect(only(orderId).customer_id).toBe(keep);
  });

  it("merged between two tries, the address the same: the same email again; another address: canceled", async () => {
    const same = await ready({ email: "stay@example.test" });
    const fake = new FakeTransport();
    fake.failures = 1;
    await send(fake, due);
    // The kept customer had no address: the merge gives them this one.
    expect(
      (await mergeInto(shop, await person(shop, {}), same.customer)).ok,
    ).toBe(true);
    expect(await send(fake, plus(due, 2 * MINUTE))).toMatchObject({ sent: 1 });
    expect(fake.sent.map((e) => e.to)).toEqual([["stay@example.test"]]);

    const other = await ready({ email: "gone@example.test" });
    fake.failures = 1;
    await send(fake, due);
    const keep = await person(shop, { email: "else@example.test" });
    expect(
      (await mergeInto(shop, keep, other.customer, { accept_lost: true })).ok,
    ).toBe(true);
    expect(await send(fake, plus(due, 2 * MINUTE))).toMatchObject({
      sent: 0,
      canceled: 1,
    });
    expect(only(other.orderId).last_error).toBe("address_changed");
    expect(fake.sent).toHaveLength(1);
  });

  it.each([
    ["the address the same: the same email again", "twice@example.test", true],
    ["another address: canceled", "third@example.test", false],
  ])(
    "merged twice between two tries, %s",
    async (_, lastEmail, goes) => {
      const { orderId, customer } = await ready({
        email: "twice@example.test",
      });
      const fake = new FakeTransport();
      fake.failures = 1;
      expect(await send(fake, due)).toMatchObject({ retried: 1 });
      const middle = await person(shop, {});
      const last = await person(shop, { email: lastEmail });
      for (const [keep, from] of [
        [middle, customer],
        [last, middle],
      ] as const)
        expect(
          (await mergeInto(shop, keep, from, { accept_lost: true })).ok,
        ).toBe(true);
      expect(await send(fake, plus(due, 2 * MINUTE))).toMatchObject(
        goes ? { sent: 1, canceled: 0 } : { sent: 0, canceled: 1 },
      );
      expect(fake.sent.map((e) => e.to)).toEqual(
        goes ? [["twice@example.test"]] : [],
      );
      expect(only(orderId)).toMatchObject(
        goes
          ? { status: "sent", customer_id: last }
          : { status: "cancelled", last_error: "address_changed" },
      );
    },
  );

  it("a retry sends exactly the first try's words, whatever changed since: the language, the shop's name, its address for replies", async () => {
    const { customer } = await ready({
      email: "words@example.test",
      language: "en",
    });
    const fake = new FakeTransport();
    const store = forgetful();
    await quietly(() => send(fake, due, store));
    expect(fake.sent).toHaveLength(1);
    asOwner(
      `update platform.customers set language = 'th' where id = '${customer}';`,
    );
    const name = sqlValue(
      `select name from platform.tenants where id = '${shop.id}';`,
    );
    asOwner(`update platform.tenants set name = 'Another name' where id = '${shop.id}';
      update platform.locations set email = 'reply@example.test' where id = '${shop.locationId}';`);
    try {
      expect(await send(fake, plus(due, 10 * MINUTE), store)).toMatchObject({
        sent: 1,
      });
    } finally {
      asOwner(`update platform.tenants set name = '${name}' where id = '${shop.id}';
        update platform.locations set email = 'shop@example.test' where id = '${shop.locationId}';`);
    }
    // The provider was given the same body under the same key.
    expect([fake.sent.length, fake.repeats, fake.conflicts]).toEqual([1, 1, 0]);
  });
});

describe("one email, never two", () => {
  const end = at("2035-08-17");
  const due = plus(end, 2 * MINUTE);
  /** An overdue email to the shop: worth sending until 24 hours after it fell due. */
  const ready = async () => {
    const out = await outUntil(
      shop,
      end,
      await person(shop, { email: "once@example.test" }),
    );
    await queueDue(shop, plus(end, MINUTE));
    return rows(out.orderId, "end_of_rental")[0]!;
  };
  const start = (id: number, attempt: number, now: Date) =>
    JSON.parse(
      sqlValue(
        `select platform.start_outbox_send(${id}, ${attempt}, ${ts(now)});`,
      ),
    ) as { ok: boolean; reason?: string; message?: { try: number } };
  const claim = (now: Date) =>
    JSON.parse(
      sqlValue(
        `select platform.claim_outbox_messages(20, ${ts(now)}, 120, '${shop.id}');`,
      ),
    ) as { messages: { id: number; attempt: number }[] };
  const whole = (id: number) =>
    sqlValue(
      `select to_jsonb(x) from platform.notification_outbox x where id = ${id};`,
    );

  it("only the run that holds the message may start: another attempt, a lease that is over, a message not claimed, one that is gone; nothing is written", async () => {
    const row = await ready();
    const no = { ok: false, reason: "stale_claim" };
    expect(start(row.id, 0, due)).toEqual(no);
    const [mine] = claim(due).messages;
    const before = whole(row.id);
    expect(start(row.id, mine!.attempt + 1, due)).toEqual(no);
    expect(start(row.id, mine!.attempt - 1, due)).toEqual(no);
    expect(start(row.id, mine!.attempt, plus(due, 120_000))).toEqual(no);
    expect(start(999_999_999, 1, due)).toEqual(no);
    expect(whole(row.id)).toBe(before);
    expect(start(row.id, mine!.attempt, plus(due, 119_000))).toMatchObject({
      ok: true,
    });
  });

  it("a run that stood still until its lease was over, and another took the message: one email, and the first never reaches the provider", async () => {
    const row = await ready();
    const fake = new FakeTransport();
    let second: Awaited<ReturnType<typeof send>> | undefined;
    const first = await send(
      fake,
      due,
      storeWith({
        claimed: async () => {
          second ??= await send(fake, plus(due, 10 * MINUTE));
        },
      }),
    );
    expect(second).toMatchObject({ sent: 1 });
    expect(first).toMatchObject({ sent: 0, left: 1 });
    expect([fake.attempts, fake.sent.length]).toEqual([1, 1]);
    expect(rows(String(row.payload.order_id), "end_of_rental")[0]!.status).toBe(
      "sent",
    );
  });

  it.each([
    [
      "22 h 59 min after the first try: once more, under the same key",
      23 * HOUR - MINUTE,
      "sent",
    ],
    [
      "23 hours after it: never again, 'may have been sent'",
      23 * HOUR,
      "failed",
    ],
  ])(
    "the provider may have it and we don't know: %s",
    async (_, later, status) => {
      const row = await ready();
      const fake = new FakeTransport();
      await quietly(() => send(fake, due, forgetful()));
      expect(fake.attempts).toBe(1);
      const report = await send(fake, plus(due, later));
      const again = rows(String(row.payload.order_id), "end_of_rental")[0]!;
      expect(again.status).toBe(status);
      if (status === "failed") {
        expect(report).toMatchObject({ sent: 0, failed: 1 });
        expect(again.last_error).toBe("may_have_been_sent");
        expect(fake.attempts).toBe(1);
      } else {
        expect(report).toMatchObject({ sent: 1 });
        expect([fake.attempts, fake.repeats]).toEqual([2, 1]);
      }
      expect(fake.sent).toHaveLength(1);
    },
  );

  it("a message claimed five times without a try still has all its tries", async () => {
    const row = await ready();
    for (let i = 0; i < 6; i++) claim(plus(due, i * 3 * MINUTE));
    const fake = new FakeTransport();
    fake.failures = 1;
    expect(await send(fake, plus(due, 30 * MINUTE))).toMatchObject({
      retried: 1,
      failed: 0,
    });
    const again = rows(String(row.payload.order_id), "end_of_rental")[0]!;
    expect(again).toMatchObject({ status: "queued", attempts: 7 });
    expect(new Date(again.next_attempt_at!)).toEqual(plus(due, 31 * MINUTE));
  });

  it("four times a yes, then the time ran out before the words were kept: all five real tries are left, and each start names the try that is about to happen", async () => {
    const row = await ready();
    const numbers: number[] = [];
    const store = databaseOutboxStore();
    const noting: OutboxStore = {
      claim: (o) => store.claim(o),
      start: async (...args) => {
        const answered = await store.start(...args);
        if (answered.ok) numbers.push(answered.message.try);
        return answered;
      },
      keep: (...args) => store.keep(...args),
      finish: (...args) => store.finish(...args),
    };
    for (let i = 0; i < 4; i++) {
      const now = plus(due, i * 3 * MINUTE);
      const [mine] = claim(now).messages;
      expect(start(row.id, mine!.attempt, now).message!.try).toBe(1);
    }
    const fake = new FakeTransport();
    fake.failures = 5;
    const became: string[] = [];
    let now = plus(due, 15 * MINUTE);
    for (const wait of [2, 6, 31, 121, 0]) {
      const report = await send(fake, now, noting);
      became.push(
        report.retried ? "retried" : report.failed ? "failed" : "nothing",
      );
      now = plus(now, wait * MINUTE);
    }
    expect(became).toEqual([
      "retried",
      "retried",
      "retried",
      "retried",
      "failed",
    ]);
    expect(numbers).toEqual([1, 2, 3, 4, 5]);
    expect(fake.attempts).toBe(5);
  });

  it("the provider knows our key with other words: nobody knows what was sent, so it ends as failed with that reason, never as sent, and isn't tried again", async () => {
    const row = await ready();
    const fake = new FakeTransport();
    await fake.send(
      {
        from: CONFIG.from,
        to: ["somebody@example.test"],
        subject: "Other words",
        text: "Other words",
        html: "<p>Other words</p>",
        idempotencyKey: `outbox-test-${row.id}`,
      },
      { timeoutMs: 8_000 },
    );
    expect(await send(fake, due)).toMatchObject({
      sent: 0,
      failed: 1,
      retried: 0,
    });
    expect(ends(rows(String(row.payload.order_id), "end_of_rental"))).toEqual([
      "failed key_used_with_other_words",
    ]);
    await send(fake, plus(due, HOUR));
    expect([fake.sent.length, fake.attempts]).toEqual([1, 2]);
  });

  it("the database keeps no words without the facts they were made from", async () => {
    const row = await ready();
    await send(new FakeTransport(), due);
    expect(
      sql(
        `update platform.notification_outbox set tried_payload = null where id = ${row.id};`,
      ).failed,
    ).toContain("notification_outbox_words_check");
  });

  it("the new calls are the server's only", () => {
    expect(
      sqlValue(`
        select string_agg(r || ':' || has_function_privilege(r, f, 'execute'), ' ' order by f, r)
        from unnest(array['anon', 'authenticated', 'service_role']) r,
          unnest(array['platform.start_outbox_send(bigint, integer, timestamptz)',
            'platform.keep_outbox_words(bigint, integer, jsonb, timestamptz)']) f;`),
    ).toBe(
      "anon:false authenticated:false service_role:true anon:false authenticated:false service_role:true",
    );
  });
});

describe("skipped: a message no job queues again", () => {
  it("every kind of it stays skipped after every job and the sender, the renewal job above all", async () => {
    setShop(
      shop,
      "overdue_alert_days = '{1}', overdue_customer_days = '{1}', renewal_reminder_days = '{30}', renewal_digest_day = 1",
    );
    asOwner(`delete from platform.unit_renewals where tenant_id = '${shop.id}';
      delete from platform.notification_outbox where tenant_id = '${shop.id}';`);
    const end = at("2035-10-05");
    const customer = await person(shop, { email: "skip@example.test" });
    await outUntil(shop, end, customer);
    for (const expires_at of ["2035-10-20", "2035-10-03"]) {
      const { error } = await shop.members.owner.db.rpc("record_renewal", {
        p_tenant_id: shop.id,
        p_renewal: {
          unit_id: await addUnit(shop, modelId),
          kind: "road_tax",
          expires_at,
        },
      });
      expect(error).toBeNull();
    }
    const now = plus(end, DAY + 61 * MINUTE);
    const jobs = async (when: Date) => {
      const { error } = await service.rpc("queue_renewal_notifications", {
        p_now: when.toISOString(),
      });
      expect(error).toBeNull();
      expect((await queueDue(shop, when)).ran).toBe(true);
      sweep(shop);
      closeHolds(shop);
      archiveSettled(shop, when);
    };
    await jobs(plus(end, MINUTE));
    await jobs(now);
    const kinds = () =>
      outbox(shop)
        .map((x) => x.kind)
        .sort();
    expect(kinds()).toEqual([
      "end_of_rental",
      "overdue_customer",
      "overdue_staff",
      "renewal_digest",
      "renewal_expired",
      "renewal_reminder",
    ]);
    asOwner(
      `update platform.notification_outbox set status = 'skipped', held_reason = null where tenant_id = '${shop.id}';`,
    );
    const picture = () =>
      sql(
        `select x::text from platform.notification_outbox x where tenant_id = '${shop.id}' order by id;`,
      ).out;
    const before = picture();

    const fake = new FakeTransport();
    for (const later of [MINUTE, HOUR, 3 * HOUR]) {
      await jobs(plus(now, later));
      await send(fake, plus(now, later + MINUTE));
    }
    expect(picture()).toBe(before);
    expect(fake.attempts).toBe(0);

    // Nor does a merge of its customer, or a correction and back of a renewal.
    expect((await mergeInto(shop, await person(shop, {}), customer)).ok).toBe(
      true,
    );
    asOwner(
      `update platform.unit_renewals set expires_at = expires_at + 1 where tenant_id = '${shop.id}';`,
    );
    asOwner(
      `update platform.unit_renewals set expires_at = expires_at - 1 where tenant_id = '${shop.id}';`,
    );
    await jobs(plus(now, 4 * HOUR));
    await send(fake, plus(now, 5 * HOUR));
    expect(outbox(shop).map((x) => x.status)).toEqual(Array(6).fill("skipped"));
    expect(fake.attempts).toBe(0);
  });
});
