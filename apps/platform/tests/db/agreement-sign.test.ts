/**
 * Signing (migration 20270101003700, sign_agreement()): what stops it, what
 * is stored, word for word and by its hashes, the cover question, and the
 * same key again. The races are in agreement-races.test.ts, what happens
 * afterwards in agreement-afterwards.test.ts.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { full, plain, save } from "./agreement-terms";
import { deleteCustomer } from "./customer-delete";
import { baht, person, THAILAND } from "./customer-merge";
import {
  anonClient, createTenant, deleteTenant, serviceClient, sql, sqlValue, type TestTenant,
} from "./helpers";
import { answer, between, cancel, runOut } from "./order-status";
import {
  booked, countOf, DETAILS, offerOf, RECORD, request, run, shopWithTerms, sign, signAs, signNow, stored,
  STROKES, th, whileCovered,
} from "./signed-agreements";
import { must, pay } from "./staff-charges";

let shop: TestTenant;
let other: TestTenant;
const staff = () => shop.members.staff.db;

beforeAll(async () => {
  [shop, other] = await Promise.all([shopWithTerms("agreement-sign"), shopWithTerms("agreement-sign-2")]);
}, 120_000);
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
}, 120_000);

/** Refused as `reason`, with nothing stored. */
async function refused(orderId: string, sent: Record<string, unknown>, expected: Record<string, unknown>) {
  expect(await sign(shop, sent), JSON.stringify(expected)).toEqual({ ok: false, ...expected });
  expect(countOf(orderId)).toBe(0);
}

describe("what is stored", () => {
  it("the very offer that was compared, the ticks and the answer word for word, who and when", async () => {
    const o = await booked(shop);
    const offer = await offerOf(shop, o.orderId);
    const sent = request(o.orderId, offer);
    const got = await sign(shop, sent);
    expect(got).toEqual({ ok: true, id: got.id, signed_at: got.signed_at, differs: [] });
    const row = stored(got.id);
    expect(row).toMatchObject({
      tenant_id: shop.id, order_id: o.orderId, customer_id: o.customer, language: "en", way: "device", drawing: 2,
      answer: "no", ...DETAILS, strokes: STROKES, page_key: sent.key, given_by: shop.members.staff.id,
      differs: [], checked_at: null, checked_by: null, erased_at: null,
    });
    expect(Math.abs(Date.parse(row.signed_at as string) - Date.now())).toBeLessThan(60_000);
    expect(row.content).toEqual({
      order: offer.order,
      terms: { version: 1, format: 1, hash: offer.terms.hash, language: "en" },
      ticks: full.ticks,
      cover: { answer: "no", question: full.question!.ask, chosen: full.question!.no },
    });
    // Letter for letter as the database wrote it, not only equal as JSON.
    expect(sqlValue(`select (content -> 'order')::text = (platform_private.agreement_offer_core('${shop.id}', '${o.orderId}') -> 'order')::text
      from platform.agreements where id = '${got.id}';`)).toBe("t");
    expect(sqlValue(`select version from platform.agreement_versions where id = '${row.version_id}';`)).toBe("1");
  });

  it("both hashes can be worked out again from the row alone; one letter more is another hash", async () => {
    const o = await booked(shop);
    const { id } = await signNow(shop, o.orderId, { details: { ...DETAILS, email: null, address: "" } });
    const personal = `jsonb_build_object('name', name || '', 'nationality', nationality, 'phone', phone,
      'email', email, 'address', address, 'strokes', strokes, 'random', random)`;
    const check = (content: string, details: string) => sqlValue(`
      select (sha256(convert_to((${content})::text, 'UTF8')) = content_hash)::text || ' '
        || (sha256(convert_to((${details})::text, 'UTF8')) = personal_hash)::text
      from platform.agreements where id = '${id}';`);
    expect(check("content", personal)).toBe("true true");
    expect(check("content || '{\"x\": 1}'", personal.replace("name || ''", "name || '.'"))).toBe("false false");
    expect(sqlValue(`select length(random) from platform.agreements where id = '${id}';`)).toBe("64");
    expect(stored(id)).toMatchObject({ email: null, address: null, differs: ["email", "address"] });
  });

  it("in the other language: its ticks, its question and its answer", async () => {
    const o = await booked(shop);
    const got = await sign(shop, request(o.orderId, await offerOf(shop, o.orderId, "th")));
    expect(stored(got.id)).toMatchObject({
      language: "th", answer: "no",
      content: { terms: { language: "th" }, ticks: th.ticks, cover: { answer: "no", question: th.question!.ask, chosen: th.question!.no } },
    });
  });

  it("terms without ticks and without a question: not asked, and an answer sent along is one too much", async () => {
    const mine = await createTenant("agreement-no-question", THAILAND);
    try {
      await save(mine.members.owner.db, mine.id, 0, { en: plain("terms") });
      const o = await booked(mine);
      const sent = request(o.orderId, await offerOf(mine, o.orderId));
      expect(sent).toMatchObject({ ticks: [], cover: null });
      expect(await sign(mine, { ...sent, cover: "yes" })).toEqual({ ok: false, reason: "invalid", field: "cover" });
      const { id } = await sign(mine, sent);
      expect(stored(id)).toMatchObject({
        answer: "not_asked", content: { ticks: [], cover: { answer: "not_asked", question: null, chosen: null } },
      });
    } finally {
      await deleteTenant(mine);
    }
  });

  it("a later new name, plate, price or legal address changes nothing that was signed", async () => {
    const mine = await shopWithTerms("agreement-frozen");
    try {
      const o = await booked(mine);
      const { id } = await signNow(mine, o.orderId);
      const before = stored(id);
      expect(before.content.order).toMatchObject({
        number: Number(sqlValue(`select number from platform.orders where id = '${o.orderId}';`)),
        shop: { name: sqlValue(`select name from platform.tenants where id = '${mine.id}';`) },
      });
      run(`update platform.tenants set name = 'Another name' where id = '${mine.id}';
        update platform.products set name = 'Another bike' where id = '${o.products[0]}';
        update platform.units set plate = 'OTHER-1' where id = '${o.unitIds[0][0]}';
        update platform.locations set name = 'Another place', address = 'Elsewhere' where id = '${mine.locationId}';`);
      await save(mine.members.owner.db, mine.id, 1, { en: plain("other terms") });
      must(await answer(cancel(mine.members.staff.db, mine, o.orderId)));
      expect(stored(id)).toEqual(before);
    } finally {
      await deleteTenant(mine);
    }
  });

  it("names our font can't print are signed as they are", async () => {
    const o = await booked(shop);
    run(`update platform.products set name = 'Хонда 本田 😀' where id = '${o.products[0]}';`);
    const { id } = await signNow(shop, o.orderId);
    expect(stored(id).content.order.bikes[0].name).toBe("Хонда 本田 😀");
  });

  it("the fields that differ from the record are named, to be checked", async () => {
    const o = await booked(shop, { customer: await person(shop, { ...RECORD, phone: "081 234 5678", email: "old@example.test" }) });
    expect((await signNow(shop, o.orderId)).differs).toEqual(["email"]);
    // The record stays as it is: that is Check and save's to change.
    expect(sqlValue(`select email from platform.customers where id = '${o.customer}';`)).toBe("old@example.test");
  });

  it("signed again with a new page: a second agreement beside the first", async () => {
    const o = await booked(shop);
    await signNow(shop, o.orderId);
    await signNow(shop, o.orderId);
    expect(countOf(o.orderId)).toBe(2);
  });
});

describe("a changed order, and changed terms", () => {
  it("another price: order_changed with the new offer; that one can be signed", async () => {
    const o = await booked(shop);
    const sent = request(o.orderId, await offerOf(shop, o.orderId));
    run(`update platform.units set plate = 'NEW-${randomUUID().slice(0, 5)}' where id = '${o.unitIds[0][0]}';`);
    const now = await offerOf(shop, o.orderId);
    await refused(o.orderId, sent, { reason: "order_changed", offer: now });
    expect((await sign(shop, request(o.orderId, now))).ok).toBe(true);
  });
  it("a payment and a note while the customer reads don't stop it", async () => {
    const o = await booked(shop);
    const sent = request(o.orderId, await offerOf(shop, o.orderId));
    await pay(shop, o.orderId, baht(3_000));
    run(`update platform.orders set notes = 'x' where id = '${o.orderId}';`);
    expect((await sign(shop, sent)).ok).toBe(true);
  });
  it("new terms while reading: terms_changed with the new offer, then the second Sign goes through; both changed: order_changed", async () => {
    const mine = await shopWithTerms("agreement-new-terms");
    try {
      const o = await booked(mine);
      const old = await offerOf(mine, o.orderId, "th");
      await save(mine.members.owner.db, mine.id, 1, { en: plain("new") });
      const now = await offerOf(mine, o.orderId, "th");
      expect(now.terms).toMatchObject({ version: 2, language: "en" });
      const got = await sign(mine, request(o.orderId, old));
      expect(got).toEqual({ ok: false, reason: "terms_changed", offer: now });
      run(`update platform.products set name = 'Renamed' where id = '${o.products[0]}';`);
      expect(await sign(mine, request(o.orderId, old))).toEqual({
        ok: false, reason: "order_changed", offer: await offerOf(mine, o.orderId, "th"),
      });
      expect(countOf(o.orderId)).toBe(0);
      const last = await offerOf(mine, o.orderId, "th");
      expect((await sign(mine, request(o.orderId, last))).ok).toBe(true);
    } finally {
      await deleteTenant(mine);
    }
  });
  it("an online order whose hold ran out: order_changed, no offer, and the order is as before", async () => {
    const { start: from, end: to } = between(1_440, 2_880);
    const o = await booked(shop, { action: "hold", rentals: [{ from, to }] });
    const sent = request(o.orderId, await offerOf(shop, o.orderId));
    runOut(o.orderId);
    run(`begin; set local session_replication_role = replica; update platform.orders set channel = 'booking_page' where id = '${o.orderId}'; commit;`);
    const before = sqlValue(`select to_jsonb(o) from platform.orders o where id = '${o.orderId}';`);
    await refused(o.orderId, sent, { reason: "order_changed" });
    expect(sqlValue(`select to_jsonb(o) from platform.orders o where id = '${o.orderId}';`)).toBe(before);
  });
  it("canceled, without a customer, a deleted customer, another shop's order: refused", async () => {
    const o = await booked(shop);
    const sent = request(o.orderId, await offerOf(shop, o.orderId));
    must(await answer(cancel(staff(), shop, o.orderId)));
    await refused(o.orderId, sent, { reason: "order_canceled" });
    const nobody = await booked(shop, { customer: null });
    await refused(nobody.orderId, { ...sent, order_id: nobody.orderId }, { reason: "no_customer" });
    must(await deleteCustomer(shop, o.customer!));
    run(`begin; set local session_replication_role = replica;
      update platform.orders set status = 'booked', canceled_at = null, cancelled_by = null, cancel_reason = null where id = '${o.orderId}'; commit;`);
    await refused(o.orderId, sent, { reason: "customer_deleted" });
    const theirs = await booked(other);
    await refused(theirs.orderId, request(theirs.orderId, await offerOf(other, theirs.orderId)), { reason: "not_found" });
  });
});

describe("nothing missing, nothing too much", () => {
  it("a tick too few, one too many, a false one; an answer that isn't there", async () => {
    const o = await booked(shop);
    const offer = await offerOf(shop, o.orderId);
    for (const ticks of [[true], [true, true, true], [true, false], [], [1, 1], ["true", "true"]])
      await refused(o.orderId, request(o.orderId, offer, { ticks }), { reason: "invalid", field: "ticks" });
    await refused(o.orderId, request(o.orderId, offer, { cover: null }), { reason: "invalid", field: "cover" });
  });
  it("a version there isn't, a language it lacks", async () => {
    const o = await booked(shop);
    const offer = await offerOf(shop, o.orderId);
    await refused(o.orderId, request(o.orderId, offer, { version: 9 }), { reason: "invalid", field: "version" });
    await refused(o.orderId, request(o.orderId, offer, { language: "sv" }), { reason: "invalid", field: "language" });
  });
  it("name, nationality or phone missing, a letter that can't be printed, 201 letters: the field by name", async () => {
    const o = await booked(shop);
    const offer = await offerOf(shop, o.orderId);
    const cases: [string, unknown, string][] = [
      ["name", "", "missing"], ["nationality", null, "missing"], ["phone", " ", "missing"],
      ["name", "Анна", "letters"], ["address", "安娜", "letters"], ["email", "😀@example.test", "letters"],
      ["name", "a\u202eb", "letters"], ["name", "a\tb", "letters"], ["name", "a".repeat(201), "too_long"],
      ["nationality", "Sweden", "form"], ["email", "anna", "form"],
    ];
    for (const [field, value, why] of cases)
      await refused(o.orderId, request(o.orderId, offer, { details: { ...DETAILS, [field]: value } }), { reason: "invalid", field, why });
    expect((await sign(shop, request(o.orderId, offer, {
      details: { ...DETAILS, name: "a".repeat(200), address: "Room\t1\nBeach", email: undefined },
    }))).ok).toBe(true);
  });
  it("no signature, or one too small, too long or misshapen", async () => {
    const o = await booked(shop);
    const offer = await offerOf(shop, o.orderId);
    const cases: [unknown, string][] = [
      [null, "missing"], [[], "missing"], [[[1, 1, 2, 2]], "too_small"], [[["x", 1]], "form"],
      [Array(201).fill(STROKES[0]), "too_large"],
    ];
    for (const [strokes, why] of cases)
      await refused(o.orderId, request(o.orderId, offer, { strokes }), { reason: "invalid", field: "strokes", why });
  });
  it("a customer sent along, any other unknown key, a missing one or another shape: invalid_request, and nothing typed comes back", async () => {
    const o = await booked(shop);
    const sent = request(o.orderId, await offerOf(shop, o.orderId), { details: { ...DETAILS, name: "MARKED" } });
    const without = (key: string) => Object.fromEntries(Object.entries(sent).filter(([k]) => k !== key));
    for (const wrong of [
      { ...sent, customer_id: o.customer }, { ...sent, tenant_id: shop.id }, { ...sent, passport_number: "MARKED" },
      ...Object.keys(sent).map(without),
      { ...sent, key: "MARKED" }, { ...sent, key: null }, { ...sent, version: "1" }, { ...sent, version: 1.5 },
      { ...sent, cover: "MARKED" }, { ...sent, cover: true }, { ...sent, ticks: { a: "MARKED" } }, { ...sent, language: 1 },
      { ...sent, order_hash: null }, { ...sent, details: "MARKED" }, { ...sent, details: { ...DETAILS, customer_id: "MARKED" } },
      null, "MARKED", [sent],
    ]) {
      const got = await staff().rpc("sign_agreement" as never, { p_tenant_id: shop.id, p_request: wrong } as never);
      expect(got.error, JSON.stringify(wrong)).toMatchObject({ code: "22023", message: "invalid_request" });
      expect(JSON.stringify(got.error)).not.toContain("MARKED");
    }
    expect(countOf(o.orderId)).toBe(0);
  });
  it("another shop's member, a mechanic: not_allowed; signed out and the server: no right", async () => {
    const o = await booked(shop);
    const sent = request(o.orderId, await offerOf(shop, o.orderId));
    for (const db of [shop.members.mechanic.db, other.members.owner.db])
      expect(await signAs(db, shop, sent)).toEqual({ ok: false, reason: "not_allowed" });
    for (const db of [anonClient(), serviceClient()])
      expect(await signAs(db, shop, sent)).toMatchObject({ code: "42501" });
    expect(countOf(o.orderId)).toBe(0);
    for (const role of ["owner", "manager"] as const)
      expect(await signAs(shop.members[role].db, shop, { ...sent, key: randomUUID() }), role).toMatchObject({ ok: true });
  });
});

describe("the cover question", () => {
  it("yes and no are both stored with their words", async () => {
    const o = await booked(shop);
    const { id } = await signNow(shop, o.orderId, { cover: "yes" });
    expect(stored(id)).toMatchObject({
      answer: "yes", content: { cover: { answer: "yes", question: full.question!.ask, chosen: full.question!.yes } },
    });
  });
  it("cover on the order: added while reading is order_changed; then an answer is refused, and 'on the order' and the line's mark are stored", async () => {
    const o = await booked(shop);
    const before = request(o.orderId, await offerOf(shop, o.orderId));
    await whileCovered(shop, async () => {
      const offer = await offerOf(shop, o.orderId);
      expect(offer.order.cover).toBe(true);
      expect(await sign(shop, before)).toEqual({ ok: false, reason: "order_changed", offer });
      await refused(o.orderId, request(o.orderId, offer, { cover: "yes" }), { reason: "invalid", field: "cover" });
      const got = await sign(shop, request(o.orderId, offer));
      expect(stored(got.id)).toMatchObject({
        answer: "on_order",
        content: { order: { cover: true, lines: [{ cover: true }] }, cover: { answer: "on_order", question: null, chosen: null } },
      });
    });
    expect((await offerOf(shop, o.orderId)).order.cover).toBe(false);
  });
});

describe("the same key", () => {
  it("sent twice: one agreement, the first answer again, whatever became of the order and the terms", async () => {
    const o = await booked(shop);
    const sent = request(o.orderId, await offerOf(shop, o.orderId));
    const first = await sign(shop, sent);
    expect(await sign(shop, sent)).toEqual({ ...first, repeat: true });
    // Spaces around a detail are the same detail.
    expect(await sign(shop, { ...sent, details: { ...DETAILS, name: " Anna Berg " } })).toEqual({ ...first, repeat: true });
    run(`update platform.products set name = 'Renamed' where id = '${o.products[0]}';`);
    must(await answer(cancel(staff(), shop, o.orderId)));
    expect(await sign(shop, sent)).toEqual({ ...first, repeat: true });
    expect(countOf(o.orderId)).toBe(1);
  });
  it("with another version, language, hash, answer, tick, detail or stroke: key_used, each by itself", async () => {
    const o = await booked(shop);
    const sent = request(o.orderId, await offerOf(shop, o.orderId));
    const { id } = await sign(shop, sent);
    const before = stored(id);
    const changes: Record<string, unknown>[] = [
      { version: 2 }, { language: "th" }, { order_hash: "0".repeat(64) }, { cover: "yes" }, { cover: null },
      { ticks: [true] }, { ticks: [true, false] },
      ...Object.entries({ name: "Anna Bergh", nationality: "NO", phone: "+66812345679", email: "b@example.test", address: "" })
        .map(([k, v]) => ({ details: { ...DETAILS, [k]: v } })),
      { details: { ...DETAILS, name: "" } },
      { strokes: [STROKES[0], [150, 55, 210, 51]] }, { strokes: [] },
    ];
    for (const change of changes)
      expect(await sign(shop, { ...sent, ...change }), JSON.stringify(change)).toEqual({ ok: false, reason: "key_used" });
    expect(countOf(o.orderId)).toBe(1);
    expect(stored(id)).toEqual(before);
  });
  it("after Delete customer: signed, and nothing is stored again", async () => {
    const o = await booked(shop, { charge: 0 });
    const sent = request(o.orderId, await offerOf(shop, o.orderId));
    const first = await sign(shop, sent);
    must(await answer(cancel(staff(), shop, o.orderId)));
    must(await deleteCustomer(shop, o.customer!));
    const erased = stored(first.id);
    expect(await sign(shop, sent)).toEqual({ ...first, repeat: true });
    expect(stored(first.id)).toEqual(erased);
    expect(erased).toMatchObject({ phone: null, strokes: null });
    expect(countOf(o.orderId)).toBe(1);
  });
  it("the same key on another order is its own", async () => {
    const [a, b] = [await booked(shop), await booked(shop)];
    const key = randomUUID();
    await signNow(shop, a.orderId, { key });
    await signNow(shop, b.orderId, { key });
    expect([countOf(a.orderId), countOf(b.orderId)]).toEqual([1, 1]);
  });
});

describe("no typed word in an error", () => {
  it("even the table's own refusal is never reached: every value the door takes fits it", async () => {
    // A row the constraints would refuse prints itself in Postgres' DETAIL.
    const o = await booked(shop);
    const offer = await offerOf(shop, o.orderId);
    const got = await signAs(staff(), shop, request(o.orderId, offer, {
      details: { name: "MARKED", nationality: "SE", phone: "MARKED", email: "MARKED@example.test", address: "MARKED" },
      cover: "no", ticks: [true, true],
    }));
    expect(got).toMatchObject({ ok: true });
    expect(JSON.stringify(got)).not.toContain("MARKED");
    const direct = sql(`update platform.agreements set name = 'x' where order_id = '${o.orderId}';`).failed;
    expect(direct).toContain("append_only");
    expect(direct).not.toContain("MARKED");
  });
});
