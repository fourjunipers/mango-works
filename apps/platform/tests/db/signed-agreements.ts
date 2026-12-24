/**
 * Shared by the signed agreement's tests (migration
 * 20270101003700_platform_signed_agreements): a shop with terms, an order
 * that can be signed, the calls, and a row as it is stored. Shops, people,
 * texts and numbers are made up.
 */
import { randomUUID } from "node:crypto";
import { full, plain, save, type Texts } from "./agreement-terms";
import { type Fields, person, THAILAND } from "./customer-merge";
import { createTenant, type Db, sql, sqlValue, type TestTenant } from "./helpers";
import { between, type Booked, order, type Rental, vehicle } from "./order-status";

export const th: Texts[string] = {
  ...plain("# ข้อ 1\n\nคืนรถให้สะอาด"),
  ticks: ["ฉันมีใบขับขี่", "ฉันจะสวมหมวกกันน็อก"],
  question: { ask: "รับความคุ้มครอง ดูข้อ 5", yes: "รับ", no: "ไม่รับ" },
};

type Line = Record<string, unknown> & { kind: string; amount: number; vat: number };
export type Half = {
  number: number;
  shop: { name: string; legal_name: string | null; address: string | null; place: string | null };
  time_zone: string;
  bikes: (Record<string, unknown> & { units: Record<string, string>[] })[];
  others: Record<string, unknown>[];
  lines: Line[];
  vat_on_top: number;
  total: number;
  deposit: number;
  currency: string;
  decimals: number;
  cover: boolean;
};
export type Offer = {
  ok: boolean;
  reason?: string;
  order: Half;
  order_hash: string;
  terms: { version: number; format: number; hash: string; language: string; texts: Texts };
  customer: Record<string, string | null>;
};
export type Signed = {
  ok: boolean;
  reason?: string;
  field?: string;
  why?: string;
  id: string;
  signed_at: string;
  differs: string[];
  repeat?: boolean;
  offer?: Offer;
};
export type Failed = { code: string | undefined; message: string };

/** A shop with terms in English and Thai, each with two ticks and a question. */
export async function shopWithTerms(label: string): Promise<TestTenant> {
  const shop = await createTenant(label, THAILAND);
  const saved = await save(shop.members.owner.db, shop.id, 0, { en: full, th });
  if (!("ok" in saved) || !saved.ok) throw new Error(JSON.stringify(saved));
  return shop;
}

export async function rpc<T>(db: Db, fn: string, args: Fields): Promise<T | Failed> {
  const { data, error } = await db.rpc(fn as never, args as never);
  return error ? { code: error.code, message: error.message } : (data as unknown as T);
}

export const offerAs = (db: Db, shop: TestTenant, orderId: string, language?: string) =>
  rpc<Offer>(db, "agreement_offer", {
    p_tenant_id: shop.id, p_order_id: orderId, ...(language ? { p_language: language } : {}),
  });

/** The offer as staff get it; it must be one. */
export async function offerOf(shop: TestTenant, orderId: string, language?: string): Promise<Offer> {
  const got = await offerAs(shop.members.staff.db, shop, orderId, language);
  if (!("ok" in got) || !got.ok) throw new Error(`No offer: ${JSON.stringify(got)}`);
  return got;
}

export const STROKES = [[10, 60, 40, 12, 90, 70, 130, 20], [150, 55, 210, 50]];
export const DETAILS = {
  name: "Anna Berg",
  nationality: "SE",
  phone: "+66812345678",
  email: "anna@example.test",
  address: "Beach Hotel\nRoom 12",
};
/** The same person as the shop's record has them. */
export const RECORD: Fields = {
  full_name: DETAILS.name, nationality: "SE", phone: DETAILS.phone,
  email: DETAILS.email, local_address: DETAILS.address,
};

/** Everything the page sends when `offer` is signed as it was shown. */
export function request(orderId: string, offer: Offer, more: Fields = {}): Fields {
  const text = offer.terms.texts[offer.terms.language];
  return {
    order_id: orderId,
    key: randomUUID(),
    version: offer.terms.version,
    language: offer.terms.language,
    order_hash: offer.order_hash,
    cover: text.question && !offer.order.cover ? "no" : null,
    ticks: text.ticks.map(() => true),
    details: DETAILS,
    strokes: STROKES,
    ...more,
  };
}

export const signAs = (db: Db, shop: TestTenant, sent: unknown) =>
  rpc<Signed>(db, "sign_agreement", { p_tenant_id: shop.id, p_request: sent });

/** Signs as staff; the answer, whatever it is, but no error. */
export async function sign(shop: TestTenant, sent: Fields): Promise<Signed> {
  const got = await signAs(shop.members.staff.db, shop, sent);
  if (!("ok" in got)) throw new Error(`sign_agreement: ${got.code} ${got.message}`);
  return got;
}

/** The offer read and signed in one go; it must be taken. */
export async function signNow(shop: TestTenant, orderId: string, more: Fields = {}): Promise<Signed> {
  const got = await sign(shop, request(orderId, await offerOf(shop, orderId), more));
  if (!got.ok) throw new Error(`Not signed: ${JSON.stringify(got)}`);
  return got;
}

export type Stored = Record<string, unknown> & {
  content: { order: Half; terms: Fields; ticks: string[]; cover: Fields };
};
export const stored = (id: string) =>
  JSON.parse(
    sqlValue(`select to_jsonb(a) from platform.agreements a where id = '${id}';`),
  ) as Stored;
export const countOf = (orderId: string) =>
  Number(sqlValue(`select count(*) from platform.agreements where order_id = '${orderId}';`));

/** The agreement's history, oldest first: "action {after}". */
export const agreementHistory = (id: string) =>
  JSON.parse(
    sqlValue(`select coalesce(jsonb_agg(to_jsonb(e) order by e.id), '[]'::jsonb)
      from platform.audit_events e where entity = 'agreements' and entity_id = '${id}';`),
  ) as { action: string; actor: string | null; before: unknown; after: Fields }[];

/** Does something as the database's owner; it must go through. */
export function run(statement: string) {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
  return done.out;
}

/** One bike for a day from now on, at 3,000, for a customer whose record is RECORD unless given. */
export async function booked(
  shop: TestTenant,
  options: { customer?: string | null; charge?: number; rentals?: Partial<Rental>[]; action?: "reserve" | "hold" | "draft" } = {},
): Promise<Booked & { customer: string | null; products: string[] }> {
  const { start, end } = between(-30, 24 * 60 - 30);
  const rentals: Rental[] = [];
  for (const more of options.rentals ?? [{}])
    rentals.push({ product: more.product ?? (await vehicle(shop)).id, from: start, to: end, ...more });
  const customer = options.customer === undefined ? await person(shop, RECORD) : options.customer;
  const made = await order(shop, rentals, {
    customer, charge: options.charge ?? 300_000, ...(options.action ? { action: options.action } : {}),
  });
  return { ...made, customer, products: rentals.map((r) => r.product) };
}

/** Runs `test` while order_has_cover() answers `answer` for the shop, then puts its body back. */
export async function whileCovered(shop: TestTenant, test: () => Promise<void>) {
  const body = (answer: string) => `create or replace function platform_private.order_has_cover(
      p_tenant_id uuid, p_order_id uuid, p_line_id uuid default null)
    returns boolean language sql stable security definer set search_path = '' set lock_timeout = '6s'
    as $function$
  select ${answer};
$function$;`;
  run(body(`p_tenant_id = '${shop.id}'`));
  try {
    await test();
  } finally {
    run(body("false"));
  }
}
