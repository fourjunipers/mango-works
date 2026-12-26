/**
 * "Withdraw and erase" of an agreement signed by link (migration
 * 20270101004050), and what "Delete customer", a merge and the shop's delete
 * do with links. MARKED words stand for what a stranger typed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  linked, linkRequest, linkRow, listed, make, show, signBy, signedByLink, withAgreementSecret, withdrawAs, withdrawLinkAs,
} from "./agreement-links";
import { deleteCustomer } from "./customer-delete";
import { type Fields } from "./customer-merge";
import { anonClient, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { answer, cancel } from "./order-status";
import { agreementHistory, countOf, DETAILS, rpc, shopWithTerms, signNow, stored } from "./signed-agreements";
import { must } from "./staff-charges";

withAgreementSecret();
let shop: TestTenant;
let other: TestTenant;
beforeAll(async () => {
  [shop, other] = await Promise.all([shopWithTerms("agreement-erase"), shopWithTerms("agreement-erase-2")]);
}, 120_000);
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
}, 120_000);

const MARKED = { name: "MARKEDname", nationality: "NO", phone: "MARKED1", email: "MARKED2@example.test", address: "MARKED3" };
const GONE = { name: null, nationality: null, phone: null, email: null, address: null, strokes: null, random: null };
const view = (id: string) =>
  rpc<Fields>(shop.members.owner.db, "agreement_view", { p_tenant_id: shop.id, p_agreement_id: id });

describe("Withdraw and erase", () => {
  it("removes every typed detail, the name too; the page's content and hashes stay; no typed word is left in the shop's books", async () => {
    const s = await signedByLink(shop, { details: MARKED });
    const before = stored(s.id);
    expect(await withdrawAs(shop.members.manager.db, shop, s.id)).toEqual({ ok: true });
    const after = stored(s.id);
    expect(after).toMatchObject({ ...GONE, withdrawn_by: shop.members.manager.id });
    expect(after.erased_at).toBe(after.withdrawn_at);
    for (const key of ["content", "content_hash", "personal_hash", "signed_at", "given_by", "order_id"])
      expect(after[key], key).toEqual(before[key]);
    const everywhere = sqlValue(`select
      (select jsonb_agg(to_jsonb(a)) from platform.agreements a where tenant_id = '${shop.id}')::text
      || (select jsonb_agg(to_jsonb(e)) from platform.audit_events e where tenant_id = '${shop.id}')::text
      || (select jsonb_agg(to_jsonb(l)) from platform_private.agreement_links l where tenant_id = '${shop.id}')::text;`);
    expect(everywhere).not.toContain("MARKED");
    expect(agreementHistory(s.id).at(-1)).toMatchObject({
      action: "withdrawn", actor: shop.members.manager.id, before: null,
      after: { fields: ["name", "nationality", "phone", "email", "address", "signature"] },
    });
  });

  it("it counts no more: not shown, not drawn; the list says who withdrew it; the link is over, and a new one can be signed", async () => {
    const s = await signedByLink(shop);
    expect(await withdrawAs(shop.members.owner.db, shop, s.id)).toEqual({ ok: true });
    expect(await view(s.id)).toEqual({ ok: false, reason: "not_found" });
    const list = await listed(shop, s.orderId);
    expect(list.agreements).toMatchObject([{ id: s.id, signed_by: null, erased: true, to_check: false }]);
    expect(list.agreements[0].withdrawn_at).not.toBeNull();
    expect(list.link!.state).toBe("withdrawn");
    expect(await show(s.link.secret)).toEqual({ ok: false, reason: "over" });
    expect(await signBy(s.link.secret, s.sent)).toEqual({ ok: false, reason: "over" });
    const next = await make(shop, s.orderId);
    expect(await signBy(next.secret, linkRequest(await show(next.secret)))).toEqual({ ok: true });
    expect(countOf(s.orderId)).toBe(2);
  });

  it("the erased page's key on the order's next link signs nothing, and is never called signed", async () => {
    const s = await signedByLink(shop);
    expect(await withdrawAs(shop.members.owner.db, shop, s.id)).toEqual({ ok: true });
    const next = await make(shop, s.orderId);
    expect(await signBy(next.secret, s.sent)).toEqual({ ok: false, reason: "key_used" });
    expect(linkRow(next.id)).toMatchObject({ ended: null, agreement_id: null });
    expect(await signBy(next.secret, linkRequest(await show(next.secret)))).toEqual({ ok: true });
  });

  it("owners and managers, of this shop, and only what was signed by link; twice is once", async () => {
    const s = await signedByLink(shop);
    expect(await withdrawAs(shop.members.staff.db, shop, s.id)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await withdrawAs(other.members.owner.db, shop, s.id)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await withdrawAs(other.members.owner.db, other, s.id)).toEqual({ ok: false, reason: "not_found" });
    expect(await withdrawAs(anonClient(), shop, s.id)).toMatchObject({ code: "42501" });
    expect(stored(s.id)).toMatchObject({ name: DETAILS.name, withdrawn_at: null });
    const device = await signNow(shop, s.orderId);
    expect(await withdrawAs(shop.members.owner.db, shop, device.id)).toEqual({ ok: false, reason: "not_by_link" });
    expect(await withdrawAs(shop.members.owner.db, shop, s.id)).toEqual({ ok: true });
    const once = stored(s.id);
    expect(await withdrawAs(shop.members.manager.db, shop, s.id)).toEqual({ ok: true });
    expect(stored(s.id)).toEqual(once);
    expect(agreementHistory(s.id).filter((e) => e.action === "withdrawn")).toHaveLength(1);
  });

  it("the guard: not without the function's own mark for this very one, not one signed on the device, and never half", async () => {
    const s = await signedByLink(shop);
    const device = await signNow(shop, s.orderId);
    const by = `withdrawn_at = now(), withdrawn_by = '${shop.members.owner.id}'`;
    const all = `${by}, erased_at = now(), name = null, nationality = null, phone = null, email = null, address = null, strokes = null, random = null`;
    const as = (id: string) => `select set_config('platform.withdrawing_agreement', '${id}', true);`;
    const attempt = (first: string, set: string, id: string) =>
      sql(`begin; ${first} update platform.agreements set ${set} where id = '${id}'; rollback;`).failed;
    expect(attempt("", all, s.id)).toContain("append_only");
    expect(attempt(as(device.id), all, s.id)).toContain("append_only");
    expect(attempt(as(device.id), all, device.id)).toContain("append_only");
    expect(attempt(as(s.id), `${all}, answer = 'yes', content = '{}'`, s.id)).toContain("append_only");
    expect(attempt(as(s.id), all.replace("name = null, ", ""), s.id)).toContain("agreements_withdrawn_check");
    expect(attempt(as(s.id), all.replace("phone = null", "phone = phone"), s.id)).not.toBe("");
    expect(attempt(as(s.id), all, s.id)).toBe("");
  });
});

describe("Withdraw a link", () => {
  it("staff may; a signed one can't be; twice is once; another shop's is not found", async () => {
    const s = await linked(shop);
    expect(await withdrawLinkAs(other.members.owner.db, shop, s.link.id)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await withdrawLinkAs(other.members.owner.db, other, s.link.id)).toEqual({ ok: false, reason: "not_found" });
    expect((await show(s.link.secret)).ok).toBe(true);
    expect(await withdrawLinkAs(shop.members.staff.db, shop, s.link.id)).toEqual({ ok: true });
    const once = linkRow(s.link.id);
    expect(once).toMatchObject({ ended: "withdrawn", ended_by: shop.members.staff.id });
    expect(await withdrawLinkAs(shop.members.owner.db, shop, s.link.id)).toEqual({ ok: true });
    expect(linkRow(s.link.id)).toEqual(once);
    const signed = await signedByLink(shop);
    expect(await withdrawLinkAs(shop.members.staff.db, shop, signed.link.id)).toEqual({ ok: false, reason: "signed" });
  });
});

describe("Delete customer and the shop's delete", () => {
  it("Delete customer erases what was typed by link, and keeps the name; withdrawing it afterwards takes the name too", async () => {
    const s = await signedByLink(shop, { details: MARKED }, { charge: 0 });
    must(await answer(cancel(shop.members.staff.db, shop, s.orderId)));
    expect(await deleteCustomer(shop, s.customer)).toMatchObject({ ok: true });
    const erased = stored(s.id);
    expect(erased).toMatchObject({ name: "MARKEDname", phone: null, strokes: null, withdrawn_at: null });
    expect(await withdrawAs(shop.members.owner.db, shop, s.id)).toEqual({ ok: true });
    expect(stored(s.id)).toMatchObject({ ...GONE, erased_at: erased.erased_at });
  });
  it("a shop's delete takes its links along", async () => {
    const mine = await shopWithTerms("agreement-link-shop");
    const s = await signedByLink(mine);
    await deleteTenant(mine);
    expect(sqlValue(`select count(*) from platform_private.agreement_links where id = '${s.link.id}';`)).toBe("0");
  });
});
