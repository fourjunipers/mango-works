/**
 * After the signature (migration 20270101003720): the guard, "checked", the
 * list and one agreement in full, "Delete customer" along the merges, and
 * the history, which holds no typed word. MARKED words stand for what a
 * customer types; shops and people are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { full, plain, save } from "./agreement-terms";
import { deleteCustomer, deleteRequest, deleteSql } from "./customer-delete";
import { answered, type Fields, inSession, mergeInto, person } from "./customer-merge";
import { anonClient, deleteTenant, serviceClient, sql, sqlValue, type Db, type TestTenant } from "./helpers";
import { keysIn } from "./order-reads";
import { answer, cancel } from "./order-status";
import {
  agreementHistory, booked, DETAILS, offerOf, request, rpc, shopWithTerms, sign, signNow, stored, STROKES, th,
} from "./signed-agreements";
import { must } from "./staff-charges";

let shop: TestTenant;
let other: TestTenant;
const staff = () => shop.members.staff.db;

beforeAll(async () => {
  [shop, other] = await Promise.all([shopWithTerms("agreement-after"), shopWithTerms("agreement-after-2")]);
}, 120_000);
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
}, 120_000);

type Answer = { ok: boolean; reason?: string };
const list = (db: Db, orderId: string) =>
  rpc<Answer & { agreements: Fields[] }>(db, "order_agreements", { p_tenant_id: shop.id, p_order_id: orderId });
const view = (db: Db, id: string) =>
  rpc<Answer & { agreement: Fields }>(db, "agreement_view", { p_tenant_id: shop.id, p_agreement_id: id });
const check = (db: Db, id: string) =>
  rpc<Answer>(db, "mark_agreement_checked", { p_tenant_id: shop.id, p_agreement_id: id });
const MARKED = { name: "MARKEDname", nationality: "NO", phone: "MARKED1", email: "MARKED2@example.test", address: "MARKED3" };
const LEFT = { phone: null, email: null, address: null, strokes: null, random: null };

/** Signed by `customer`, on an order that is over afterwards. */
async function signedBy(customer: string, details: Fields = MARKED) {
  const o = await booked(shop, { customer, charge: 0 });
  const { id } = await signNow(shop, o.orderId, { details });
  must(await answer(cancel(staff(), shop, o.orderId)));
  return { id, orderId: o.orderId };
}

describe("the guard", () => {
  it("nobody writes to the table, nobody reads it: members, the server and visitors alike", async () => {
    const { id } = await signedBy(await person(shop));
    for (const role of ["authenticated", "service_role", "anon"])
      for (const statement of [
        "select id from platform.agreements limit 1", `update platform.agreements set name = 'x' where id = '${id}'`,
        `delete from platform.agreements where id = '${id}'`, "insert into platform.agreements default values",
      ])
        expect(sql(`begin; set local role ${role}; ${statement}; rollback;`).failed, `${role}: ${statement}`).toContain("permission denied");
  });
  it("not even the database's owner changes a signed field, deletes or empties it; erasing only under the delete's own mark", async () => {
    const who = await person(shop);
    const { id } = await signedBy(who);
    const before = stored(id);
    const erase = "phone = null, email = null, address = null, strokes = null, random = null, erased_at = now()";
    const as = (customer: string) => `select set_config('platform.erasing_customer', '${customer}', true);`;
    const attempts: [string, string][] = [
      ...["name = 'x'", "phone = 'x'", "content = content || '{\"x\": 1}'", "strokes = '[]'", "answer = 'yes'", "signed_at = now()",
        "customer_id = gen_random_uuid()", "differs = '{}'", "content_hash = sha256('x')", "page_key = gen_random_uuid()",
        "checked_at = now(), checked_by = given_by, name = 'x'", erase].map((set): [string, string] => ["", set]),
      [as(crypto.randomUUID()), erase], [as(who), `${erase}, name = 'x'`], [as(who), "phone = null"],
    ];
    for (const [first, set] of attempts)
      expect(sql(`begin; ${first} update platform.agreements set ${set} where id = '${id}'; commit;`).failed, set).toContain("append_only");
    expect(sql(`delete from platform.agreements where id = '${id}';`).failed).toContain("append_only");
    expect(sql("truncate platform.agreements cascade;").failed).toContain("append_only");
    expect(stored(id)).toEqual(before);
    expect(sql(`begin; ${as(who)} update platform.agreements set ${erase} where id = '${id}'; rollback;`).failed).toBe("");
  });
  it("an order, a version and a shop: only the shop's delete takes agreements along", async () => {
    const mine = await shopWithTerms("agreement-shop-delete");
    const o = await booked(mine);
    const { id } = await signNow(mine, o.orderId);
    // Everything else that would stop these two deletes is taken away first:
    // what refuses is the agreement's own key, by name.
    const others = ["order_lines where order_id", "order_charges where order_id", "reservations where booking_id", "rentals where order_id"]
      .map((from) => `delete from platform.${from} = '${o.orderId}';`).join(" ");
    expect(sql(`begin; set local session_replication_role = replica; ${others} set local session_replication_role = origin;
      delete from platform.orders where id = '${o.orderId}'; rollback;`).failed).toContain("agreements_order_fkey");
    expect(sql(`begin; alter table platform.agreement_versions disable trigger agreement_versions_guard;
      delete from platform.agreement_versions where tenant_id = '${mine.id}'; rollback;`).failed).toContain("agreements_version_fkey");
    await deleteTenant(mine);
    expect(sqlValue(`select count(*) from platform.agreements where id = '${id}';`)).toBe("0");
  });
});

describe("checked", () => {
  it("something differs: to check, until staff say so; twice is once; the history says who", async () => {
    const { id, orderId } = await signedBy(await person(shop));
    expect(await list(staff(), orderId)).toMatchObject({ agreements: [{ id, to_check: true, differs: ["name", "nationality", "phone", "email", "address"], checked_at: null }] });
    expect(await check(shop.members.manager.db, id)).toEqual({ ok: true });
    const once = stored(id);
    expect(once).toMatchObject({ checked_by: shop.members.manager.id });
    expect(await check(staff(), id)).toEqual({ ok: true });
    expect(stored(id)).toEqual(once);
    expect(await list(staff(), orderId)).toMatchObject({ agreements: [{ to_check: false }] });
    expect(agreementHistory(id).map((e) => [e.action, e.actor])).toEqual([
      ["signed", shop.members.staff.id], ["checked", shop.members.manager.id],
    ]);
  });
  it("nothing differs: nothing to check, and marking it writes nothing", async () => {
    const o = await booked(shop);
    const { id } = await signNow(shop, o.orderId);
    expect(await list(staff(), o.orderId)).toMatchObject({ agreements: [{ to_check: false, differs: [] }] });
    const before = stored(id);
    expect(await check(staff(), id)).toEqual({ ok: true });
    expect(stored(id)).toEqual(before);
    expect(agreementHistory(id)).toHaveLength(1);
  });
  it("a mechanic, another shop, an agreement there isn't, a visitor, the server", async () => {
    const { id, orderId } = await signedBy(await person(shop));
    for (const call of [check, view, (db: Db) => list(db, orderId)]) {
      for (const db of [shop.members.mechanic.db, other.members.owner.db])
        expect(await call(db, id)).toEqual({ ok: false, reason: "not_allowed" });
      for (const db of [anonClient(), serviceClient()])
        expect(await call(db, id)).toMatchObject({ code: "42501" });
    }
    const none = crypto.randomUUID();
    for (const call of [check, view, list])
      expect(await call(staff(), none)).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("reading", () => {
  it("the list: the newest first, of the typed details only the name, never a stroke, no random value", async () => {
    const who = await person(shop);
    const o = await booked(shop, { customer: who });
    const one = await signNow(shop, o.orderId, { details: MARKED });
    const two = await signNow(shop, o.orderId, { cover: "yes" });
    const got = await list(staff(), o.orderId);
    if (!("ok" in got)) throw new Error(got.message);
    expect(got.agreements.map((a) => a.id)).toEqual([two.id, one.id]);
    const offer = await offerOf(shop, o.orderId);
    expect(got.agreements[0]).toEqual({
      id: two.id, signed_at: two.signed_at, way: "device", language: "en", version: 1, signed_by: DETAILS.name,
      given_by_name: sqlValue(`select nullif(btrim(name), '') from public.profiles where id = '${shop.members.staff.id}';`) || null,
      answer: "yes", starts_at: offer.order.bikes[0].starts_at, ends_at: offer.order.bikes[0].ends_at,
      total: 300_000, currency: "THB", decimals: 2, differs: ["name", "nationality", "phone", "email", "address"],
      to_check: true, checked_at: null, checked_by_name: null, erased: false, withdrawn_at: null, withdrawn_by_name: null,
    });
    const text = JSON.stringify(got.agreements[1]).replace("MARKEDname", "");
    expect(text).not.toContain("MARKED");
    for (const key of ["strokes", "random", "phone", "email", "address", "personal_hash", "content"])
      expect([...keysIn(got.agreements)]).not.toContain(key);
    expect(await list(staff(), (await booked(shop)).orderId))
      .toEqual({ ok: true, agreements: [], name_on_order: "Anna Berg", link: null });
  });
  it("one in full: content, details, strokes and the words of its own version; not the random value", async () => {
    const mine = await booked(shop);
    const { id } = await signNow(shop, mine.orderId);
    const got = await view(staff(), id);
    if (!("ok" in got)) throw new Error(got.message);
    expect(got.agreement).toMatchObject({
      id, order_id: mine.orderId, content: stored(id).content, details: DETAILS, strokes: STROKES, texts: full,
      drawing: 2, to_check: false, erased_at: null,
    });
    expect([...keysIn(got)]).not.toContain("random");
  });
  it("new terms later, without the signed language: the old one still shows its own words, in its own language", async () => {
    const mine = await shopWithTerms("agreement-old-terms");
    try {
      const { orderId } = await booked(mine);
      const { id } = await sign(mine, request(orderId, await offerOf(mine, orderId, "th")));
      expect(await save(mine.members.owner.db, mine.id, 1, { en: plain("new") })).toMatchObject({ ok: true });
      expect(await rpc(mine.members.staff.db, "agreement_view", { p_tenant_id: mine.id, p_agreement_id: id }))
        .toMatchObject({ agreement: { language: "th", texts: th } });
      expect(await rpc(mine.members.staff.db, "order_agreements", { p_tenant_id: mine.id, p_order_id: orderId }))
        .toMatchObject({ agreements: [{ id, language: "th", version: 1 }] });
    } finally {
      await deleteTenant(mine);
    }
  });
});

describe("Delete customer", () => {
  it("erases signature, phone, email and address for the customer, one merged into them, and one merged into that one; nobody else's", async () => {
    const [last, middle, kept, stranger] = await Promise.all([1, 2, 3, 4].map(() => person(shop)));
    const signed = [];
    for (const who of [last, middle, kept]) signed.push(await signedBy(who));
    const theirs = await signedBy(stranger);
    must(await mergeInto(shop, middle, last) as Answer);
    must(await mergeInto(shop, kept, middle) as Answer);
    const before = signed.map((s) => stored(s.id));
    const untouched = stored(theirs.id);
    must(await deleteCustomer(shop, kept));
    signed.forEach((s, i) => {
      const { erased_at, ...now } = stored(s.id);
      expect(erased_at).not.toBeNull();
      // Name, nationality, the figures and both hashes stay as they were.
      expect({ ...now, erased_at: null }).toEqual({ ...before[i], ...LEFT });
    });
    expect(stored(theirs.id)).toEqual(untouched);
    expect(await view(staff(), signed[0].id)).toMatchObject({
      agreement: { strokes: null, details: { name: "MARKEDname", nationality: "NO", phone: null, email: null, address: null }, to_check: false },
    });
    expect(await list(staff(), signed[0].orderId)).toMatchObject({ agreements: [{ erased: true, to_check: false }] });
    // Pressed again on what is erased: nothing to check, nothing written.
    const erased = stored(signed[0].id);
    expect(await check(staff(), signed[0].id)).toEqual({ ok: true });
    expect(stored(signed[0].id)).toEqual(erased);
  });
  it("a merged customer isn't deleted by itself, as before: its agreement stays until the kept one goes", async () => {
    const [keep, gone] = [await person(shop), await person(shop)];
    const { id } = await signedBy(gone);
    must(await mergeInto(shop, keep, gone) as Answer);
    const before = stored(id);
    expect(await deleteCustomer(shop, gone)).toMatchObject({ ok: false });
    expect(stored(id)).toEqual(before);
  });
  it("signed under the kept one after the merge: erased too", async () => {
    const [keep, gone] = [await person(shop), await person(shop)];
    must(await mergeInto(shop, keep, gone) as Answer);
    const { id } = await signedBy(keep);
    must(await deleteCustomer(shop, keep));
    expect(stored(id)).toMatchObject(LEFT);
  });
  it("the mark of the delete names nobody once it is done, in the same transaction already", async () => {
    const who = await person(shop);
    await signedBy(who);
    const ran = await inSession(shop.members.owner.id, deleteSql(shop, await deleteRequest(who)), "agreement-mark",
      "select 'mark=' || current_setting('platform.erasing_customer', true);");
    expect(answered(ran)).toMatchObject({ ok: true });
    expect(ran.out.split("\n")).toContain("mark=done");
  });
});

describe("the history", () => {
  it("signed, checked, erased: ids, version, way, who and when, and names of fields; never a typed word, a name or a stroke", async () => {
    const who = await person(shop);
    const { id, orderId } = await signedBy(who, { ...MARKED, email: "" });
    await check(staff(), id);
    must(await deleteCustomer(shop, who));
    const row = stored(id);
    const history = agreementHistory(id);
    expect(history.map((e) => [e.action, e.actor, e.before])).toEqual([
      ["signed", shop.members.staff.id, null], ["checked", shop.members.staff.id, null], ["erased", shop.members.owner.id, null],
    ]);
    expect(history.map((e) => e.after)).toEqual([
      { order_id: orderId, customer_id: who, version: 1, way: "device", given_by: shop.members.staff.id, signed_at: row.signed_at },
      { order_id: orderId, customer_id: who, checked_by: shop.members.staff.id, checked_at: row.checked_at },
      { order_id: orderId, customer_id: who, erased_at: row.erased_at, fields: ["phone", "address", "signature"] },
    ]);
    // The whole shop's history, whatever row it is on.
    expect(sqlValue(`select count(*) from platform.audit_events where tenant_id = '${shop.id}' and
      (before::text like '%MARKED%' or after::text like '%MARKED%' or after::text like '%${STROKES[0].slice(0, 4).join(", ")}%');`)).toBe("0");
  });
  it("the shared audit trigger isn't on the table", () => {
    expect(sqlValue(`select string_agg(tgname, ',' order by tgname) from pg_trigger where tgrelid = 'platform.agreements'::regclass and not tgisinternal;`))
      .toBe("agreements_audit,agreements_guard,agreements_no_truncate");
  });
  it("a refused signature leaves no row in the history", async () => {
    const o = await booked(shop);
    const count = () => sqlValue(`select count(*) from platform.audit_events where tenant_id = '${shop.id}';`);
    const sent = request(o.orderId, await offerOf(shop, o.orderId), { details: { ...MARKED, nationality: "MARKED" } });
    const before = count();
    expect(await sign(shop, sent)).toMatchObject({ ok: false, reason: "invalid" });
    expect(count()).toBe(before);
  });
});
