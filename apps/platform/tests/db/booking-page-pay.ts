/**
 * Shared by the tests of paying when booking (migration 20270101003970): a
 * shop that takes a share, a booking with a price, and the two doors.
 */
import { randomUUID } from "node:crypto";
import { booking, SECRET, tenOClock, type Ask } from "./booking-page";
import { answerOf, callPublic, type Answer } from "./files";
import { anonClient, sqlValue, type TestTenant } from "./helpers";
import { openAccount } from "./payment-books";

export const pays = (shop: TestTenant, pay: "nothing" | "share" | "all", bp = 1000) =>
  sqlValue(`update platform.online_booking_settings
    set pay_now = '${pay}', pay_share_bp = ${pay === "share" ? bp : "null"} where tenant_id = '${shop.id}';`);
export const takesShare = (shop: TestTenant, bp = 1000) => {
  const account = openAccount(shop);
  pays(shop, "share", bp);
  return account;
};

const door = async (fn: string, args: object, secret: string | null = SECRET) =>
  answerOf(await callPublic(anonClient(), fn, { p_secret: secret, ...args }));
export type Stands = Answer & { state?: string; code?: string; paid?: string; look?: string; page_id?: string };
export const stands = (shop: Pick<TestTenant, "slug">, key: string): Promise<Stands> =>
  door("booking_page_standing", { p_shop: shop.slug, p_key: key });
export const stop = (shop: Pick<TestTenant, "slug">, key: string): Promise<Stands> =>
  door("stop_booking_page_payment", { p_shop: shop.slug, p_key: key });
/** The shop's name and place for a key, whether its page is on or not. */
export const shopOf = (shop: Pick<TestTenant, "slug">, key: string): Promise<Answer> =>
  door("booking_page_for_key", { p_shop: shop.slug, p_key: key });
/** What the shop asks for now, as show_booking_page() told our server. */
const shareNow = (shop: TestTenant) => {
  const share = sqlValue(`select platform_private.booking_page_share('${shop.id}');`);
  return share ? Number(share) : null;
};

export type Made = Answer & {
  key: string;
  orderId: string;
  code?: string;
  pay?: { tenant_id: string; order_id: string; share_bp: number; currency: string };
};
/** One booking over `total` satang, `days` from today, as our server sends it. */
export async function payBook(
  shop: TestTenant,
  bike: string,
  { total = 160_000, days = 20, length = 5, share = shareNow(shop), ...ask }:
    { total?: number; days?: number; length?: number; share?: number | null } & Partial<Ask> = {},
): Promise<Made> {
  const [from, to] = [tenOClock(days), tenOClock(days + length)];
  const key = ask.key ?? randomUUID();
  const sent = booking(shop, { bike, from, to, ...ask, key });
  const bikes = ask.bikes ?? 1;
  const answer = await door("book_from_page", {
    p_shop: shop.slug,
    p_booking: {
      ...sent,
      ...(share === null ? {} : { share_bp: share }),
      charges: [
        {
          kind: "booking",
          priced_at: new Date().toISOString(),
          total,
          tax_total: 0,
          rate_groups: [],
          snapshot: { non_taxable: total },
          lines: Array.from({ length: bikes }, (_, rental) => ({
            rental,
            kind: "period",
            product_id: bike,
            product_type: "vehicle",
            period_start: from.toISOString(),
            period_end: to.toISOString(),
            amount: rental === 0 ? total : 0,
          })),
        },
      ],
    },
  });
  const orderId = sqlValue(
    `select id from platform.orders where tenant_id = '${shop.id}' and idempotency_key = '${key}';`,
  );
  return { ...answer, key, orderId } as Made;
}

/** The hold ran out by the clock; nothing has settled it yet. */
export const ranOut = (where: string) =>
  sqlValue(`
    update platform.reservations r set hold_expires_at = now() - interval '1 minute'
      from platform.orders o where o.id = r.booking_id and r.state = 'held' and o.status = 'new' and ${where};
    update platform.orders o set hold_expires_at = now() - interval '1 minute' where o.status = 'new' and ${where};
    update platform_private.payment_pages g set held_until = now() - interval '1 minute'
      from platform.orders o where o.id = g.order_id and ${where};`);
/** Every unpaid hold of the shop is over, and the day's counts start afresh. */
export const afresh = (shop: TestTenant) => {
  ranOut(`o.tenant_id = '${shop.id}'`);
  sqlValue(`delete from platform_private.booking_page_requests where tenant_id = '${shop.id}';`);
};
/** Ten seconds later: the provider may be asked again for this key. */
export const tenSecondsLater = (key: string) =>
  sqlValue(`update platform_private.booking_page_requests set looked_at = looked_at - interval '11 seconds' where key = '${key}';`);
