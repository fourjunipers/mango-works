/**
 * The rental agreement by link (migration
 * 20270101003840_platform_agreement_link): making a link, what stands behind
 * it, how long it is good, signing with it, and the limits. The rows of the
 * plan's table "The secret" and of "Guessing and flooding" (customer-page.md,
 * chapter 8) each have a test named after them. Shops and people are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  address, linked, linkRequest, linkRow, listed, make, makeAs, SECRET, show, showCall, signBy, signCall, signedByLink, toCome,
  withAgreementSecret, withdrawLinkAs,
} from "./agreement-links";
import { mergeInto, person } from "./customer-merge";
import { giveOrder } from "./customer-delete";
import { callPublic, newSecret, sha256 } from "./files";
import { anonClient, deleteTenant, serviceClient, sqlValue, type TestTenant } from "./helpers";
import { answer, cancel } from "./order-status";
import {
  agreementHistory, booked, countOf, DETAILS, offerOf, RECORD, request, run, sign, signNow, shopWithTerms, stored,
} from "./signed-agreements";
import { must } from "./staff-charges";

withAgreementSecret();
let shop: TestTenant;
let other: TestTenant;
const staff = () => shop.members.staff.db;
const OVER = { ok: false, reason: "over" };

beforeAll(async () => {
  [shop, other] = await Promise.all([shopWithTerms("agreement-link"), shopWithTerms("agreement-link-2")]);
}, 120_000);
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
}, 120_000);

const setLink = (id: string, set: string) =>
  run(`update platform_private.agreement_links set ${set} where id = '${id}';`);
/** The pickup at another time, as the database's owner writes it. */
const setPickup = (orderId: string, set: string) =>
  run(`begin; set local session_replication_role = replica; update platform.rentals set ${set} where order_id = '${orderId}'; commit;`);

describe("the secret", () => {
  it("256 random bits; the database keeps its SHA-256 only, and nothing staff read afterwards has it", async () => {
    const s = await linked(shop);
    expect(s.link.secret).toMatch(/^[0-9a-f]{64}$/);
    const row = linkRow(s.link.id);
    expect(row.secret_hash).toBe(`\\x${sha256(s.link.secret)}`);
    expect(JSON.stringify(row)).not.toContain(s.link.secret);
    expect(JSON.stringify(await listed(shop, s.orderId))).not.toMatch(new RegExp(`${s.link.secret}|${sha256(s.link.secret)}`));
    const history = sqlValue(`select jsonb_agg(to_jsonb(e)) from platform.audit_events e where entity_id = '${s.link.id}';`);
    expect(history).toContain('"made"');
    expect(history).not.toMatch(new RegExp(`${s.link.secret}|${sha256(s.link.secret)}`));
    // Another one is another secret.
    expect((await make(shop, s.orderId)).secret).not.toBe(s.link.secret);
  });

  it("who can open it: whoever has it, without a sign-in; as often as they like until it is signed", async () => {
    const s = await linked(shop);
    const first = await show(s.link.secret);
    expect(first).toMatchObject({ ok: true, state: "open" });
    for (let i = 0; i < 3; i++) expect(await show(s.link.secret)).toEqual(first);
    expect(linkRow(s.link.id)).toMatchObject({ ended: null, refused: 0 });
  });

  it("what a forwarded link gives away: the offer staff see, but nothing of the customer's record", async () => {
    const s = await linked(shop);
    const got = await show(s.link.secret);
    const { customer, order, order_hash, terms } = await offerOf(shop, s.orderId);
    expect(Object.values(customer).filter(Boolean).length).toBeGreaterThan(0);
    expect(got).toEqual({ ok: true, state: "open", order, order_hash, terms });
    const text = JSON.stringify(got);
    for (const word of [DETAILS.name, DETAILS.phone, DETAILS.email, "Beach Hotel", s.customer, s.orderId, shop.id])
      expect(text, String(word)).not.toContain(word);
  });

  it("until the pickup, as the order has it now, and at most 7 days", async () => {
    const s = await linked(shop);
    const [bike] = (await offerOf(shop, s.orderId)).order.bikes as unknown as { starts_at: string }[];
    expect(Date.parse(s.link.until)).toBe(Date.parse(bike.starts_at));

    setPickup(s.orderId, "starts_at = starts_at + interval '30 days', ends_at = ends_at + interval '30 days'");
    const row = linkRow(s.link.id);
    const listedNow = (await listed(shop, s.orderId)).link!;
    expect(Date.parse(listedNow.until) - Date.parse(String(row.created_at))).toBe(7 * 86_400_000);
    setLink(s.link.id, "created_at = now() - interval '6 days 23 hours'");
    expect((await show(s.link.secret)).ok).toBe(true);
    setLink(s.link.id, "created_at = now() - interval '7 days'");
    expect(await show(s.link.secret)).toEqual(OVER);
    expect((await listed(shop, s.orderId)).link!.state).toBe("expired");

    const p = await linked(shop);
    const sent = linkRequest(await show(p.link.secret));
    setPickup(p.orderId, "starts_at = now() - interval '1 minute'");
    expect(await show(p.link.secret)).toEqual(OVER);
    expect(await signBy(p.link.secret, sent)).toEqual(OVER);
    expect(countOf(p.orderId)).toBe(0);
    expect((await listed(shop, p.orderId)).link!.state).toBe("pickup");
    // And none is made for an order whose pickup is past.
    const late = await booked(shop);
    expect(await makeAs(staff(), shop, late.orderId)).toEqual({ ok: false, reason: "pickup_passed" });
  });

  it("over as well: withdrawn, replaced, order canceled, signed since on the shop's device, customer changed, maker gone", async () => {
    const ends: [string, (s: Awaited<ReturnType<typeof linked>>) => unknown][] = [
      ["withdrawn", async (s) => expect(await withdrawLinkAs(staff(), shop, s.link.id)).toEqual({ ok: true })],
      ["order", async (s) => must(await answer(cancel(staff(), shop, s.orderId)))],
      ["newer", (s) => signNow(shop, s.orderId)],
      ["customer", async (s) => giveOrder(s.orderId, await person(shop, { ...RECORD, full_name: "Carl Other" }))],
    ];
    for (const [state, end] of ends) {
      const s = await linked(shop);
      const sent = linkRequest(await show(s.link.secret));
      await end(s);
      const signed = countOf(s.orderId);
      expect(await show(s.link.secret), state).toEqual(OVER);
      expect(await signBy(s.link.secret, sent), state).toEqual(OVER);
      expect(countOf(s.orderId), state).toBe(signed);
      expect((await listed(shop, s.orderId)).link!.state).toBe(state);
    }
    const r = await linked(shop);
    const next = await make(shop, r.orderId);
    expect(await show(r.link.secret)).toEqual(OVER);
    expect(linkRow(r.link.id).ended).toBe("replaced");
    expect((await show(next.secret)).ok).toBe(true);
    // Its maker is no member any more.
    const m = await linked(other);
    run(`delete from platform.memberships where tenant_id = '${other.id}' and user_id = '${other.members.staff.id}';`);
    expect(await show(m.link.secret)).toEqual(OVER);
  });

  it("a merge of the customer into another record doesn't end it", async () => {
    const s = await linked(shop);
    const kept = await person(shop, RECORD);
    must(await mergeInto(shop, kept, s.customer));
    expect(await show(s.link.secret)).toMatchObject({ ok: true, state: "open" });
    expect(await signBy(s.link.secret, linkRequest(await show(s.link.secret)))).toEqual({ ok: true });
  });

  it("what the stranger can do: sign once; afterwards it only says signed, and the same page sent again changes nothing", async () => {
    const s = await linked(shop);
    const shown = await show(s.link.secret);
    const sent = linkRequest(shown, { details: { ...DETAILS, name: "Ben Cole" } });
    expect(await signBy(s.link.secret, sent)).toEqual({ ok: true });
    expect(await signBy(s.link.secret, sent)).toEqual({ ok: true });
    expect(await show(s.link.secret)).toEqual({ ok: true, state: "signed" });
    // Another page of the same link signs nothing more, and doesn't hear that it did.
    expect(await signBy(s.link.secret, linkRequest(shown))).toEqual({ ok: false, reason: "key_used" });
    expect(countOf(s.orderId)).toBe(1);
    const row = stored(String(linkRow(s.link.id).agreement_id));
    expect(row).toMatchObject({ way: "link", name: "Ben Cole", given_by: shop.members.staff.id, order_id: s.orderId });
    expect(await listed(shop, s.orderId)).toMatchObject({
      name_on_order: DETAILS.name, agreements: [{ way: "link", signed_by: "Ben Cole" }], link: { state: "signed" },
    });
  });

  it("is made by whoever may give an agreement, for his own shop's order; the offer's reasons come through", async () => {
    const o = await toCome(shop);
    for (const role of ["owner", "manager", "staff"] as const)
      expect(await makeAs(shop.members[role].db, shop, o.orderId), role).toMatchObject({ ok: true });
    expect(await makeAs(other.members.owner.db, shop, o.orderId)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await makeAs(other.members.owner.db, other, o.orderId)).toEqual({ ok: false, reason: "not_found" });
    expect(await makeAs(anonClient(), shop, o.orderId)).toMatchObject({ code: "42501" });
    expect(await makeAs(staff(), shop, (await toCome(shop, { customer: null })).orderId)).toEqual({ ok: false, reason: "no_customer" });
    must(await answer(cancel(staff(), shop, o.orderId)));
    expect(await makeAs(staff(), shop, o.orderId)).toEqual({ ok: false, reason: "order_canceled" });
  });
});

describe("signing by link and on the shop's device", () => {
  it("the same content, hash and details from the same page; only the way differs, and the link's answer tells nothing", async () => {
    const s = await linked(shop);
    const shown = await show(s.link.secret);
    const sent = linkRequest(shown);
    expect(await signBy(s.link.secret, sent)).toEqual({ ok: true });
    const byLink = stored(String(linkRow(s.link.id).agreement_id));
    const device = await sign(shop, { ...request(s.orderId, await offerOf(shop, s.orderId)), language: sent.language });
    const byDevice = stored(device.id);
    for (const key of ["content", "content_hash", "name", "nationality", "phone", "email", "address", "answer", "differs", "language", "version_id"])
      expect(byLink[key], key).toEqual(byDevice[key]);
    expect([byLink.way, byDevice.way]).toEqual(["link", "device"]);
    expect(agreementHistory(String(byLink.id))[0]).toMatchObject({ action: "signed", actor: null, after: { way: "link" } });
  });

  it("the order changed meanwhile: nothing is signed, and the answer has no record of the customer; the same for new terms", async () => {
    const s = await linked(shop);
    const sent = linkRequest(await show(s.link.secret));
    expect(await signBy(s.link.secret, { ...sent, order_hash: "0".repeat(64) })).toEqual({ ok: false, reason: "order_changed" });
    const got = await signBy(s.link.secret, { ...sent, version: Number(sent.version) + 1 });
    expect(got.ok).toBe(false);
    expect(JSON.stringify(got)).not.toMatch(/Anna|66812345678|anna@example|Beach/);
    expect(got).not.toHaveProperty("offer.customer");
    expect(countOf(s.orderId)).toBe(0);
    expect(await signBy(s.link.secret, sent)).toEqual({ ok: true });
  });
});

describe("guessing and flooding", () => {
  it("per link: 10 refused signatures, then it is over; a good one before that still goes", async () => {
    const s = await linked(shop);
    const sent = linkRequest(await show(s.link.secret));
    const bad = { ...sent, details: { ...DETAILS, name: "" } };
    for (let i = 0; i < 9; i++) expect((await signBy(s.link.secret, bad)).reason).toBe("invalid");
    expect(linkRow(s.link.id).refused).toBe(9);
    expect((await show(s.link.secret)).ok).toBe(true);
    // A request that isn't our page's counts as well.
    expect(await signBy(s.link.secret, { any: "thing" })).toEqual({ ok: false, reason: "bad_input" });
    expect(await show(s.link.secret)).toEqual(OVER);
    expect(await signBy(s.link.secret, sent)).toEqual(OVER);
    expect(countOf(s.orderId)).toBe(0);
    expect((await listed(shop, s.orderId)).link!.state).toBe("refused");
    // Staff make a new one.
    expect((await show((await make(shop, s.orderId)).secret)).ok).toBe(true);
  });

  it("per shop: 100 open links; replacing one's own always works, and one that no longer works doesn't count, whatever ended it", async () => {
    const mine = await shopWithTerms("agreement-link-many");
    try {
      const s = await linked(mine);
      run(`begin; set local session_replication_role = replica;
        create temporary table more on commit drop as select gen_random_uuid() id, n from generate_series(1, 99) n;
        insert into platform.orders select (jsonb_populate_record(o, jsonb_build_object(
          'id', m.id, 'number', o.number + 1000 + m.n, 'code', 'T' || translate(lpad(m.n::text, 5, '0'), '01', 'XY'), 'idempotency_key', null))).*
        from platform.orders o, more m where o.id = '${s.orderId}';
        insert into platform_private.agreement_links (tenant_id, order_id, customer_id, secret_hash, created_by, created_at)
        select '${mine.id}', m.id, '${s.customer}', sha256(m.id::text::bytea), '${mine.members.staff.id}', now()
        from more m; commit;`);
      const count = (state: string) => Number(sqlValue(`select count(*) from platform_private.agreement_links l
        where l.tenant_id = '${mine.id}' and platform_private.agreement_link_state(l) = '${state}';`));
      expect(count("open")).toBe(100);
      const o = await toCome(mine);
      expect(await makeAs(mine.members.staff.db, mine, o.orderId)).toEqual({ ok: false, reason: "too_many_links" });
      expect((await make(mine, s.orderId)).ok).toBe(true);
      // Dead, with nothing in its own row to say so: that order was canceled.
      run(`begin; set local session_replication_role = replica;
        update platform.orders set status = 'canceled' where id = (
          select order_id from platform_private.agreement_links where tenant_id = '${mine.id}' and order_id <> '${s.orderId}' limit 1); commit;`);
      expect([count("open"), count("order")]).toEqual([99, 1]);
      expect((await make(mine, o.orderId)).ok).toBe(true);
      const last = await toCome(mine);
      expect(await makeAs(mine.members.staff.db, mine, last.orderId)).toEqual({ ok: false, reason: "too_many_links" });
    } finally {
      run(`delete from platform_private.agreement_links where tenant_id = '${mine.id}';`);
      await deleteTenant(mine);
    }
  });

  it("per network address: 30 unknown links an hour, then try later; a real link still opens from there, others aren't held up", async () => {
    const from = address();
    for (let i = 0; i < 30; i++) expect(await show(newSecret(), from)).toEqual(OVER);
    expect(await show(newSecret(), from)).toEqual({ ok: false, reason: "try_later" });
    expect(await signBy(newSecret(), {}, from)).toEqual({ ok: false, reason: "try_later" });
    expect(await show(newSecret())).toEqual(OVER);
    const s = await linked(shop);
    expect((await show(s.link.secret, from)).ok).toBe(true);
  });

  it("an unknown link and one that is over have the same answer", async () => {
    const s = await linked(shop);
    await withdrawLinkAs(staff(), shop, s.link.id);
    const known = await showCall(s.link.secret);
    for (const link of [newSecret(), "", "x", null, s.link.secret.toUpperCase()]) expect(await showCall(link)).toEqual(known);
  });

  it("the database believes our server alone: without its secret, or with a wrong one, a real link does nothing", async () => {
    const s = await linked(shop);
    const sent = linkRequest(await show(s.link.secret));
    for (const secret of [null, "", newSecret(), SECRET.toUpperCase(), sha256(SECRET)]) {
      expect((await showCall(s.link.secret, address(), secret)).error).toMatchObject({ code: "42501", message: "agreement_not_allowed" });
      expect((await signCall(s.link.secret, sent, address(), secret)).error).toMatchObject({ code: "42501", message: "agreement_not_allowed" });
    }
    expect(countOf(s.orderId)).toBe(0);
    const args = { p_secret: SECRET, p_link: s.link.secret, p_address: address() };
    // Signed in, the doors are closed even with the secret; and a GET is refused.
    for (const db of [staff(), serviceClient()])
      expect((await callPublic(db, "show_agreement_link", args)).error?.code).toBe("42501");
    expect((await callPublic(anonClient(), "show_agreement_link", args, { get: true })).error?.code).toBe("25006");
    // An address that isn't our server's hash is an error, not a count.
    expect((await showCall(newSecret(), "10.0.0.1")).error?.code).toBe("22023");
  });

  it("our server's own question before a link is made, no link at all: answered to the right secret, refused to another", async () => {
    expect(await show("")).toEqual(OVER);
    expect((await showCall("", address(), "c3".repeat(32))).error).toMatchObject({ code: "42501", message: "agreement_not_allowed" });
  });

  it("a request that names an order is refused: the link says which", async () => {
    const [s, victim] = [await linked(shop), await toCome(shop)];
    const sent = linkRequest(await show(s.link.secret));
    expect((await signCall(s.link.secret, { ...sent, order_id: victim.orderId })).error).toMatchObject({ code: "22023" });
    expect((await signCall(s.link.secret, [sent])).error).toMatchObject({ code: "22023" });
    expect(countOf(victim.orderId) + countOf(s.orderId)).toBe(0);
    // A page's key counts on its own order alone: one signed elsewhere is just a new one here.
    const elsewhere = await signedByLink(shop);
    const before = stored(elsewhere.id);
    expect(await signBy(s.link.secret, { ...sent, key: elsewhere.sent.key })).toEqual({ ok: true });
    expect(stored(String(linkRow(s.link.id).agreement_id)).order_id).toBe(s.orderId);
    expect(stored(elsewhere.id)).toEqual(before);
  });
});
