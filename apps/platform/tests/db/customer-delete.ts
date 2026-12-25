/**
 * Shared by the customer-delete tests (customer profiles, PR 5; migration
 * 20270101002900): the call, a customer with every detail filled in, the
 * customer's history as stored, and orders in the states the delete asks
 * about.
 */
import { asWritten } from "../as-written";
import { type Called, type Fields, json, rowOf } from "./customer-merge";
import { type Db, sql, sqlValue, type TestTenant } from "./helpers";
import { asStaff, ledger, taken } from "./ledger";
import { answer, minutes, order, pickUp, returnRental, service, vehicle } from "./order-status";

/** The nine keys that become "erased" in the history. */
export const ERASED_KEYS = [
  "phone",
  "email",
  "line_id",
  "local_address",
  "notes",
  "tags",
  "language",
  "do_not_rent_reason",
  "marketplace_account_id",
] as const;

/** The request the screen sends: the row's updated_at as it is now. */
export async function deleteRequest(id: string, more: Fields = {}): Promise<Fields> {
  return { customer_id: id, expected_updated_at: (await rowOf(id)).updated_at, ...more };
}

export async function callDelete(db: Db, shop: TestTenant, request: unknown): Promise<Called> {
  const { data, error } = await db.rpc(
    "anonymise_customer" as never,
    { p_tenant_id: shop.id, p_request: request } as never,
  );
  return { data: data as Called["data"], error };
}

/** Deletes a customer as the owner, and answers. */
export async function deleteCustomer(shop: TestTenant, id: string, more: Fields = {}) {
  const called = await callDelete(shop.members.owner.db, shop, await deleteRequest(id, more));
  if (called.error) throw new Error(`${called.error.code} ${called.error.message}`);
  return called.data!;
}

export const deleteSql = (shop: TestTenant, request: Fields) =>
  `platform.anonymise_customer('${shop.id}', ${json(request)})`;

/** A customer's audit rows, oldest first, as text: "action before after". */
export const historyOf = (id: string) =>
  sqlValue(
    `select coalesce(string_agg(action || ' ' || coalesce(before::text, '-') || ' ' || coalesce(after::text, '-'), E'\\n' order by id), '') from platform.audit_events where entity = 'customers' and entity_id = '${id}';`,
  );

/**
 * Finds a mark wherever a detail below holds it, and in the phone as digits
 * alone. Never the five digits anywhere: an id or a time can hold them.
 */
export const marked = (mark: string) => asWritten(mark, `6681${mark}`);

/** Every detail filled in, each with `mark` in it, so that a search finds any that is left. */
export const details = (mark: string, account: string): Fields => ({
  full_name: `Name ${mark}`,
  nationality: "SE",
  phone: `+66 81 ${mark}`,
  email: `${mark}@example.test`,
  line_id: `line-${mark}`,
  local_address: `Room ${mark}`,
  notes: `Note ${mark}`,
  tags: [`tag ${mark}`, "vip"],
  language: "sv",
  marketplace_account_id: account,
  do_not_rent: true,
  do_not_rent_reason: `Reason ${mark}`,
  do_not_rent_at: "2026-01-01T00:00:00+00:00",
});

/** One bike, out and back: a returned order, with a charge when given. */
export async function returned(shop: TestTenant, customer: string, charge?: number) {
  const out = await pickedUp(shop, customer, charge);
  const back = await answer(returnRental(shop.members.staff.db, shop, out.orderId, out.rentalIds[0]));
  if (!back.ok) throw new Error(JSON.stringify(back));
  return out;
}

export async function pickedUp(shop: TestTenant, customer: string, charge?: number, bikes = 1) {
  const now = Date.now();
  const rentals = [];
  for (let i = 0; i < bikes; i++)
    rentals.push({ product: (await vehicle(shop)).id, from: minutes(-30, now), to: minutes(600, now) });
  const made = await order(shop, rentals, { customer, charge });
  const out = await answer(pickUp(shop.members.staff.db, shop, made.orderId));
  if (!out.ok) throw new Error(JSON.stringify(out));
  return made;
}

export const numberOf = (orderId: string) =>
  Number(sqlValue(`select number from platform.orders where id = '${orderId}';`));

/** Gives an order (written by hand) to a customer. */
export const giveOrder = (orderId: string, customer: string) =>
  sqlValue(`update platform.orders set customer_id = '${customer}' where id = '${orderId}';`);

export async function takeDeposit(shop: TestTenant, orderId: string, amount: number) {
  return taken(
    await asStaff(shop.members.staff.db, "record_deposit", shop, {
      order_id: orderId, kind: "deposit_in", amount, method: "cash",
    }),
  ).payment_id;
}

export async function giveBackDeposit(shop: TestTenant, orderId: string, source: string, amount: number) {
  taken(
    await asStaff(shop.members.owner.db, "record_deposit", shop, {
      order_id: orderId, kind: "deposit_out", deposit_source_id: source, amount, method: "cash",
    }),
  );
}

/** A card hold, or its release: the server's to record. */
export async function cardHold(shop: TestTenant, orderId: string, amount: number, source?: string) {
  return taken(
    await ledger(service, "record_deposit", shop, {
      order_id: orderId, amount, source: "system", received_at: "2035-02-01T03:00:00Z",
      ...(source ? { kind: "deposit_release", deposit_source_id: source } : { kind: "deposit_hold", method: "card" }),
    }),
  ).payment_id;
}

/** The shop's orders and everything on them, byte for byte. */
export const orderRows = (shop: TestTenant) =>
  sqlValue(
    ["orders", "rentals", "reservations", "order_charges", "order_lines", "payments", "payment_allocations", "coupon_redemptions", "notification_outbox"]
      .map(
        (t) =>
          `select '${t} ' || count(*) || ' ' || coalesce(md5(string_agg(x::text, E'\\n' order by x::text collate "C")), '') from platform.${t} x where tenant_id = '${shop.id}';`,
      )
      .join("\n"),
  );

/** A statement rolled back whatever it does: "" when it went through, else its error. */
export const rolledBack = (statements: string) => sql(`begin;\n${statements}\nrollback;`).failed;
