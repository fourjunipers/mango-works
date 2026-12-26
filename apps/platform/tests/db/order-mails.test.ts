/**
 * Papers by email, late rentals on Send, the messages of an order, and what
 * the provider reports (migration 20270101004070; documents-and-emails.md
 * §11, part 3.2). Nothing leaves this machine: the only transport here is
 * FakeTransport. Every person, address and number is made up.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseAttachments } from "@/lib/outbox/attachments";
import { sendDueMessages } from "@/lib/outbox/sender";
import { databaseOutboxStore } from "@/lib/outbox/store";
import { FakeTransport } from "@/lib/outbox/transport";
import type { OutboxStore } from "@/lib/outbox/types";
import type { LateMail, MailOffer, OrderMails } from "@/lib/order-mail";
import { signedByLink, withAgreementSecret, withdrawAs } from "./agreement-links";
import { full, save } from "./agreement-terms";
import { deleteCustomer, giveOrder } from "./customer-delete";
import { answered, holdAfter, holdRow, mergeInto, person, waits } from "./customer-merge";
import {
  anonClient, createTenant, type Db, deleteTenant, GATE_TEST_TIMEOUT, serviceClient, sql, sqlValue, type TestTenant,
} from "./helpers";
import { addCharge, makeOrder } from "./ledger";
import { outUntil, queueDue, setShop, ts } from "./order-jobs";
import { between, minutes } from "./order-status";
import { BANGKOK, papers, reissue, saveBuyer, COMPANY, switchOn } from "./papers";
import { booked, rpc, signNow, th } from "./signed-agreements";
import { pay } from "./staff-charges";

withAgreementSecret();
let shop: TestTenant;
let other: TestTenant;
const HOUR = 3_600_000;
const owner = (statement: string) => {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
  return done.out;
};

beforeAll(async () => {
  [shop, other] = await Promise.all([createTenant("order-mails", BANGKOK), createTenant("order-mails-2", BANGKOK)]);
  await switchOn(shop);
  await save(shop.members.owner.db, shop.id, 0, { en: full, th });
  owner(`update platform.locations set email = 'shop@example.test' where tenant_id in ('${shop.id}', '${other.id}');`);
}, 240_000);
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
}, 240_000);
beforeEach(() => {
  setShop(shop, "overdue_customer_days = '{}', end_of_rental_email = true");
  owner(`
    update platform.reservations set state = 'returned' where tenant_id = '${shop.id}' and state = 'out';
    update platform.notification_outbox set status = 'cancelled', held_reason = null, claimed_until = null
    where tenant_id = '${shop.id}' and status = 'queued';
    -- Each test has the day's emails to itself.
    update platform.notification_outbox set created_at = created_at - interval '2 days'
    where tenant_id = '${shop.id}';`);
});

/** Out since long, and past its end for so many minutes. */
async function lateOut(minutesAgo: number, customer: string) {
  const out = await outUntil(shop, minutes(60), customer);
  const { start, end } = between(-minutesAgo - 24 * 60, -minutesAgo);
  owner(`update platform.rentals set starts_at = ${ts(start)}, ends_at = ${ts(end)}
    where id = '${out.rentalIds[0]}';`);
  return out;
}

let n = 0;
const address = () => `renter${++n}@example.test`;
/** An order of a customer with this address, paid: its receipt's id. */
async function paid(email: string | null = address()) {
  const order = await makeOrder(shop);
  await addCharge(shop, order, { total: 150000, groups: [[700, 150000]] });
  const customer = await person(shop, { full_name: "Anna Example", email, language: "en" });
  giveOrder(order, customer);
  await pay(shop, order, 150000);
  const [paper] = await papers(order);
  return { order, customer, email: email!, paper: paper!, key: `paper:${paper!.id}` };
}
const staff = () => shop.members.staff.db;
type Pressed = { ok: boolean; reason?: string; state?: string; last?: number; code?: string };
const press = (order: string, request: Record<string, unknown>, db: Db = staff(), tenant = shop) =>
  rpc<Pressed>(db, "send_order_mail", { p_tenant_id: tenant.id, p_order_id: order, p_request: request }) as Promise<Pressed>;
const mailsOf = (order: string, db: Db = staff(), tenant = shop) =>
  rpc<OrderMails | null>(db, "order_mails", { p_tenant_id: tenant.id, p_order_id: order }) as Promise<OrderMails>;
const offerOf = async (order: string, key: string): Promise<MailOffer | undefined> =>
  (await mailsOf(order)).offers.find((o) => o.key === key);
type Row = { id: number; kind: string; status: string; last_error: string | null; dedupe_key: string; words: Record<string, unknown> | null };
const rowsOf = (order: string): Row[] =>
  JSON.parse(sqlValue(`select coalesce(json_agg(json_build_object('id', id, 'kind', kind, 'status', status,
    'last_error', last_error, 'dedupe_key', dedupe_key, 'words', words) order by id), '[]')::text
    from platform.notification_outbox where payload ->> 'order_id' = '${order}';`)) as Row[];
const run = (transport = new FakeTransport(), store: OutboxStore = databaseOutboxStore(), now = new Date(Date.now() + 5_000)) =>
  sendDueMessages({
    config: { enabled: true, from: "Mango Works <sender@example.test>", environment: "test" },
    store, transport, attach: databaseAttachments(), now: () => now, tenantId: shop.id,
  }).then(() => transport);
/** The provider has it, and we never heard: the first outcome is lost. */
const forgetful = (): OutboxStore => {
  const inner = databaseOutboxStore();
  return {
    claim: (...a) => inner.claim(...a), start: (...a) => inner.start(...a), keep: (...a) => inner.keep(...a),
    finish: async () => { throw new Error("connection reset"); },
  };
};
const cameBack = (id: number, to: string[], why = "returned", db: Db = serviceClient(), lasting = true) =>
  rpc<{ ok: boolean; known?: boolean; code?: string }>(db, "mail_came_back", { p_id: id, p_to: to, p_why: why, p_lasting: lasting }) as Promise<{ ok: boolean; known?: boolean; code?: string }>;

describe("a paper by email", () => {
  it("one press: the PDF goes to the order's customer, once, and is kept nowhere", async () => {
    const o = await paid();
    expect(await offerOf(o.order, o.key)).toMatchObject({ kind: "paper", state: "offer", refused: null });
    expect(await press(o.order, { key: o.key, email: o.email, last: null })).toMatchObject({ ok: true, state: "waiting" });
    const { sent } = await run();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: [o.email], replyTo: "shop@example.test", attachment: { name: `${o.paper.code}.pdf` } });
    expect(sent[0]!.subject).toContain(o.paper.code);
    expect(Buffer.from(sent[0]!.attachment!.content, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    expect(sent[0]!.text).not.toContain("Anna");
    const [row] = rowsOf(o.order);
    expect(row!.status).toBe("sent");
    expect(row!.words!.attachment).toEqual({ name: `${o.paper.code}.pdf`, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(owner(`select octet_length(x::text) < 6000 from platform.notification_outbox x where id = ${row!.id};`)).toBe("t");
  });

  it("two presses of one screen, and two people at once: one email", async () => {
    const o = await paid();
    const request = { key: o.key, email: o.email, last: null };
    const answers = await Promise.all([press(o.order, request), press(o.order, request, shop.members.manager.db), press(o.order, request)]);
    expect(answers.every((a) => a.ok)).toBe(true);
    expect(rowsOf(o.order)).toHaveLength(1);
    expect((await run()).sent).toHaveLength(1);
    // The answer got lost and the same press comes once more, after the email went.
    expect(await press(o.order, request)).toMatchObject({ ok: true, state: "sent" });
    expect(rowsOf(o.order)).toHaveLength(1);
  });

  it("sent once: a second one only for who says so, and then it goes", async () => {
    const o = await paid();
    await press(o.order, { key: o.key, email: o.email, last: null });
    await run();
    const { last } = (await offerOf(o.order, o.key))!;
    expect(await press(o.order, { key: o.key, email: o.email, last })).toEqual({ ok: false, reason: "already_sent" });
    expect(await press(o.order, { key: o.key, email: o.email, last, again: true })).toMatchObject({ ok: true, state: "waiting" });
    expect(rowsOf(o.order).map((r) => r.dedupe_key)).toEqual([o.key, `${o.key}:2`]);
    expect((await run()).sent).toHaveLength(1);
  });

  it("may have been sent: asks first", async () => {
    const o = await paid();
    await press(o.order, { key: o.key, email: o.email, last: null });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await run(new FakeTransport(), forgetful());
    quiet.mockRestore();
    owner(`update platform.notification_outbox set status = 'failed', failed_at = now(), claimed_until = null, held_reason = null where payload ->> 'order_id' = '${o.order}';`);
    const now = (await offerOf(o.order, o.key))!;
    expect(now.state).toBe("unclear");
    expect(await press(o.order, { key: o.key, email: o.email, last: now.last })).toEqual({ ok: false, reason: "may_have_been_sent" });
    expect(await press(o.order, { key: o.key, email: o.email, last: now.last, again: true })).toMatchObject({ ok: true });
  });

  it("a lost answer of the provider: the retry is the very same email, file included", async () => {
    const o = await paid();
    await press(o.order, { key: o.key, email: o.email, last: null });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const transport = await run(new FakeTransport(), forgetful());
    quiet.mockRestore();
    owner(`update platform.notification_outbox set claimed_until = null where payload ->> 'order_id' = '${o.order}';`);
    await run(transport);
    expect([transport.sent.length, transport.repeats, transport.conflicts]).toEqual([1, 1, 0]);
    expect(rowsOf(o.order)[0]!.status).toBe("sent");
  });
});

describe("never to somebody else", () => {
  it("the address on the screen is an old one: refused, nothing written", async () => {
    const o = await paid();
    owner(`update platform.customers set email = 'new-${o.email}' where id = '${o.customer}';`);
    expect(await press(o.order, { key: o.key, email: o.email, last: null })).toEqual({ ok: false, reason: "email_changed" });
    expect(rowsOf(o.order)).toEqual([]);
  });
  it("the address changes between the press and the send: nothing goes, to neither; pressed anew it goes to the new one", async () => {
    const o = await paid();
    await press(o.order, { key: o.key, email: o.email, last: null });
    const fresh = address();
    owner(`update platform.customers set email = '${fresh}' where id = '${o.customer}';`);
    expect((await run()).attempts).toBe(0);
    expect(rowsOf(o.order).map((r) => `${r.status} ${r.last_error}`)).toEqual(["cancelled address_changed"]);
    const now = (await offerOf(o.order, o.key))!;
    expect(now.state).toBe("not_sent");
    await press(o.order, { key: o.key, email: fresh, last: now.last });
    expect((await run()).sent.map((e) => e.to)).toEqual([[fresh]]);
  });
  it("the order goes to another customer: his paper isn't offered to them, and a waiting one is canceled", async () => {
    const o = await paid();
    await press(o.order, { key: o.key, email: o.email, last: null });
    const email = address();
    giveOrder(o.order, await person(shop, { full_name: "Ben Example", email }));
    expect((await run()).attempts).toBe(0);
    expect(rowsOf(o.order)[0]).toMatchObject({ status: "cancelled" });
    const now = (await offerOf(o.order, o.key))!;
    expect(now.refused).toBe("other_customer");
    expect(await press(o.order, { key: o.key, email, last: now.last })).toEqual({ ok: false, reason: "other_customer" });
  });
  it("a merge is no other customer: it is offered, to the kept one's address", async () => {
    const o = await paid();
    const email = address();
    const keep = await person(shop, { full_name: "Anna E.", email });
    expect((await mergeInto(shop, keep, o.customer)).ok).toBe(true);
    expect((await mailsOf(o.order)).email).toBe(email);
    expect(await press(o.order, { key: o.key, email, last: null })).toMatchObject({ ok: true });
    expect((await run()).sent.map((e) => e.to)).toEqual([[email]]);
  });
  it("made before the order had a customer, with somebody's details on it: to the order's customer, never to the next one", async () => {
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: 150000, groups: [[700, 150000]] });
    await saveBuyer(staff(), shop, order, COMPANY);
    await pay(shop, order, 150000);
    const key = `paper:${(await papers(order))[0]!.id}`;
    const [first, second] = [address(), address()];
    giveOrder(order, await person(shop, { full_name: "Anna Example", email: first }));
    expect(await offerOf(order, key)).toMatchObject({ refused: null });
    await press(order, { key, email: first, last: null });
    giveOrder(order, await person(shop, { full_name: "Ben Example", email: second }));
    expect((await run()).attempts).toBe(0);
    const now = (await offerOf(order, key))!;
    expect(now.refused).toBe("other_customer");
    expect(await press(order, { key, email: second, last: now.last })).toEqual({ ok: false, reason: "other_customer" });
  });
  it("another order's paper, another shop's order, a role that may not, a stranger: nothing", async () => {
    const [a, b] = [await paid(), await paid()];
    expect(await press(a.order, { key: b.key, email: a.email, last: null })).toEqual({ ok: false, reason: "nothing_to_send" });
    for (const db of [shop.members.mechanic.db, shop.members.driver.db, other.members.owner.db]) {
      expect(await press(a.order, { key: a.key, email: a.email, last: null }, db)).toEqual({ ok: false, reason: "not_allowed" });
      expect(await mailsOf(a.order, db)).toBeNull();
    }
    expect(await press(a.order, { key: a.key, email: a.email, last: null }, other.members.owner.db, other)).toEqual({ ok: false, reason: "not_found" });
    expect(await mailsOf(a.order, other.members.owner.db, other)).toBeNull();
    expect((await press(a.order, { key: a.key, email: a.email, last: null }, anonClient())).code).toBeTruthy();
    for (const db of [staff(), anonClient()]) {
      expect((await rpc<{ code?: string }>(db, "agreement_for_mail", { p_tenant_id: shop.id, p_agreement_id: a.paper.id })).code).toBeTruthy();
      expect((await cameBack(1, [], "returned", db)).code).toBeTruthy();
    }
    expect(rowsOf(a.order)).toEqual([]);
  });
  it("a paper canceled and made again since the press: the old one doesn't go", async () => {
    const o = await paid();
    await press(o.order, { key: o.key, email: o.email, last: null });
    await saveBuyer(staff(), shop, o.order, COMPANY);
    expect((await reissue(shop.members.manager.db, shop, o.paper, { reason: "Wrong name" })).data?.ok).toBe(true);
    expect((await run()).attempts).toBe(0);
    expect(await offerOf(o.order, o.key)).toBeUndefined();
    expect((await mailsOf(o.order)).offers).toHaveLength(1);
  });
  it("the customer is deleted: a waiting one ends, and nothing of them stays in the list", async () => {
    const o = await paid();
    await press(o.order, { key: o.key, email: o.email, last: null });
    // Nothing open on it: an order that runs keeps its customer from being deleted.
    owner(`update platform.orders set status = 'archived', archived_at = now() where id = '${o.order}';`);
    expect(await deleteCustomer(shop, o.customer, { acknowledge_money: true })).toMatchObject({ ok: true });
    expect(rowsOf(o.order)[0]).toMatchObject({ status: "cancelled", last_error: "customer_deleted" });
    expect((await run()).attempts).toBe(0);
    const seen = await mailsOf(o.order);
    expect(seen.email).toBeNull();
    expect(JSON.stringify(seen)).not.toContain(o.email);
    expect(JSON.stringify(seen)).not.toContain("Anna");
  });
  it("no address, and no address of the shop's for the answer", async () => {
    const o = await paid(null);
    expect((await offerOf(o.order, o.key))!.state).toBe("no_email");
    expect(await press(o.order, { key: o.key, email: "x@example.test", last: null })).toEqual({ ok: false, reason: "no_email" });
    const p = await paid();
    owner(`update platform.locations set email = null where tenant_id = '${shop.id}';`);
    try {
      expect((await mailsOf(p.order)).reply).toBe(false);
      expect(await press(p.order, { key: p.key, email: p.email, last: null })).toEqual({ ok: false, reason: "no_reply_address" });
    } finally {
      owner(`update platform.locations set email = 'shop@example.test' where tenant_id = '${shop.id}';`);
    }
  });
  it("a request that isn't one is refused loudly", async () => {
    const o = await paid();
    for (const request of [null, {}, { key: o.key }, { key: o.key, email: o.email, extra: 1 }, { key: o.key, email: o.email, again: "yes" }])
      expect((await press(o.order, request as never)).code).toBe("22023");
  });
});

describe("the signed agreement", () => {
  it("goes as its PDF; one that differs from the record only once it is checked", async () => {
    const o = await booked(shop);
    const email = address();
    owner(`update platform.customers set email = '${email}' where id = '${o.customer}';`);
    const { id } = await signNow(shop, o.orderId);
    const key = `agreement:${id}`;
    expect((await offerOf(o.orderId, key))!.refused).toBe("to_check");
    expect(await press(o.orderId, { key, email, last: null })).toEqual({ ok: false, reason: "to_check" });
    expect(await rpc(staff(), "mark_agreement_checked", { p_tenant_id: shop.id, p_agreement_id: id })).toMatchObject({ ok: true });
    expect(await press(o.orderId, { key, email, last: null })).toMatchObject({ ok: true, state: "waiting" });
    const { sent } = await run();
    expect(sent.map((e) => [e.to, e.attachment!.name])).toEqual([[[email], expect.stringMatching(/^agreement-\d+\.pdf$/)]]);
    expect(Buffer.from(sent[0]!.attachment!.content, "base64").subarray(0, 5).toString()).toBe("%PDF-");
  });

  /** Signed by a link, checked, and Send pressed for it. */
  const signedAndPressed = async () => {
    const o = await signedByLink(shop);
    const email = address();
    owner(`update platform.customers set email = '${email}' where id = '${o.customer}';`);
    const key = `agreement:${o.id}`;
    if ((await offerOf(o.orderId, key))!.refused === "to_check")
      expect(await rpc(staff(), "mark_agreement_checked", { p_tenant_id: shop.id, p_agreement_id: o.id })).toMatchObject({ ok: true });
    expect(await press(o.orderId, { key, email, last: null })).toMatchObject({ ok: true, state: "waiting" });
    return { ...o, key, email };
  };
  const withdrawn = async (id: string) =>
    expect(await withdrawAs(shop.members.owner.db, shop, id)).toEqual({ ok: true });

  it("withdrawn and erased while its email waits: it isn't sent, and it is offered no more", async () => {
    const o = await signedAndPressed();
    await withdrawn(o.id);
    expect((await run()).sent).toEqual([]);
    expect(rowsOf(o.orderId).map((r) => r.status)).toEqual(["cancelled"]);
    const mails = await mailsOf(o.orderId);
    expect(mails.offers.map((x) => x.key)).not.toContain(o.key);
    // It never went: nothing to say of it but that.
    expect(mails.messages).toMatchObject([{ kind: "agreement", state: "not_sent", canceled: false }]);
    expect(await press(o.orderId, { key: o.key, email: o.email, last: null })).toEqual({ ok: false, reason: "nothing_to_send" });
  });

  it("withdrawn and erased after it was sent: the message says so, and nothing is offered in its place", async () => {
    const o = await signedAndPressed();
    expect((await run()).sent).toHaveLength(1);
    expect((await mailsOf(o.orderId)).messages).toMatchObject([{ kind: "agreement", state: "sent", canceled: false, instead: null }]);
    await withdrawn(o.id);
    const mails = await mailsOf(o.orderId);
    expect(mails.messages).toMatchObject([{ kind: "agreement", state: "sent", canceled: true, instead: null }]);
    expect(mails.offers.map((x) => x.key)).not.toContain(o.key);
  });

  it("the passport number never reaches an email: neither the record's, nor one that the agreement in the app may show one day", async () => {
    const o = await booked(shop);
    const { id } = await signNow(shop, o.orderId);
    const of = (door: string) => `${door}('${shop.id}', '${id}')`;
    // The app's agreement gets the number, in this transaction alone.
    const [inApp, forMail] = JSON.parse(sqlValue(`begin;
      alter function platform_private.agreement_view_core(uuid, uuid) rename to agreement_view_core_was;
      create function platform_private.agreement_view_core(p_tenant_id uuid, p_agreement_id uuid) returns jsonb
      language sql stable security definer set search_path = '' as $f$
        select jsonb_set(a.a, '{details,passport_number}', '"X1234567"') || '{"passport_number": "X1234567"}'
        from (select platform_private.agreement_view_core_was(p_tenant_id, p_agreement_id) as a) a $f$;
      select jsonb_build_array(${of("platform_private.agreement_view_core")}, ${of("platform.agreement_for_mail")});
      rollback;`).split("\n").find((line) => line.startsWith("["))!) as [Record<string, unknown>, { ok: boolean; agreement: Record<string, unknown> }];
    expect(JSON.stringify(inApp)).toContain("X1234567");
    expect(forMail.ok).toBe(true);
    expect(JSON.stringify(forMail)).not.toMatch(/X1234567|passport/i);
    // Nothing else is missing from what is drawn.
    expect(Object.keys(forMail.agreement).sort()).toEqual(
      ["answer", "content", "details", "drawing", "erased_at", "language", "signed_at", "strokes", "texts", "way"]);
    expect(forMail.agreement.content).toEqual(inApp.content);
    const details = { ...(inApp.details as Record<string, unknown>) };
    delete details.passport_number;
    expect(forMail.agreement.details).toEqual(details);
  });
});

describe("late rentals: on Send, never by themselves", () => {
  const late = async (hoursAgo: number) => {
    const email = address();
    const customer = await person(shop, { full_name: "Late Example", email, language: "en" });
    const out = await lateOut(hoursAgo * 60 + 1, customer);
    return { ...out, email };
  };
  const list = async (db: Db = staff()) =>
    rpc<LateMail[] | null>(db, "late_mails", { p_tenant_id: shop.id }) as Promise<LateMail[]>;

  it("the job queues nothing for the customer any more; the shop's alert stays", async () => {
    setShop(shop, "overdue_customer_days = '{1}', overdue_alert_days = '{1}'");
    const o = await late(30);
    const answer = await queueDue(shop, new Date());
    expect(answer).toMatchObject({ ran: true, overdue_staff: 1 });
    expect(rowsOf(o.orderId).map((r) => r.kind)).toEqual(["overdue_staff"]);
    setShop(shop, "overdue_alert_days = '{}'");
  });
  it("a rental that ended today is on the list and on its order; a press sends today's words, once", async () => {
    const o = await late(1);
    const [on] = (await list()).filter((l) => l.order_id === o.orderId);
    expect(on).toMatchObject({ kind: "end_of_rental", state: "offer", email: o.email, name: "Late Example", days: null, rentals: [{ plate: o.plate }] });
    expect((await mailsOf(o.orderId)).offers.map((x) => x.key)).toEqual([on!.key]);
    await press(o.orderId, { key: on!.key, email: o.email, last: null });
    const { sent } = await run();
    expect(sent.map((e) => e.to)).toEqual([[o.email]]);
    expect(sent[0]!.text).toContain(o.plate);
    expect((await list()).find((l) => l.order_id === o.orderId)!.state).toBe("sent");
  });
  it("overdue: from the shop's day on, with the days it is late now", async () => {
    setShop(shop, "overdue_customer_days = '{1,5}'");
    const o = await late(24 * 3 + 1);
    const [on] = (await list()).filter((l) => l.order_id === o.orderId);
    expect(on).toMatchObject({ kind: "overdue_customer", days: 3 });
    expect(on!.key).toMatch(/:1$/);
    await press(o.orderId, { key: on!.key, email: o.email, last: null });
    expect((await run()).sent[0]!.text).toContain("3 days late");
  });
  it("extended since the screen was read: nothing is sent, and one that waits is canceled", async () => {
    const o = await late(1);
    const { key } = (await mailsOf(o.orderId)).offers[0]!;
    await press(o.orderId, { key, email: o.email, last: null });
    owner(`update platform.rentals set ends_at = ${ts(new Date(Date.now() + 48 * HOUR))} where id = '${o.rentalIds[0]}';`);
    expect((await run()).attempts).toBe(0);
    expect(await press(o.orderId, { key, email: o.email, last: null })).toEqual({ ok: false, reason: "nothing_to_send" });
    expect((await list()).some((l) => l.order_id === o.orderId)).toBe(false);
  });
  it("the shop wants none, or the end is longer ago: not on the list; a mechanic gets no list", async () => {
    const o = await late(1);
    setShop(shop, "end_of_rental_email = false");
    expect((await list()).some((l) => l.order_id === o.orderId)).toBe(false);
    setShop(shop, "end_of_rental_email = true");
    const old = await late(30);
    expect((await list()).some((l) => l.order_id === old.orderId)).toBe(false);
    expect(await list(shop.members.mechanic.db)).toBeNull();
    expect(await list(other.members.owner.db)).toBeNull();
  });
});

describe("Messages", () => {
  it("what, to whom, how it stands and the text as sent; an earlier address isn't replaced by the new one", async () => {
    const o = await paid();
    await press(o.order, { key: o.key, email: o.email, last: null });
    expect((await mailsOf(o.order)).messages).toMatchObject([{ kind: "paper", to: o.email, name: "Anna Example", state: "waiting", text: null }]);
    const { sent } = await run();
    const [message] = (await mailsOf(o.order)).messages;
    expect(message).toMatchObject({ kind: "paper", paper: o.paper.kind, code: o.paper.code, to: o.email, state: "sent", subject: sent[0]!.subject, text: sent[0]!.text });
    owner(`update platform.customers set email = '${address()}' where id = '${o.customer}';`);
    expect((await mailsOf(o.order)).messages[0]).toMatchObject({ to: null, name: "Anna Example" });
  });
});

const listed = (tenant = shop) => sqlValue(`select count(*) from platform_private.returned_addresses where tenant_id = '${tenant.id}';`);

describe("the shop's own address", () => {
  const trouble = (db: Db) => rpc<{ to: string[]; why: string } | null>(db, "shop_mail_returned", { p_tenant_id: shop.id });
  /** An overdue alert to the shop, sent: its number. */
  async function alert() {
    const out = await lateOut(26 * 60, await person(shop, { email: address() }));
    await queueDue(shop, new Date());
    const { sent } = await run();
    expect(sent.map((e) => e.to)).toEqual([["shop@example.test"]]);
    // One alert at a time: the next one's run finds this bike back.
    owner(`update platform.reservations set state = 'returned' where tenant_id = '${shop.id}' and state = 'out';`);
    return rowsOf(out.orderId)[0]!.id;
  }
  beforeEach(() => {
    setShop(shop, "overdue_alert_days = '{1}'");
    owner(`delete from platform_private.returned_addresses where tenant_id = '${shop.id}';
      delete from platform.notification_outbox where tenant_id = '${shop.id}' and recipient = 'shop';`);
    return () => {
      setShop(shop, "overdue_alert_days = '{}'");
      owner(`update platform.locations set email = 'shop@example.test' where tenant_id = '${shop.id}';`);
    };
  });
  it.each(["returned", "complained"])("is never blocked (%s): the next alert goes all the same, and owner and manager are told", async (why) => {
    const { owner: boss, manager, staff: clerk } = shop.members;
    expect(await trouble(boss.db)).toBeNull();
    await cameBack(await alert(), ["shop@example.test"], why);
    expect(listed()).toBe("0");
    for (const who of [boss, manager]) expect(await trouble(who.db)).toEqual({ to: ["shop@example.test"], why });
    expect(await trouble(clerk.db)).toBeNull();
    expect(await rpc(other.members.owner.db, "shop_mail_returned", { p_tenant_id: shop.id })).toBeNull();
    await alert();
    // It went, but nobody has said that it arrived.
    expect(await trouble(boss.db)).not.toBeNull();
  });
  it("said until a later one arrives; the report of an earlier one changes nothing", async () => {
    const boss = shop.members.owner.db;
    const [first, second, third] = [await alert(), await alert(), await alert()];
    await cameBack(second, ["shop@example.test"], "returned", serviceClient(), false);
    const arrived = (id: number) => rpc(serviceClient(), "mail_arrived", { p_id: id });
    await arrived(first);
    expect(await trouble(boss)).not.toBeNull();
    await arrived(third);
    expect(await trouble(boss)).toBeNull();
  });
  it("or until the address is changed", async () => {
    await cameBack(await alert(), ["shop@example.test"]);
    owner(`update platform.locations set email = 'new@example.test' where tenant_id = '${shop.id}';`);
    expect(await trouble(shop.members.owner.db)).toBeNull();
  });
});

describe("a day's limits for what is sent by hand", () => {
  /** Emails sent by hand for another order of the shop, `count` of them. */
  const earlier = (count: number, kind = "paper", more = "") =>
    owner(`insert into platform.notification_outbox (tenant_id, customer_id, kind, recipient, dedupe_key, payload)
      select '${shop.id}', '${filler}', '${kind}', 'customer', '${kind}:filler-' || gen_random_uuid(), '{}' from generate_series(1, ${count});
      update platform.notification_outbox set status = 'sent', sent_at = now(), held_reason = null
      where tenant_id = '${shop.id}' and dedupe_key like '%:filler-%'; ${more}`);
  const refused = { ok: false, reason: "too_many_today" };
  let filler: string;
  beforeAll(async () => {
    filler = await person(shop, { email: address() });
  });

  it("one paper 5 times in 24 hours; another paper still goes, and this one tomorrow", async () => {
    const o = await paid();
    const send = async () => press(o.order, { key: o.key, email: o.email, last: (await offerOf(o.order, o.key))!.last ?? null, again: true });
    for (let i = 0; i < 5; i++) {
      expect(await send()).toMatchObject({ ok: true, state: "waiting" });
      await run();
    }
    expect(await send()).toEqual(refused);
    expect(rowsOf(o.order)).toHaveLength(5);
    const b = await paid();
    expect(await press(b.order, { key: b.key, email: b.email, last: null })).toMatchObject({ ok: true });
    owner(`update platform.notification_outbox set created_at = created_at - interval '24 hours' where payload ->> 'order_id' = '${o.order}';`);
    expect(await send()).toMatchObject({ ok: true });
  });
  it("one shop 50; what goes by itself neither counts nor is held up; nor counts what never left", async () => {
    const o = await paid();
    const send = () => press(o.order, { key: o.key, email: o.email, last: null });
    earlier(49);
    earlier(60, "booking_confirmed");
    earlier(3, "paper", `update platform.notification_outbox set status = 'cancelled', sent_at = null
      where id in (select id from platform.notification_outbox where tenant_id = '${shop.id}' and kind = 'paper' order by id desc limit 3);`);
    expect(await send()).toMatchObject({ ok: true });
    const b = await paid();
    expect(await press(b.order, { key: b.key, email: b.email, last: null })).toEqual(refused);
    setShop(shop, "overdue_alert_days = '{1}'");
    try {
      const out = await lateOut(26 * 60, await person(shop, { email: address() }));
      await queueDue(shop, new Date());
      await run();
      expect(rowsOf(out.orderId)).toMatchObject([{ kind: "overdue_staff", status: "sent" }]);
    } finally {
      setShop(shop, "overdue_alert_days = '{}'");
    }
  });
  it("two people at once, on two orders, and one email left: one goes", async () => {
    const [a, b] = [await paid(), await paid()];
    earlier(49);
    const call = (o: typeof a) => `platform.send_order_mail('${shop.id}', '${o.order}', '${JSON.stringify({ key: o.key, email: o.email, last: null })}'::jsonb)`;
    const first = await holdAfter(shop.members.staff.id, call(a));
    const second = await waits(shop.members.manager.id, call(b));
    expect(answered(await first.finish())).toMatchObject({ ok: true });
    expect(answered(await second.run)).toEqual(refused);
  }, GATE_TEST_TIMEOUT);
});

describe("a paper canceled after it was sent", () => {
  const sent = async () => {
    const o = await paid();
    await press(o.order, { key: o.key, email: o.email, last: null });
    await run();
    expect((await mailsOf(o.order)).messages[0]).toMatchObject({ canceled: false, instead: null });
    return o;
  };
  it("made again: the message says so, and the new one can be sent from there", async () => {
    const o = await sent();
    await saveBuyer(shop.members.owner.db, shop, o.order, COMPANY);
    await reissue(shop.members.owner.db, shop, o.paper);
    const next = (await papers(o.order)).find((p) => p.status === "issued")!;
    const mails = await mailsOf(o.order);
    expect(mails.messages[0]).toMatchObject({ code: o.paper.code, state: "sent", canceled: true, instead: { key: `paper:${next.id}`, code: next.code } });
    expect(mails.offers.map((x) => x.key)).toContain(`paper:${next.id}`);
  });
  it("canceled with nothing in its place: said, and nothing offered; a later paper of its kind is", async () => {
    const o = await sent();
    owner(`update platform.documents set status = 'canceled', canceled_at = now() where id = '${o.paper.id}';`);
    expect((await mailsOf(o.order)).messages[0]).toMatchObject({ canceled: true, instead: null });
    await addCharge(shop, o.order, { total: 50000, groups: [[700, 50000]] });
    await pay(shop, o.order, 50000);
    const next = (await papers(o.order)).find((p) => p.status === "issued" && p.kind === o.paper.kind)!;
    expect((await mailsOf(o.order)).messages[0]).toMatchObject({ canceled: true, instead: { key: `paper:${next.id}` } });
  });
});

describe("Delete customer and the fingerprints of an address", () => {
  const prints = (order: string) => sqlValue(`select count(*) filter (where shown_address is not null) || ' ' || count(*) filter (where tried_address is not null)
    from platform.notification_outbox where payload ->> 'order_id' = '${order}';`);
  const blocked = async (email = address()) => {
    const o = await paid(email);
    await press(o.order, { key: o.key, email, last: null });
    await run();
    await cameBack(rowsOf(o.order)[0]!.id, [email]);
    expect(prints(o.order)).toBe("1 1");
    // Nothing open on it: an order that runs keeps its customer from being deleted.
    owner(`update platform.orders set status = 'archived', archived_at = now() where id = '${o.order}';`);
    return o;
  };
  const erased = async (customer: string) =>
    expect(await deleteCustomer(shop, customer, { acknowledge_money: true })).toMatchObject({ ok: true });
  beforeEach(() => {
    owner(`delete from platform_private.returned_addresses where tenant_id = '${shop.id}';`);
  });
  it("all three go, an earlier address's and those of somebody merged into them too", async () => {
    const [o, m] = [await blocked(), await blocked()];
    expect(listed()).toBe("2");
    expect(await mergeInto(shop, o.customer, m.customer)).toMatchObject({ ok: true });
    owner(`update platform.customers set email = '${address()}' where id = '${o.customer}';`);
    await erased(o.customer);
    expect([prints(o.order), prints(m.order), listed()]).toEqual(["0 0", "0 0", "0"]);
    // A report that comes late brings none back.
    await cameBack(rowsOf(o.order)[0]!.id, [o.email]);
    expect(listed()).toBe("0");
  });
  it("another customer of the shop still has the address: they stay, until that one is deleted too", async () => {
    const o = await blocked();
    const twin = await person(shop, { email: o.email });
    await erased(o.customer);
    expect([prints(o.order), listed()]).toEqual(["1 1", "1"]);
    await erased(twin);
    expect(listed()).toBe("0");
  });
  it("another customer's stay, and another shop's", async () => {
    const [o, b] = [await blocked(), await blocked()];
    owner(`insert into platform_private.returned_addresses (tenant_id, address, why, reported_at)
      values ('${other.id}', platform_private.address_print('${other.id}', '${o.email}'), 'returned', now());`);
    await erased(o.customer);
    expect([prints(b.order), listed(), listed(other)]).toEqual(["1 1", "1", "1"]);
    owner(`delete from platform_private.returned_addresses where tenant_id = '${other.id}';`);
  });
});

describe("an email that came back", () => {
  async function sentOne() {
    const o = await paid();
    await press(o.order, { key: o.key, email: o.email, last: null });
    await run();
    return { ...o, id: rowsOf(o.order)[0]!.id };
  }
  it("red on the order; the same report twice changes nothing; an unknown one neither", async () => {
    const o = await sentOne();
    expect(await cameBack(o.id, [o.email])).toEqual({ ok: true, known: true });
    expect(await cameBack(o.id, [o.email], "complained")).toEqual({ ok: true, known: true });
    expect(await mailsOf(o.order)).toMatchObject({ returned: "returned", messages: [{ state: "returned", returned_why: "returned" }] });
    expect(await cameBack(999_999_999, [o.email])).toEqual({ ok: true, known: false });
    // No address is stored, only its fingerprint.
    expect(owner(`select count(*) from platform_private.returned_addresses r where r.tenant_id = '${shop.id}' and r::text like '%@%';`)).toBe("0");
  });
  it("until the address is changed: then it is red no more", async () => {
    const o = await sentOne();
    await cameBack(o.id, [o.email.toUpperCase()]);
    expect((await mailsOf(o.order)).returned).toBe("returned");
    owner(`update platform.customers set email = '${address()}' where id = '${o.customer}';`);
    expect((await mailsOf(o.order)).returned).toBeNull();
  });
  // What goes by itself to a customer: booking-mails.test.ts.
  it("a person may still press Send, after the question", async () => {
    const o = await sentOne();
    await cameBack(o.id, [o.email]);
    const now = (await offerOf(o.order, o.key))!;
    expect(await press(o.order, { key: o.key, email: o.email, last: now.last })).toEqual({ ok: false, reason: "already_sent" });
    await press(o.order, { key: o.key, email: o.email, last: now.last, again: true });
    expect((await run()).sent.map((e) => e.to)).toEqual([[o.email]]);
  });
  it("a passing one (a full mailbox) marks that email alone; a lasting one after it blocks the address", async () => {
    owner(`delete from platform_private.returned_addresses where tenant_id = '${shop.id}';`);
    const o = await sentOne();
    await cameBack(o.id, [o.email], "returned", serviceClient(), false);
    expect(await mailsOf(o.order)).toMatchObject({ returned: null, messages: [{ state: "returned", returned_why: "returned" }] });
    expect(listed()).toBe("0");
    await cameBack(o.id, [o.email]);
    expect((await mailsOf(o.order)).returned).toBe("returned");
  });
  it("one shop's report is not another's", async () => {
    const o = await sentOne();
    await cameBack(o.id, [o.email]);
    expect(sqlValue(`select count(*) from platform_private.returned_addresses where tenant_id = '${other.id}';`)).toBe("0");
  });
  it("reported before the send was written down: it is not tried again", async () => {
    const o = await paid();
    await press(o.order, { key: o.key, email: o.email, last: null });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const transport = await run(new FakeTransport(), forgetful());
    quiet.mockRestore();
    await cameBack(rowsOf(o.order)[0]!.id, [o.email]);
    owner(`update platform.notification_outbox set claimed_until = null where payload ->> 'order_id' = '${o.order}';`);
    await run(transport);
    expect(transport.attempts).toBe(1);
    expect(rowsOf(o.order)[0]).toMatchObject({ status: "failed", last_error: "returned" });
  });
});

it("a press waits for who holds the order, and then sees what they left", async () => {
  const o = await paid();
  const held = await holdRow(`select 1 from platform.orders where id = '${o.order}' for no key update;
    update platform.customers set email = 'moved-${o.email}' where id = '${o.customer}';`);
  const second = await waits(shop.members.staff.id,
    `platform.send_order_mail('${shop.id}', '${o.order}', '${JSON.stringify({ key: o.key, email: o.email, last: null })}'::jsonb)`);
  await held.release();
  expect(answered(await second.run)).toEqual({ ok: false, reason: "email_changed" });
  expect(rowsOf(o.order)).toEqual([]);
}, GATE_TEST_TIMEOUT);
