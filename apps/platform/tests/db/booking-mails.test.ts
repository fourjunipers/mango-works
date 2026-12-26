/**
 * The mails of a booking on the shop's page (migration
 * 20270101003910_platform_booking_emails): "Booked" to the customer and "New
 * online booking" to the shop by themselves, "Canceled" only when staff press
 * Send. The real doors and the real outbox, a fake provider: no message
 * leaves this machine. Every run is limited to this file's shop.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bookFromPage, choiceOf, readPage, timeOfWall, type PageDoors } from "@mango/booking/booking-page";
import { pageMoney } from "@/lib/booking-page-words";
import { sendDueMessages } from "@/lib/outbox/sender";
import { databaseOutboxStore } from "@/lib/outbox/store";
import { FakeTransport } from "@/lib/outbox/transport";
import { book, extra, forgetToday, newPhone, onlineBike, pageOn, SECRET, tenOClock, THAI, withBookingSecret, type Ask } from "./booking-page";
import { deleteCustomer } from "./customer-delete";
import { mergeInto, person } from "./customer-merge";
import { anonClient, createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type Db, type TestTenant } from "./helpers";
import { outbox, ts, type OutboxRow } from "./order-jobs";
import { asServer } from "./sales";
import { answer, cancel, order, service, type Answer } from "./order-status";
import { onlineHold } from "./payment-books";

vi.setConfig(GATE_TIMEOUTS);
withBookingSecret();

let shop: TestTenant;
let other: TestTenant;
let bike: { id: string; name: string };
let delivery: string;
let shopName: string;

const HOUR = 3_600_000;
const from = tenOClock(20);
const to = tenOClock(22);
/** "2027-01-20T10:00" at the shop, `days` from today. */
const wall = (days: number) => new Date(tenOClock(days).getTime() + 7 * HOUR).toISOString().slice(0, 16);
const later = (ms: number) => new Date(Date.now() + ms);

beforeAll(async () => {
  [shop, other] = await Promise.all([createTenant("booking-mails", THAI), createTenant("booking-mails-b", THAI)]);
  pageOn(shop);
  // As Settings › Pricing saves it: each bike's own deposit.
  sqlValue(`insert into platform.pricing_settings (tenant_id, currency, deposit_mode)
    values ('${shop.id}', 'THB', 'per_product')
    on conflict (tenant_id) do update set deposit_mode = excluded.deposit_mode;`);
  const made = await onlineBike(shop, 40);
  bike = { id: made.id, name: sqlValue(`select name from platform.products where id = '${made.id}';`) };
  shopName = sqlValue(`select name from platform.tenants where id = '${shop.id}';`);
  // Only an extra with the tick "Ask where to bring it" keeps the hotel.
  delivery = await extra(shop, bike.id, { where: true });
  sqlValue(`
    update platform.locations set email = 'shop@example.test', address = '1 Test Road',
      maps_url = 'https://maps.example/x', phone = '+6620000000', whatsapp = '+66800000000'
      where id = '${shop.locationId}';
    update platform.online_booking_settings set cancel_text = 'Write to us to cancel.'
      where tenant_id = '${shop.id}';`);
}, 120_000);
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
});
beforeEach(() => {
  forgetToday(shop);
  sqlValue(`delete from platform.notification_outbox where tenant_id = '${shop.id}';`);
});

/** A booking on the page: the order and its customer. */
async function booked(ask: Partial<Ask> = {}) {
  const done = await book(shop, { bike: bike.id, from, to, ...ask });
  expect(done).toMatchObject({ ok: true });
  const [id, customer] = sqlValue(
    `select id || ' ' || customer_id from platform.orders where tenant_id = '${shop.id}' and code = '${(done as { code: string }).code}';`,
  ).split(" ");
  return { id: id!, customer: customer!, code: (done as { code: string }).code };
}
/** Two bikes and a delivery through the page's own code, with the prices it showed. */
async function bookedOnPage() {
  const times = { from: wall(20), to: wall(22) };
  const deps = { secret: SECRET, doors: anonClient().schema("public") as unknown as PageDoors };
  const time = timeOfWall(times, THAI.timezone);
  const shown = choiceOf((await readPage(shop.slug, { time }, deps))!, time, { bike: bike.id, bikes: 2 }, new Date())!.sets.at(-1)!;
  const done = await bookFromPage(
    {
      shop: shop.slug,
      key: randomUUID(),
      times,
      bike: bike.id,
      bikes: 2,
      extras: [delivery],
      seen: shown.total,
      address: "10.1.2.3",
      customer: { name: "Anna Marker", phone: newPhone(), email: "anna@example.test", hotel: "Hotel Marker", language: "th" },
    },
    deps,
  );
  const code = done.ok ? done.code : JSON.stringify(done);
  const id = sqlValue(`select id from platform.orders where tenant_id = '${shop.id}' and code = '${code}';`);
  return { id, code, shown };
}
const run = async (now = later(1_000), fake = new FakeTransport()) => {
  const report = await sendDueMessages({
    config: { enabled: true, from: "Mango Works <sender@example.test>", environment: "test", site: "https://site.test" },
    store: databaseOutboxStore(),
    transport: fake,
    now: () => now,
    tenantId: shop.id,
  });
  return { report, sent: fake.sent, fake };
};
const ends = (rows: OutboxRow[]) => rows.map((x) => `${x.kind} ${x.status} ${x.last_error ?? "-"}`);
const press = async (id: string, db: Db = shop.members.staff.db, again?: boolean, tenant = shop) => {
  const { data, error } = await db.rpc("send_booking_canceled" as never, {
    p_tenant_id: tenant.id,
    p_order_id: id,
    ...(again === undefined ? {} : { p_again: again }),
  } as never);
  if (error) throw new Error(`${error.code} ${error.message}`);
  return data as unknown as Answer & { state?: string };
};
const standing = async (id: string, db: Db = shop.members.staff.db) => {
  const { data, error } = await db.rpc("booking_canceled_mail" as never, { p_tenant_id: shop.id, p_order_id: id } as never);
  if (error) throw new Error(`${error.code} ${error.message}`);
  return (data as { state: string } | null)?.state ?? null;
};
const cancelIt = (id: string) => answer(cancel(shop.members.staff.db, shop, id, "customer", "customer_request"));
/** The server alone restores an online order today. */
const restore = async (id: string) => {
  const { data, error } = await service.rpc("restore_order" as never, { p_tenant_id: shop.id, p_order_id: id } as never);
  expect(error).toBeNull();
  expect(data).toMatchObject({ ok: true });
};

describe("a booking on the page", () => {
  it("queues both mails with the booking, holding the order's id and the language alone", async () => {
    const { id, customer } = await booked({ customer: { language: "th" } });
    const rows = outbox(shop);
    expect(rows.map((x) => [x.kind, x.recipient, x.customer_id, x.dedupe_key])).toEqual([
      ["booking_confirmed", "customer", customer, `booking_confirmed:${id}`],
      ["booking_new", "shop", null, `booking_new:${id}`],
    ]);
    for (const row of rows) expect(row.payload).toEqual({ order_id: id, language: "th" });
  });

  it("sends each once: the customer's in the language booked in, the shop's with who, what and a link", async () => {
    const { id, code, shown } = await bookedOnPage();
    const money = (minor: string) => pageMoney(minor, "THB", "th");
    expect(Number(shown.deposit)).toBeGreaterThan(0);
    const { sent, report } = await run();
    expect(report).toMatchObject({ sent: 2, failed: 0, canceled: 0 });
    const [mine, shops] = [sent.find((e) => e.to[0] === "anna@example.test")!, sent.find((e) => e.to[0] === "shop@example.test")!];
    expect(mine.subject).toContain("จอง");
    expect(mine.from).toBe(`"${shopName}" <sender@example.test>`);
    expect(mine.replyTo).toBe("shop@example.test");
    for (const part of [code, `2 × ${bike.name}`, "10:00", "1 Test Road", "https://maps.example/x", "+6620000000", "https://wa.me/66800000000", "Write to us to cancel.", `: ${money(shown.total)}\n`, `: ${money(shown.deposit)}\n`, `: ${money(shown.bring)}\n`, "หนังสือเดินทาง"])
      expect(mine.text).toContain(part);
    for (const no of ["Marker", id, "/orders/"]) expect(mine.text + mine.html + mine.subject).not.toContain(no);
    for (const part of ["Anna Marker", "Hotel Marker", `2 × ${bike.name}`, `https://site.test/${shop.slug}/orders/${id}`])
      expect(shops.text).toContain(part);
    expect((await run(later(5 * 60_000))).sent).toEqual([]);
  });

  it("a repeat of a lost answer, and an order restored after its cancel, queue nothing more", async () => {
    const key = "5e0c4a8e-1111-4222-8333-444455556666";
    const same = { key, fingerprint: "ab".repeat(32), customer: { phone: newPhone() } };
    const { id } = await booked(same);
    await booked(same);
    await cancelIt(id);
    await restore(id);
    sqlValue(`update platform.orders set status = 'booked' where id = '${id}';`);
    expect(outbox(shop)).toHaveLength(2);
  });

  it("an outbox that refuses never stops the booking, and leaves neither mail", async () => {
    const guard = `booking_mails_${Date.now()}`;
    sqlValue(`
      create function platform_private.${guard}() returns trigger language plpgsql set search_path = '' as
        $f$ begin if new.tenant_id = '${shop.id}' and new.kind = 'booking_new' then raise exception 'full'; end if; return new; end $f$;
      create trigger ${guard} before insert on platform.notification_outbox for each row execute function platform_private.${guard}();`);
    try {
      const { id } = await booked();
      expect(sqlValue(`select status from platform.orders where id = '${id}';`)).toBe("booked");
      expect(outbox(shop)).toEqual([]);
    } finally {
      sqlValue(`drop trigger ${guard} on platform.notification_outbox; drop function platform_private.${guard}();`);
    }
  });

  it("an order made at the counter gets neither", async () => {
    await order(shop, [{ product: bike.id, from, to }]);
    expect(outbox(shop)).toEqual([]);
  });

  it("a held one gets them when it is confirmed, not before", async () => {
    const { id } = await booked();
    sqlValue(`delete from platform.notification_outbox where tenant_id = '${shop.id}';
      update platform.orders set hold_expires_at = now() + interval '1 hour', status = 'new' where id = '${id}';`);
    expect(outbox(shop)).toEqual([]);
    sqlValue(`update platform.orders set status = 'booked' where id = '${id}';`);
    expect(outbox(shop)).toHaveLength(2);
  });
});

describe("an address that sent an email back", () => {
  it("a passing one: the next 'Booked' goes there. A lasting one: none does, and the shop's goes on", async () => {
    const customer = { email: "comes-back@example.test" };
    const report = async (id: string, lasting: boolean) => {
      const row = sqlValue(`select id from platform.notification_outbox where dedupe_key = 'booking_confirmed:${id}';`);
      const { error } = await service.rpc("mail_came_back" as never, { p_id: Number(row), p_to: [customer.email], p_why: "returned", p_lasting: lasting } as never);
      expect(error).toBeNull();
    };
    const stands = (id: string) => ends(outbox(shop).filter((x) => x.payload.order_id === id));
    const first = await booked({ customer });
    await run();
    await report(first.id, false);
    const second = await booked({ customer });
    await run();
    expect(stands(second.id)).toEqual(["booking_confirmed sent -", "booking_new sent -"]);
    await report(second.id, true);
    const third = await booked({ customer });
    await run();
    expect(stands(third.id)).toEqual(["booking_confirmed cancelled address_returned", "booking_new sent -"]);
  });
});

describe("changed before the mail left", () => {
  it("canceled: neither goes", async () => {
    await cancelIt((await booked()).id);
    expect((await run()).sent).toEqual([]);
    expect(ends(outbox(shop))).toEqual([
      "booking_confirmed cancelled no_longer_true",
      "booking_new cancelled no_longer_true",
    ]);
  });

  it("canceled between the claim and the send: neither goes", async () => {
    const { id } = await booked();
    const store = databaseOutboxStore();
    const fake = new FakeTransport();
    await sendDueMessages({
      config: { enabled: true, from: "sender@example.test", environment: "test" },
      store: {
        ...store,
        claim: async (o) => {
          const claimed = await store.claim(o);
          await cancelIt(id);
          return claimed;
        },
      },
      transport: fake,
      now: () => later(1_000),
      tenantId: shop.id,
    });
    expect(fake.sent).toEqual([]);
  });

  it("moved to another time: the mail has the new one", async () => {
    const { id } = await booked();
    sqlValue(`update platform.rentals set starts_at = ${ts(tenOClock(20, "15:30"))} where order_id = '${id}';`);
    for (const mail of (await run()).sent) {
      expect(mail.text).toContain("15:30");
      expect(mail.text.match(/10:00/g)).toHaveLength(1);
    }
  });

  it("the customer merged into another: the one who has the booking now gets it", async () => {
    const { customer } = await booked({ customer: { email: "old@example.test" } });
    const kept = await person(shop, { email: "kept@example.test" });
    expect(await mergeInto(shop, kept, customer)).toMatchObject({ ok: true });
    const { sent } = await run();
    expect(sent.map((e) => e.to[0]).sort()).toEqual(["kept@example.test", "shop@example.test"]);
  });

  it("a day late, or after the pickup: not sent", async () => {
    await booked();
    expect((await run(later(25 * HOUR))).sent).toEqual([]);
    expect(ends(outbox(shop)).map((x) => x.split(" ")[1])).toEqual(["expired", "expired"]);
    const { id } = await booked();
    sqlValue(`update platform.rentals set starts_at = now() + interval '30 minutes' where order_id = '${id}';`);
    expect((await run(later(2 * HOUR))).sent).toEqual([]);
  });

  it("a deleted customer gets none, and the shop's mail forgets who it was", async () => {
    const { id, customer } = await booked({
      customer: { full_name: "Anna Marker", local_address: "Hotel Marker", phone: "+491719999999" },
    });
    expect((await run()).sent).toHaveLength(2);
    await cancelIt(id);
    expect(await press(id)).toMatchObject({ ok: true, state: "waiting" });
    expect(await deleteCustomer(shop, customer)).toMatchObject({ ok: true });
    const rest = sqlValue(`select string_agg(x::text, ' ') from platform.notification_outbox x where tenant_id = '${shop.id}';`);
    for (const no of ["Marker", "+491719999999"]) expect(rest).not.toContain(no);
    expect((await run(later(2_000))).sent).toEqual([]);
    expect(ends(outbox(shop, "booking_canceled"))).toEqual(["booking_canceled cancelled customer_deleted"]);
    expect(await standing(id)).toBeNull();
    expect(await press(id)).toMatchObject({ ok: false, reason: "nothing_to_send" });
  });
});

describe("the shop's mail and whose details it holds", () => {
  const marker = { full_name: "Anna Marker", local_address: "Hotel Marker", phone: "+491719999999" };
  const kept = () =>
    sqlValue(`select string_agg(x::text, ' ') from platform.notification_outbox x where tenant_id = '${shop.id}';`);

  it("holds only what it prints, and the customer's id", async () => {
    const { customer } = await booked({ customer: marker });
    await run();
    const facts = JSON.parse(sqlValue(`select tried_payload from platform.notification_outbox
      where tenant_id = '${shop.id}' and kind = 'booking_new';`));
    expect(Object.keys(facts).sort()).toEqual(
      ["bikes", "code", "currency", "customer", "extras", "language", "order_id", "order_number", "slug", "timezone", "total"],
    );
    expect(facts.customer).toEqual({ id: customer, name: "Anna Marker", phone: "+491719999999", hotel: "Hotel Marker" });
  });

  it("a payment after a first try in vain doesn't end the second", async () => {
    const { id } = await booked();
    const fake = new FakeTransport();
    fake.failures = 2;
    await run(later(1_000), fake);
    await asServer.pay(shop, id, 100, new Date().toISOString());
    expect((await run(later(HOUR), fake)).sent.map((e) => e.to[0])).toEqual(["shop@example.test"]);
  });

  it("the order was put on another customer since: the first one's delete erases it, the second one's order stays", async () => {
    const { id, customer } = await booked({ customer: marker });
    await run();
    const next = await person(shop, { full_name: "Next Person" });
    sqlValue(`update platform.orders set customer_id = '${next}' where id = '${id}';`);
    expect(kept()).toContain("Marker");
    expect(await deleteCustomer(shop, customer)).toMatchObject({ ok: true });
    for (const no of ["Marker", "+491719999999"]) expect(kept()).not.toContain(no);
  });

  it("merged since, and the order on somebody else: the kept one's delete erases it", async () => {
    const { id, customer } = await booked({ customer: marker });
    await run();
    const next = await person(shop, { full_name: "Next Person" });
    sqlValue(`update platform.orders set customer_id = '${next}' where id = '${id}';`);
    const keep = await person(shop, { full_name: "Kept Person" });
    await mergeInto(shop, keep, customer);
    expect(kept()).toContain("Marker");
    expect(await deleteCustomer(shop, keep)).toMatchObject({ ok: true });
    for (const no of ["Marker", "+491719999999"]) expect(kept()).not.toContain(no);
  });

  it("another customer's delete leaves it", async () => {
    await booked({ customer: marker });
    await run();
    await deleteCustomer(shop, await person(shop, { full_name: "Next Person" }));
    expect(kept()).toContain("Marker");
  });
});

describe("the sums at pickup", () => {
  const facts = (id: string) =>
    JSON.parse(sqlValue(`select platform_private.booking_mail_facts(m) from platform.notification_outbox m
      where m.dedupe_key = 'booking_confirmed:${id}';`)) as Record<string, string>;
  const now = () => new Date().toISOString();

  it("a part paid: what was paid, what is open, the deposit, and both together", async () => {
    const { id } = await bookedOnPage();
    const before = facts(id);
    expect(before).toMatchObject({ paid: "0", rental_open: before.total });
    expect(Number(before.deposit)).toBeGreaterThan(0);
    expect(Number(before.due)).toBe(Number(before.total) + Number(before.deposit));
    await asServer.pay(shop, id, 16_000, now());
    expect(facts(id)).toMatchObject({
      total: before.total,
      paid: "16000",
      rental_open: String(Number(before.total) - 16_000),
      deposit: before.deposit,
      due: String(Number(before.due) - 16_000),
    });
  });

  it("the deposit is the deposit rule's: held on a card once, it is not due again", async () => {
    const { id } = await bookedOnPage();
    const before = facts(id);
    const { payment_id } = await asServer.deposit(shop, id, "deposit_hold", Number(before.deposit), now(), { method: "card" });
    expect(facts(id)).toMatchObject({ deposit: "0", due: before.total });
    await asServer.deposit(shop, id, "deposit_release", Number(before.deposit), now(), { deposit_source_id: payment_id });
    expect(facts(id)).toMatchObject({ deposit: "0", due: before.total });
  });
});

describe("two runs at once", () => {
  it("the run after the booking and the timer's never send one email twice", async () => {
    await booked();
    await booked();
    const fake = new FakeTransport();
    fake.beforeSend = () => new Promise((done) => setTimeout(done, 150));
    const runs = await Promise.all([1, 2, 3].map(() => run(later(5_000), fake)));
    expect(runs.reduce((n, r) => n + r.report.sent, 0)).toBe(4);
    expect(fake.sent).toHaveLength(4);
    expect(fake.attempts).toBe(4);
    expect(fake.repeats).toBe(0);
    expect((await run(later(6_000), fake)).report.sent).toBe(0);
  });
});

describe("'Booked' that never reached the customer", () => {
  const failed = async (id: string, db: Db = shop.members.staff.db, since?: Date) => {
    const { data, error } = await db.rpc("booking_mail_failed", {
      p_tenant_id: shop.id,
      p_order_id: id,
      ...(since ? { p_since: since.toISOString() } : {}),
    });
    if (error) throw new Error(`${error.code} ${error.message}`);
    return data;
  };
  const row = (id: string, set: string) =>
    sqlValue(`update platform.notification_outbox set ${set} where dedupe_key = 'booking_confirmed:${id}';`);

  it("said once it is given up, to the team, and only while the pickup is ahead", async () => {
    const { id } = await booked();
    expect(await failed(id)).toBe(false);
    const fake = new FakeTransport();
    fake.failures = 99;
    await run(later(1_000), fake);
    // It will be tried again: nothing is lost yet.
    expect(await failed(id)).toBe(false);
    for (let hours = 1; hours <= 20; hours += 1) await run(later(hours * HOUR), fake);
    expect(outbox(shop, "booking_confirmed").map((x) => x.status)).toEqual(["failed"]);
    expect(await failed(id)).toBe(true);
    expect(await failed(id, other.members.staff.db)).toBe(false);
    expect(await failed(id, shop.members.mechanic.db)).toBe(false);
    await cancelIt(id);
    expect(await failed(id)).toBe(false);
  });

  it("changed or too old after a try in vain: said. Never tried, or sent: not", async () => {
    const changed = await booked();
    const fake = new FakeTransport();
    fake.failures = 2;
    await run(later(1_000), fake);
    await asServer.pay(shop, changed.id, 100, new Date().toISOString());
    await run(later(HOUR), fake);
    expect(ends(outbox(shop, "booking_confirmed"))).toEqual(["booking_confirmed cancelled facts_changed"]);
    expect(await failed(changed.id)).toBe(true);
    row(changed.id, "status = 'expired', last_error = null");
    expect(await failed(changed.id)).toBe(true);
    const old = await booked();
    await run(later(25 * HOUR));
    expect(outbox(shop, "booking_confirmed").map((x) => x.status)).toEqual(["expired", "expired"]);
    expect(await failed(old.id)).toBe(false);
    const sent = await booked();
    await run();
    expect(await failed(sent.id)).toBe(false);
  });

  it("never tried for 24 hours: said, but not of a booking from before the switch, nor without its moment", async () => {
    const { id } = await booked();
    const staff = shop.members.staff.db;
    const before = later(-HOUR);
    expect(await failed(id, staff, before)).toBe(false);
    // Nobody ran the sender: the row only waits.
    row(id, "stale_after = now() - interval '1 minute'");
    expect(await failed(id, staff, before)).toBe(true);
    expect(await failed(id, staff, later(HOUR))).toBe(false);
    expect(await failed(id)).toBe(false);
    // The sender came back and found it too old.
    await run();
    expect(ends(outbox(shop, "booking_confirmed"))[0]).toContain("expired");
    expect(await failed(id, staff, before)).toBe(true);
    expect(await failed(id, staff, later(HOUR))).toBe(false);
  });
});

describe("Canceled, on Send", () => {
  it("nothing goes by itself; Send queues one, however often it is pressed, and says where it stands", async () => {
    const { id, code } = await booked();
    expect(await standing(id)).toBeNull();
    await run();
    await cancelIt(id);
    expect(outbox(shop, "booking_canceled")).toEqual([]);
    expect(await standing(id)).toBe("offer");
    const pressed = await Promise.all([press(id), press(id, shop.members.owner.db)]);
    for (const one of pressed) expect(one).toMatchObject({ ok: true, state: "waiting" });
    expect(outbox(shop, "booking_canceled")).toHaveLength(1);
    const { sent } = await run(later(2_000));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toContain(code);
    expect(sent[0]!.text).toContain(bike.name);
    expect(sent[0]!.text).not.toContain("฿");
    expect(await standing(id)).toBe("sent");
    expect(await press(id)).toMatchObject({ ok: true, state: "sent" });
    expect(outbox(shop, "booking_canceled")).toHaveLength(1);
  });

  it("counts among the shop's 50 a day by hand, and is refused after them; 'Booked' is not", async () => {
    const { id, customer } = await booked();
    await cancelIt(id);
    sqlValue(`insert into platform.notification_outbox (tenant_id, customer_id, kind, recipient, dedupe_key, payload)
      select '${shop.id}', '${customer}', 'paper', 'customer', 'paper:filler-' || n, '{}' from generate_series(1, 50) n;
      update platform.notification_outbox set status = 'sent', sent_at = now(), held_reason = null
      where tenant_id = '${shop.id}' and kind = 'paper';`);
    expect(await press(id)).toEqual({ ok: false, reason: "too_many_today" });
    expect(outbox(shop).filter((x) => x.kind === "booking_canceled")).toEqual([]);
    const next = await booked();
    await run();
    expect(outbox(shop).filter((x) => x.payload.order_id === next.id).map((x) => x.status)).toEqual(["sent", "sent"]);
  });

  it("restored before it left: not sent; canceled again: offered again", async () => {
    const { id } = await booked();
    await cancelIt(id);
    await press(id);
    await restore(id);
    expect((await run()).sent.filter((e) => /cancel/i.test(e.subject))).toEqual([]);
    await cancelIt(id);
    expect(await standing(id)).toBe("offer");
    expect(await press(id)).toMatchObject({ ok: true, state: "waiting" });
    expect(outbox(shop, "booking_canceled")).toHaveLength(2);
  });

  it("one that may have arrived is sent again only when asked again", async () => {
    const { id } = await booked();
    await run();
    await cancelIt(id);
    await press(id);
    const fake = new FakeTransport();
    fake.failures = 1;
    await run(later(2_000), fake);
    sqlValue(`update platform.notification_outbox set status = 'failed', held_reason = null
      where tenant_id = '${shop.id}' and kind = 'booking_canceled';`);
    expect(await standing(id)).toBe("unclear");
    expect(await press(id)).toMatchObject({ ok: false, reason: "may_have_been_sent" });
    expect(await press(id, undefined, true)).toMatchObject({ ok: true, state: "waiting" });
  });

  it("is not offered for an order that was only held and never booked; once booked, it is", async () => {
    const { orderId: held } = await onlineHold(shop, 100_000, bike);
    await cancelIt(held);
    expect(sqlValue(`select status from platform.orders where id = '${held}';`)).toBe("canceled");
    expect(await standing(held)).toBeNull();
    expect(await press(held)).toMatchObject({ ok: false, reason: "nothing_to_send" });
    expect(outbox(shop)).toEqual([]);

    const { orderId: paid } = await onlineHold(shop, 100_000, bike);
    expect(await answer(service.rpc("confirm_order" as never, { p_tenant_id: shop.id, p_order_id: paid } as never) as never)).toMatchObject({ ok: true });
    await cancelIt(paid);
    expect(await standing(paid)).toBe("offer");
  });

  it("is for the team that may cancel, for an online booking that staff canceled, with an address", async () => {
    const { id, customer } = await booked();
    expect(await press(id)).toMatchObject({ ok: false, reason: "nothing_to_send" });
    await cancelIt(id);
    expect(await press(id, shop.members.mechanic.db)).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(await standing(id, shop.members.mechanic.db)).toBeNull();
    expect(await press(id, other.members.owner.db)).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(await press(id, other.members.owner.db, undefined, other)).toMatchObject({ ok: false, reason: "not_found" });
    sql(`update platform.customers set email = null where id = '${customer}';`);
    expect(await standing(id)).toBe("no_email");
    expect(await press(id)).toMatchObject({ ok: false, reason: "no_email" });

    const counter = await order(shop, [{ product: bike.id, from, to }]);
    await cancelIt(counter.orderId);
    expect(await press(counter.orderId)).toMatchObject({ ok: false, reason: "nothing_to_send" });
    expect(outbox(shop, "booking_canceled")).toEqual([]);
  });
});
