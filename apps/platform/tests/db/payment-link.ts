/**
 * Shared by the payment link's tests (migration 20270101003980): the staff's
 * three calls, the customer's press as the site makes it (lib/payments/link.ts),
 * and time that goes by.
 */
import { randomBytes } from "node:crypto";
import { pressLink, type Pressed } from "@/lib/payments/link";
import { sqlValue, type Db, type TestTenant } from "./helpers";
import type { TestEngine } from "./payment-engine";

export type Link = {
  id: string;
  secret: string;
  part: "open" | "share" | "amount";
  share_bp: number | null;
  state: "pay" | "checking" | "paid" | "nothing" | "over";
  amount: number;
  ends_at: string;
};
export type LinkAnswer = {
  ok: boolean;
  reason?: string;
  available?: boolean;
  open?: number;
  total?: number;
  paid?: number;
  currency?: string;
  link?: Link | null;
};

async function call(db: Db, fn: string, args: object): Promise<LinkAnswer> {
  const { data, error } = await db.rpc(fn as never, args as never);
  if (error) throw new Error(`${error.code} ${error.message}`);
  return data as unknown as LinkAnswer;
}

const staffOf = (shop: TestTenant) => shop.members.staff.db;

export const makes = (shop: TestTenant, orderId: string, ask: object = { part: "open" }, db = staffOf(shop)) =>
  call(db, "make_payment_link", { p_tenant_id: shop.id, p_request: { order_id: orderId, ...ask } });

/** A link that must have been made. */
export async function link(shop: TestTenant, orderId: string, ask: object = { part: "open" }): Promise<Link> {
  const answer = await makes(shop, orderId, ask);
  if (!answer.ok || !answer.link) throw new Error(JSON.stringify(answer));
  return answer.link;
}

export const seen = (shop: TestTenant, orderId: string, linkId: string | null = null, db = staffOf(shop)) =>
  call(db, "payment_link", { p_tenant_id: shop.id, p_order_id: orderId, p_link_id: linkId });

export const withdraws = (shop: TestTenant, linkId: string, db = staffOf(shop)) =>
  call(db, "withdraw_payment_link", { p_tenant_id: shop.id, p_link_id: linkId });

/** Somebody at an internet address of their own, as our server tells the database: a keyed hash. */
export const visitor = () => randomBytes(32).toString("hex");

export const press = (engine: TestEngine, secret: string, who = visitor()): Promise<Pressed> =>
  pressLink(engine, secret, "en", who, { waitsMs: [50, 200] });

/** A minute goes by for every count of tries. */
export const minutePasses = () =>
  sqlValue(`update platform_private.tries set began_at = began_at - interval '61 seconds';`);

/** `days` days go by: for the link, and for the pages that were opened from it. */
export const daysPass = (orderId: string, days: number) =>
  sqlValue(`
    update platform_private.payment_links set made_at = made_at - interval '${days} days',
      ends_at = ends_at - interval '${days} days' where order_id = '${orderId}';
    update platform_private.payment_pages set created_at = created_at - interval '${days} days',
      closes_at = closes_at - interval '${days} days' where order_id = '${orderId}';`);

/** [why it ended, or null while it lives], oldest first. */
export const endsOf = (orderId: string) =>
  JSON.parse(
    sqlValue(`select coalesce(jsonb_agg(l.ended_why order by l.made_at), '[]')
      from platform_private.payment_links l where l.order_id = '${orderId}';`),
  ) as (string | null)[];

/** Pages somebody could still pay on. */
export const payable = (orderId: string) =>
  JSON.parse(
    sqlValue(`select coalesce(jsonb_agg(g.amount order by g.created_at), '[]') from platform_private.payment_pages g
      where g.order_id = '${orderId}' and (g.state is null and g.never_opened_at is null
        or g.state in ('awaiting_customer', 'processing')) and g.closes_at > now();`),
  ) as number[];
