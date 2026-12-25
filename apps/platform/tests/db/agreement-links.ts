/**
 * Shared by the agreement link's tests (migration
 * 20270101003840_platform_agreement_link): our server's secret, the two
 * doors as our server calls them, and staff's three functions.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll } from "vitest";
import type { Fields } from "./customer-merge";
import { callPublic, newSecret, sha256 } from "./files";
import { anonClient, type Db, sqlValue, type TestTenant } from "./helpers";
import { between } from "./order-status";
import { booked, type Failed, type Offer, request, rpc, type Signed } from "./signed-agreements";

export const SECRET = newSecret();
export const putAgreementSecret = (secret: string, slot: 1 | 2 = 2) =>
  sqlValue(`insert into platform_private.server_secrets (name, slot, secret_hash)
    values ('agreement', ${slot}, decode('${sha256(secret)}', 'hex'))
    on conflict (name, slot) do update set secret_hash = excluded.secret_hash;`);

/** Puts SECRET in slot 2 for the file, and takes it out at the end. */
export function withAgreementSecret() {
  beforeAll(() => void putAgreementSecret(SECRET));
  afterAll(() => void sqlValue(`delete from platform_private.server_secrets where name = 'agreement' and slot = 2;`));
}

/** One network address, as our server sends it. A new one for whoever wants no part in another test's count. */
export const address = () => randomBytes(32).toString("hex");

export type Shown = { ok: boolean; state?: string; reason?: string } & Partial<Offer>;
export type Made = { ok: boolean; reason?: string; id: string; secret: string; until: string };

export const showCall = (link: string | null, from = address(), secret: string | null = SECRET) =>
  callPublic(anonClient(), "show_agreement_link", { p_secret: secret, p_link: link, p_address: from });
export async function show(link: string | null, from = address()): Promise<Shown> {
  const { data, error } = await showCall(link, from);
  if (error) throw new Error(`show_agreement_link: ${error.code} ${error.message}`);
  return data as Shown;
}
export const signCall = (link: string, sent: unknown, from = address(), secret: string | null = SECRET) =>
  callPublic(anonClient(), "sign_agreement_link", { p_secret: secret, p_link: link, p_address: from, p_request: sent });
export async function signBy(link: string, sent: unknown, from = address()): Promise<Signed> {
  const { data, error } = await signCall(link, sent, from);
  if (error) throw new Error(`sign_agreement_link: ${error.code} ${error.message}`);
  return data as unknown as Signed;
}

/** What the page sends: as on the shop's device, without the order's id. */
export function linkRequest(shown: Shown, more: Fields = {}): Fields {
  const { order_id: _order, ...sent } = request("", shown as Offer, more);
  return sent;
}

export const makeAs = (db: Db, shop: TestTenant, orderId: string) =>
  rpc<Made>(db, "make_agreement_link", { p_tenant_id: shop.id, p_order_id: orderId });
export async function make(shop: TestTenant, orderId: string): Promise<Made> {
  const got = await makeAs(shop.members.staff.db, shop, orderId);
  if (!("ok" in got) || !got.ok) throw new Error(`No link: ${JSON.stringify(got)}`);
  return got;
}
type Plain = { ok: boolean; reason?: string } | Failed;
export const withdrawLinkAs = (db: Db, shop: TestTenant, id: string) =>
  rpc<Plain>(db, "withdraw_agreement_link", { p_tenant_id: shop.id, p_link_id: id });
export const withdrawAs = (db: Db, shop: TestTenant, id: string) =>
  rpc<Plain>(db, "withdraw_agreement", { p_tenant_id: shop.id, p_agreement_id: id });

export type Listed = {
  agreements: Record<string, unknown>[];
  name_on_order: string | null;
  link: { id: string; state: string; until: string; made_at: string; made_by_name: string | null } | null;
};
export async function listed(shop: TestTenant, orderId: string): Promise<Listed> {
  return (await rpc<Listed>(shop.members.staff.db, "order_agreements", {
    p_tenant_id: shop.id, p_order_id: orderId,
  })) as Listed;
}

export const linkRow = (id: string) =>
  JSON.parse(sqlValue(`select to_jsonb(l) from platform_private.agreement_links l where id = '${id}';`)) as Fields;

/** A booked order whose pickup is still to come, so that a link can be made: from 2 hours on, for a day. */
export async function toCome(shop: TestTenant, options: Parameters<typeof booked>[1] = {}) {
  const { start, end } = between(120, 24 * 60 + 120);
  return booked(shop, { ...options, rentals: (options.rentals ?? [{}]).map((r) => ({ from: start, to: end, ...r })) });
}
/** An order and its link, ready to be signed. */
export async function linked(shop: TestTenant, options: Parameters<typeof booked>[1] = {}) {
  const o = await toCome(shop, options);
  const link = await make(shop, o.orderId);
  return { ...o, customer: o.customer!, link };
}
/** Shown and signed in one go; it must be taken. Gives the agreement's id and what was sent. */
export async function signedByLink(shop: TestTenant, more: Fields = {}, options: Parameters<typeof booked>[1] = {}) {
  const s = await linked(shop, options);
  const sent = linkRequest(await show(s.link.secret), more);
  const got = await signBy(s.link.secret, sent);
  if (!got.ok) throw new Error(`Not signed: ${JSON.stringify(got)}`);
  return { ...s, sent, id: String(linkRow(s.link.id).agreement_id) };
}
