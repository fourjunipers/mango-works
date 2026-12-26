/**
 * Shared by the booking page's tests (migration 20270101003900): the page's
 * secret, a shop whose page is on, its bikes and extras, and the two doors
 * called as our server calls them.
 *
 * THE SECRET. As file storage's and the payment books' tests: each file puts
 * its own random secret in slot 2 of platform_private.server_secrets and
 * takes it out again, so it never meets the value of a real site.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll } from "vitest";
import { answerOf, callPublic, newSecret, sha256, type Answer, type Called } from "./files";
import { anonClient, sql, sqlValue, type TestTenant } from "./helpers";
import { name, vehicle } from "./order-status";

export const SECRET = newSecret();
export const THAI = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
export const DAY = 24 * 60;

export const putBookingSecret = (secret: string, slot: 1 | 2 = 2) =>
  sqlValue(
    `insert into platform_private.server_secrets (name, slot, secret_hash)
     values ('booking', ${slot}, decode('${sha256(secret)}', 'hex'))
     on conflict (name, slot) do update set secret_hash = excluded.secret_hash;`,
  );

/** Puts SECRET in slot 2 for the file, and takes it out at the end. */
export function withBookingSecret() {
  beforeAll(() => void putBookingSecret(SECRET));
  afterAll(
    () =>
      void sqlValue(
        `delete from platform_private.server_secrets where name = 'booking' and slot = 2;`,
      ),
  );
}

/** As our server calls: no person, the anon token, the secret. */
export const server = (
  fn: "show_booking_page" | "book_from_page" | "booking_page_photo",
  args: object,
  secret: string | null = SECRET,
): Promise<Called> => callPublic(anonClient(), fn, { p_secret: secret, ...args });

/** Switches the page on, with a time between and a notice, as Settings does. */
export function pageOn(
  shop: TestTenant,
  { between = 0, notice = 0, on = true }: { between?: number | null; notice?: number | null; on?: boolean } = {},
) {
  sqlValue(`
    update platform.tenants set buffer_after_minutes = ${between ?? "null"} where id = '${shop.id}';
    update platform.locations set min_notice_hours = ${notice ?? "null"} where id = '${shop.locationId}';
    insert into platform.online_booking_settings (tenant_id, enabled) values ('${shop.id}', ${on})
      on conflict (tenant_id) do update set enabled = excluded.enabled;
    delete from platform.location_hours where location_id = '${shop.locationId}';
    insert into platform.location_hours (tenant_id, location_id, weekday, open, close)
      select '${shop.id}', '${shop.locationId}', d, '09:00', '18:00' from generate_series(0, 6) d;`);
}

/** Gives a product a price: so much a day, or fixed for a service. */
export function price(shop: TestTenant, product: string, type: string, amount: number, deposit?: number) {
  sqlValue(`
    insert into platform.product_pricing
      (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period, deposit)
    values ('${product}', '${shop.id}', '${type}', '${shop.currency}',
      '${type === "service" ? "fixed" : "per_period"}', ${amount},
      ${type === "service" ? "null" : "'day'"}, ${deposit ?? "null"})
    on conflict (product_id) do update set pricing_method = excluded.pricing_method,
      price_amount = excluded.price_amount, price_period = excluded.price_period,
      deposit = excluded.deposit;`);
}

/** A model of `count` bikes that can be booked online, ฿260 a day. */
export async function onlineBike(
  shop: TestTenant,
  count = 1,
  { ticked = true, amount = 26000, after }: { ticked?: boolean; amount?: number | null; after?: number } = {},
) {
  const bike = await vehicle(shop, count, after === undefined ? {} : { after });
  sqlValue(`update platform.products set bookable_online = ${ticked} where id = '${bike.id}';`);
  if (amount !== null) price(shop, bike.id, "vehicle", amount, 200000);
  return bike;
}

/** A gear or service product offered with `bike` (null: with every vehicle). */
export async function extra(
  shop: TestTenant,
  bike: string | null,
  {
    type = "service",
    included = 0,
    max = null,
    amount = 20000,
    stock = 0,
    cover = false,
    where = false,
  }: {
    type?: "gear" | "service";
    included?: number;
    max?: number | null;
    amount?: number;
    stock?: number;
    cover?: boolean;
    /** "Ask where to bring it". */
    where?: boolean;
  } = {},
) {
  const { data, error } = await shop.members.owner.db.rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: type,
    p_name: name(cover ? "Damage cover" : type === "gear" ? "Helmet" : "Delivery"),
    p_track_units: false,
    ...(type === "gear" ? { p_quantities: [{ location_id: shop.locationId, quantity: stock }] } : {}),
  } as never);
  if (error) throw new Error(error.message);
  const id = data as unknown as string;
  price(shop, id, type, amount);
  if (cover || where)
    sqlValue(`update platform.products set damage_cover = ${cover}, asks_where_to = ${where} where id = '${id}';`);
  link(shop, bike, id, type, { included, max });
  return id;
}

export function link(
  shop: TestTenant,
  bike: string | null,
  extraId: string,
  type: "gear" | "service",
  { included = 0, max = null }: { included?: number; max?: number | null } = {},
) {
  sqlValue(`insert into platform.product_extras
      (tenant_id, product_id, extra_product_id, extra_product_type, included_quantity, max_quantity)
    values ('${shop.id}', ${bike ? `'${bike}'` : "null"}, '${extraId}', '${type}', ${included}, ${max ?? "null"});`);
}

/** Ten in the morning at the shop, `days` from today. */
export function tenOClock(days: number, hhmm = "10:00"): Date {
  const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  return new Date(Date.parse(`${today}T${hhmm}:00+07:00`) + days * 86_400_000);
}

let phones = 0;
const run = String(Date.now()).slice(-6);
/** A phone nobody else in this run has. */
export const newPhone = () => `+4917${run}${String(++phones).padStart(3, "0")}`;

export type Ask = {
  bike: string;
  bikes?: number;
  from: Date;
  to: Date;
  extras?: { id: string; quantity?: number; parent?: number | null }[];
  customer?: Record<string, unknown>;
  key?: string;
  fingerprint?: string;
  address?: string;
  more?: Record<string, unknown>;
  secret?: string;
};

/** What our server sends to the "book" door, without a price unless one is given. */
export function booking(shop: TestTenant, ask: Ask) {
  const span = { location_id: shop.locationId, starts_at: ask.from.toISOString(), ends_at: ask.to.toISOString() };
  return {
    key: ask.key ?? randomUUID(),
    fingerprint: ask.fingerprint ?? sha256(randomUUID()),
    address: ask.address ?? sha256(randomUUID()),
    customer: {
      full_name: "Anna Berg",
      phone: newPhone(),
      email: "anna@example.test",
      local_address: null,
      language: "en",
      ...ask.customer,
    },
    lines: [
      ...Array.from({ length: ask.bikes ?? 1 }, () => ({ product_id: ask.bike, quantity: 1, ...span })),
      ...(ask.extras ?? []).map((e) => ({
        product_id: e.id,
        quantity: e.quantity ?? 1,
        ...(e.parent === null ? {} : { parent: e.parent ?? 0 }),
        ...span,
      })),
    ],
    charges: [],
    ...ask.more,
  };
}

export const book = async (shop: TestTenant, ask: Ask): Promise<Answer> =>
  answerOf(await server("book_from_page", { p_shop: shop.slug, p_booking: booking(shop, ask) }, ask.secret));

export const show = async (slug: string, ask: Record<string, unknown> = {}): Promise<Answer> =>
  answerOf(await server("show_booking_page", { p_shop: slug, p_ask: ask }));

/** How many of a bike the page has for a time, as the door answers our server. */
export async function shown(shop: TestTenant, bike: string, from: Date, to: Date): Promise<number | null> {
  const answer = (await show(shop.slug, {
    starts_at: from.toISOString(),
    ends_at: to.toISOString(),
  })) as { stock: { product_id: string; available: number }[] | null };
  return answer.stock?.find((row) => row.product_id === bike)?.available ?? null;
}

/** Everything a booking could have written for a shop. */
export const written = (shop: TestTenant) =>
  sqlValue(`select (select count(*) from platform.customers where tenant_id = '${shop.id}') || ' customers, '
    || (select count(*) from platform.orders where tenant_id = '${shop.id}') || ' orders';`);

/** The shop starts afresh: the day's limits count from nothing. */
export const forgetToday = (shop: TestTenant) =>
  sql(`delete from platform_private.booking_page_requests where tenant_id = '${shop.id}';`);
