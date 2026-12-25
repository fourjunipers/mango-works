/**
 * What a customer is shown and signs (migration 20270101003700,
 * agreement_offer_core()): it says of an order what order_view() says, on
 * the ten orders customer-page.md §14 names and two more. WHOEVER CHANGES ONE OF THE TWO
 * CHANGES THE OTHER. And who may ask, what is refused, what stands in for a
 * missing address, and what is in its hash and what isn't.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { full, plain, save } from "./agreement-terms";
import { deleteCustomer, takeDeposit } from "./customer-delete";
import { acceptCoupons, baht, onceEach, person } from "./customer-merge";
import {
  anonClient, createTenant, createUser, deleteTenant, deleteUser, serviceClient, sql, sqlValue,
  type TestTenant, type TestUser,
} from "./helpers";
import { asStaff, taken } from "./ledger";
import { asSeen, cancelRental, changeDates, chargesOf, creditLine, periodLine, plainCharge } from "./order-edits";
import { bookWithDeposit, keysIn, orderView } from "./order-reads";
import { answer, between, cancel, customer, order, pickUp, runOut, vehicle } from "./order-status";
import { saveSettings, SELLER } from "./papers";
import { extendRental, extension, gear, longRental, swapCharge, swapUnit } from "./rental-changes";
import { booked, type Offer, offerAs, offerOf, run, shopWithTerms, th } from "./signed-agreements";
import { addStaffCharge, done, must, outBike, pay } from "./staff-charges";

let shop: TestTenant;
let other: TestTenant;
let outsider: TestUser;
const staff = () => shop.members.staff.db;
const DAY = 24 * 60;

beforeAll(async () => {
  [shop, other, outsider] = await Promise.all([
    shopWithTerms("agreement-offer"), shopWithTerms("agreement-offer-2"), createUser("agreement-outsider"),
  ]);
  await acceptCoupons(shop);
}, 120_000);
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
  await deleteUser(outsider);
}, 120_000);

const at = (value: unknown) => (value ? Date.parse(value as string) : null);
type Row = Record<string, unknown>;

/** The offer and order_view(), each brought to the same words, must be equal. Answers the offer. */
async function agree(orderId: string): Promise<Offer> {
  const offer = await offerOf(shop, orderId);
  const view = (await orderView(staff(), shop, orderId)) as unknown as {
    ok: boolean; order: Row; rentals: Row[]; lines: Row[]; charges: Row[]; money: Row; deposits: Row;
  };
  expect(view.ok).toBe(true);
  const names = new Map(
    (JSON.parse(sqlValue(`select jsonb_agg(jsonb_build_array(id, name)) from platform.locations where tenant_id = '${shop.id}';`)) as [string, string][]),
  );
  const rentals = view.rentals.filter((r) => r.status !== "canceled").map((r) => ({
    rental_id: r.id, name: r.current_product_name, starts_at: at(r.starts_at), ends_at: at(r.ends_at),
    place: names.get(r.location_id as string),
    ...(r.product_type === "vehicle"
      ? { units: (r.units as Row[]).map((u) => u.plate) } : { quantity: r.quantity }),
  }));
  const mine = (list: Row[]) => list.map((r) => ({
    ...r, starts_at: at(r.starts_at), ends_at: at(r.ends_at),
    ...(r.units ? { units: (r.units as Row[]).map((u) => u.plate ?? null) } : {}),
  }));
  expect(mine(offer.order.bikes)).toEqual(rentals.filter((r) => "units" in r));
  expect(mine(offer.order.others)).toEqual(rentals.filter((r) => !("units" in r)));

  const shown = new Set(view.charges.filter((c) => c.status !== "void").map((c) => c.id));
  expect(offer.order.lines.map(({ from, to, ...l }) => ({ ...l, from: at(from), to: at(to) }))).toEqual(
    view.lines.filter((l) => shown.has(l.charge_id)).map((l) => ({
      rental_id: l.rental_id, kind: l.kind, name: l.product_name, quantity: l.quantity, amount: l.amount,
      vat_rate_bp: l.tax_rate_bp, vat: l.tax_amount, vat_included: l.tax_inclusive, cover: false,
      from: at(l.period_start), to: at(l.period_end),
    })),
  );
  const total = view.charges.filter((c) => c.status !== "void").reduce((s, c) => s + Number(c.total), 0);
  expect(offer.order).toMatchObject({
    number: view.order.number, currency: view.order.currency, time_zone: view.order.time_zone,
    total, deposit: (view.deposits as { required_total: number }).required_total, decimals: 2, cover: false,
  });
  // What the customer adds up in their head.
  expect(offer.order.lines.reduce((s, l) => s + l.amount, 0) + offer.order.vat_on_top).toBe(total);
  return offer;
}

/** Two bikes at 3,000 each. */
async function two() {
  const click = await vehicle(shop);
  const pcx = await vehicle(shop);
  const { start, end } = between(5 * DAY, 6 * DAY);
  const o = await order(shop, [
    { product: click.id, from: start, to: end }, { product: pcx.id, from: start, to: end },
  ], { charge: baht(3_000) });
  return { ...o, click, pcx, start, end };
}

describe("the offer says what order_view() says", () => {
  it("1: a plain order", async () => {
    const o = await booked(shop);
    const got = await agree(o.orderId);
    expect(got.order.bikes).toHaveLength(1);
    expect(got.order.total).toBe(baht(3_000));
  });
  it("2: two bikes and a helmet, which has no plate and its own list", async () => {
    const click = await vehicle(shop);
    const pcx = await vehicle(shop);
    const helmet = await gear(shop);
    const { start, end } = between(2 * DAY, 3 * DAY);
    const o = await order(shop, [
      { product: click.id, from: start, to: end },
      { product: helmet, from: start, to: end, type: "gear", quantity: 2, parent: 0 },
      { product: pcx.id, from: start, to: end },
    ], { charge: 500 });
    const got = await agree(o.orderId);
    expect(got.order.bikes.map((b) => b.units.length)).toEqual([1, 1]);
    expect(got.order.others).toMatchObject([{ quantity: 2 }]);
    expect(got.order.others[0]).not.toHaveProperty("units");
    expect(got.order.bikes[0]).not.toHaveProperty("quantity");
  });
  it("3: a bike swapped for one of another product: the new name and plate, on both", async () => {
    const o = await outBike(shop, { charge: 2_000 });
    const now = await vehicle(shop);
    const at = new Date();
    must(await answer(swapUnit(staff(), shop, o.orderId, o.rentalId, {
      unit_id: now.units[0], was_unit_id: o.unitId, at: at.toISOString(),
      charge: swapCharge(now.id, o.productId, at, o.end, 1_000, 1_000),
    })));
    const got = await agree(o.orderId);
    expect(got.order.bikes[0]).toMatchObject({
      name: sqlValue(`select name from platform.products where id = '${now.id}';`),
      units: [{ plate: sqlValue(`select plate from platform.units where id = '${now.units[0]}';`) }],
    });
  });
  it("4: extended", async () => {
    const o = await outBike(shop, { charge: 2_000 });
    const later = new Date(o.end.getTime() + DAY * 60_000);
    must(await answer(extendRental(staff(), shop, o.orderId, o.rentalId, {
      ends_at: later.toISOString(), was_ends_at: o.end.toISOString(),
      charges: extension(o.productId, o.end, later, 500),
    })));
    const got = await agree(o.orderId);
    expect(at(got.order.bikes[0].ends_at)).toBe(later.getTime());
    expect(got.order.total).toBe(2_500);
  });
  it("5: two at 3,000, both paid, one canceled: one bike, five lines, total 3,000", async () => {
    const o = await two();
    await pay(shop, o.orderId, baht(6_000));
    const [charge] = chargesOf(o.orderId);
    must(await answer(cancelRental(staff(), shop, o.orderId, o.rentalIds[1], {
      priced_as: "booked", replace: [asSeen(charge)],
      charges: [plainCharge("difference", [
        periodLine(0, o.click.id, o.start, o.end, baht(3_000)),
        creditLine(0, o.click.id, baht(3_000)), creditLine(1, o.pcx.id, baht(3_000)),
      ])],
    })));
    const got = await agree(o.orderId);
    expect(got.order.bikes.map((b) => b.rental_id)).toEqual([o.rentalIds[0]]);
    expect(got.order.lines.map((l) => [l.rental_id, l.kind, l.amount])).toEqual([
      [o.rentalIds[0], "period", baht(3_000)], [o.rentalIds[1], "period", baht(3_000)],
      [o.rentalIds[0], "period", baht(3_000)], [o.rentalIds[0], "credit", baht(-3_000)],
      [o.rentalIds[1], "credit", baht(-3_000)],
    ]);
    expect(got.order.total).toBe(baht(3_000));
  });
  it("6: the same, not paid: one bike and one line", async () => {
    const o = await two();
    const [charge] = chargesOf(o.orderId);
    must(await answer(cancelRental(staff(), shop, o.orderId, o.rentalIds[1], {
      priced_as: "booked", replace: [asSeen(charge)],
      charges: [plainCharge("booking", [periodLine(0, o.click.id, o.start, o.end, baht(3_000))])],
    })));
    const got = await agree(o.orderId);
    expect([got.order.bikes.length, got.order.lines.length, got.order.total]).toEqual([1, 1, baht(3_000)]);
  });

  /** create_order() with a charge written out. */
  async function create(more: Row, charge: Row, line: Row) {
    const bike = await vehicle(shop);
    const { start, end } = between(8 * DAY, 9 * DAY);
    const { data, error } = await staff().rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in", mode: "staff", action: "reserve", customer_id: await customer(shop),
        lines: [{ product_id: bike.id, location_id: shop.locationId, quantity: 1,
          starts_at: start.toISOString(), ends_at: end.toISOString() }],
        charges: [{ ...plainCharge("booking", []), ...charge, lines: [{ ...periodLine(0, bike.id, start, end, 0), ...line }] }],
        ...more,
      } as never,
    });
    if (error) throw new Error(error.message);
    return must(data as unknown as { ok: boolean; order_id: string }).order_id;
  }
  it("7: with a coupon", async () => {
    const id = await create(
      { coupon: { coupon_id: await onceEach(shop), amount: baht(300) } },
      { total: baht(2_700), snapshot: { non_taxable: baht(2_700) } },
      { amount: baht(2_700), list_price: baht(3_000), discount_total: baht(300) },
    );
    expect((await agree(id)).order.total).toBe(baht(2_700));
  });
  it("8: with an extra charge by staff: its kind, never its note or a word of ours", async () => {
    const o = await outBike(shop, { charge: 2_000 });
    done(await addStaffCharge(staff(), shop, {
      order_id: o.orderId, unit_id: o.unitId, reason: "fuel", amount: 500, note: "MARKED note",
    }));
    const got = await agree(o.orderId);
    expect(got.order.total).toBe(2_500);
    expect(got.order.lines[1]).toMatchObject({ kind: "fee", name: null, amount: 500 });
    expect(JSON.stringify(got)).not.toContain("MARKED");
    expect([...keysIn(got.order)]).not.toContain("note");
  });
  it("9: prices without VAT: the lines and the VAT add up to the total", async () => {
    const id = await create({}, {
      total: 1_070, tax_total: 70, snapshot: { non_taxable: 0 },
      rate_groups: [{ rate_bp: 700, base: 1_000, net: 1_000, vat: 70, gross: 1_070 }],
    }, { amount: 1_000, tax_rate_bp: 700, tax_profile_name: "VAT", tax_inclusive: false, tax_amount: 70 });
    const got = await agree(id);
    expect([got.order.vat_on_top, got.order.total]).toEqual([70, 1_070]);
    expect(got.order.lines[0]).toMatchObject({ amount: 1_000, vat: 70, vat_included: false, vat_rate_bp: 700 });
  });
  it("10: a deposit asked for, and taken: the same offer before and after", async () => {
    const bike = await vehicle(shop);
    const { start, end } = between(3 * DAY, 4 * DAY);
    const o = await bookWithDeposit(shop, bike.id, start, end, baht(900), baht(2_000));
    const before = await agree(o.orderId);
    expect(before.order.deposit).toBe(baht(2_000));
    await takeDeposit(shop, o.orderId, baht(2_000));
    expect(await agree(o.orderId)).toEqual(before);
  });
  it("11: by the month: every month's line, those not due yet too, and all of them in the total", async () => {
    const bike = await vehicle(shop);
    const start = new Date();
    const bounds = [0, 30, 60, 90].map((days) => new Date(start.getTime() + days * DAY * 60_000));
    const o = await longRental(shop, bike.id, bike.units[0], bounds, [3_000, 2_000, 1_000]);
    const got = await agree(o.orderId);
    expect(got.order.bikes).toHaveLength(1);
    // All charges are written in one moment, so the months can come in any order.
    expect(got.order.lines.map((l) => [at(l.from), at(l.to), l.amount]).sort((a, b) => a[0]! - b[0]!)).toEqual([
      [bounds[0].getTime(), bounds[1].getTime(), 3_000], [bounds[1].getTime(), bounds[2].getTime(), 2_000],
      [bounds[2].getTime(), bounds[3].getTime(), 1_000],
    ]);
    expect(got.order.total).toBe(6_000);
  });
  it("12: two bikes with VAT on top, both paid, one canceled: the VAT given back counts too", async () => {
    const [click, pcx] = [await vehicle(shop), await vehicle(shop)];
    const { start, end } = between(15 * DAY, 16 * DAY);
    const vat = (line: Row, sign: 1 | -1) => ({
      ...line, amount: sign * 1_000, tax_rate_bp: 700, tax_profile_name: "VAT", tax_inclusive: false, tax_amount: sign * 70,
    });
    const charge = (kind: string, lines: Row[], times: number) => ({
      ...plainCharge(kind, []), lines, total: times * 1_070, tax_total: times * 70, snapshot: { non_taxable: 0 },
      rate_groups: [{ rate_bp: 700, base: times * 1_000, net: times * 1_000, vat: times * 70, gross: times * 1_070 }],
    });
    const period = (rental: number, id: string) => vat(periodLine(rental, id, start, end, 0), 1);
    const { data, error } = await staff().rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in", mode: "staff", action: "reserve", customer_id: await customer(shop),
        lines: [click, pcx].map((b) => ({
          product_id: b.id, location_id: shop.locationId, quantity: 1, starts_at: start.toISOString(), ends_at: end.toISOString(),
        })),
        charges: [charge("booking", [period(0, click.id), period(1, pcx.id)], 2)],
      } as never,
    });
    if (error) throw new Error(error.message);
    const made = must(data as unknown as { ok: boolean; order_id: string; lines: { rental_id: string }[] });
    expect((await agree(made.order_id)).order).toMatchObject({ vat_on_top: 140, total: 2_140 });
    await pay(shop, made.order_id, 2_140);
    must(await answer(cancelRental(staff(), shop, made.order_id, made.lines[1].rental_id, {
      priced_as: "booked", replace: [asSeen(chargesOf(made.order_id)[0])],
      charges: [charge("difference", [
        period(0, click.id), vat(creditLine(0, click.id, 0), -1), vat(creditLine(1, pcx.id, 0), -1),
      ], -1)],
    })));
    const got = await agree(made.order_id);
    expect(got.order.bikes.map((b) => b.rental_id)).toEqual([made.lines[0].rental_id]);
    expect(got.order.lines.map((l) => [l.kind, l.amount, l.vat])).toEqual([
      ["period", 1_000, 70], ["period", 1_000, 70], ["period", 1_000, 70], ["credit", -1_000, -70], ["credit", -1_000, -70],
    ]);
    expect(got.order).toMatchObject({ vat_on_top: 70, total: 1_070 });
  });
  it("a ฿0 difference that only stores a decision is in neither", async () => {
    const o = await booked(shop);
    const before = await offerOf(shop, o.orderId);
    run(`insert into platform.order_charges (tenant_id, order_id, kind, currency, total, tax_total, deposit, status, priced_at, snapshot)
      values ('${shop.id}', '${o.orderId}', 'difference', 'THB', 0, 0, 0, 'open', now(), '{}');`);
    expect(await agree(o.orderId)).toEqual(before);
  });
});

describe("what is in it", () => {
  it("every part and nothing else; the hash is the SHA-256 of the order's half", async () => {
    const o = await booked(shop);
    const got = await offerOf(shop, o.orderId);
    expect(Object.keys(got).sort()).toEqual(["customer", "ok", "order", "order_hash", "terms"]);
    expect(Object.keys(got.order).sort()).toEqual([
      "bikes", "cover", "currency", "decimals", "deposit", "lines", "number", "others", "shop", "time_zone", "total", "vat_on_top",
    ]);
    expect(got.customer).toEqual({
      name: "Anna Berg", nationality: "SE", phone: "+66812345678", email: "anna@example.test", address: "Beach Hotel\nRoom 12",
    });
    expect(got.order_hash).toBe(sqlValue(`select encode(sha256(convert_to((
      platform_private.agreement_offer_core('${shop.id}', '${o.orderId}') -> 'order')::text, 'UTF8')), 'hex');`));
    // The same whatever the session's time zone and its way to write dates.
    expect(sqlValue(`set timezone = 'America/New_York'; set datestyle = 'German';
      select platform_private.agreement_offer_core('${shop.id}', '${o.orderId}') ->> 'order_hash';`).split("\n").pop()).toBe(got.order_hash);
  });
  it("the newest terms, in the language asked for if they have it", async () => {
    const mine = await shopWithTerms("agreement-lang");
    try {
      const o = await booked(mine);
      const lang = async (l?: string) => (await offerOf(mine, o.orderId, l)).terms.language;
      expect([await lang(), await lang("th"), await lang("en"), await lang("xx")]).toEqual(["en", "th", "en", "en"]);
      await save(mine.members.owner.db, mine.id, 1, { th });
      const got = await offerOf(mine, o.orderId, "en");
      expect(got.terms).toMatchObject({ version: 2, format: 1, language: "th", texts: { th } });
      expect(got.terms.hash).toBe(sqlValue(`select encode(hash, 'hex') from platform.agreement_versions where tenant_id = '${mine.id}' and version = 2;`));
    } finally {
      await deleteTenant(mine);
    }
  });
  it("a frame number only for a bike without a plate", async () => {
    const o = await booked(shop);
    const unit = o.unitIds[0][0];
    run(`update platform.units set frame_number = 'FRAME-1' where id = '${unit}';`);
    expect(Object.keys((await offerOf(shop, o.orderId)).order.bikes[0].units[0])).toEqual(["plate"]);
    run(`update platform.units set plate = null, plate_pending = true where id = '${unit}';`);
    expect((await offerOf(shop, o.orderId)).order.bikes[0].units).toEqual([{ frame_number: "FRAME-1" }]);
  });
  it("names no letter of our font can print stay as they are: Cyrillic, Chinese, an emoji", async () => {
    const o = await booked(shop);
    run(`update platform.products set name = 'Хонда 本田 😀' where id = '${o.products[0]}';`);
    expect((await offerOf(shop, o.orderId)).order.bikes[0].name).toBe("Хонда 本田 😀");
  });
  it("legal name and address: the papers' own; else the first bike's place; else its name and no address", async () => {
    const mine = await shopWithTerms("agreement-address");
    try {
      const o = await booked(mine);
      const place = sqlValue(`select name from platform.locations where id = '${mine.locationId}';`);
      const name = sqlValue(`select name from platform.tenants where id = '${mine.id}';`);
      const shopIn = async () => (await offerOf(mine, o.orderId)).order.shop;
      run(`update platform.locations set address = null where id = '${mine.locationId}';`);
      expect(await shopIn()).toEqual({ name, legal_name: null, address: null, place });
      run(`update platform.locations set address = '1 Beach Road' where id = '${mine.locationId}';`);
      expect(await shopIn()).toEqual({ name, legal_name: null, address: "1 Beach Road", place });
      const saved = await saveSettings(mine.members.owner.db, mine, { legal_name: SELLER.legal_name, address: SELLER.address });
      expect(saved.data).toMatchObject({ ok: true });
      expect(await shopIn()).toEqual({ name, legal_name: SELLER.legal_name, address: SELLER.address, place: null });
    } finally {
      await deleteTenant(mine);
    }
  });
});

describe("what changes the hash, and what doesn't", () => {
  const hash = async (orderId: string) => (await offerOf(shop, orderId)).order_hash;

  it("a payment, a refund, a note, a pickup and a customer's new phone change nothing", async () => {
    const o = await booked(shop);
    const before = await hash(o.orderId);
    const paid = await pay(shop, o.orderId, baht(3_000));
    taken(await asStaff(shop.members.owner.db, "record_refund", shop, {
      order_id: o.orderId, payment_id: paid.payment_id, amount: baht(100), method: "cash",
    }));
    run(`update platform.orders set notes = 'A note' where id = '${o.orderId}';
      update platform.customers set phone = '+66899999999' where id = '${o.customer}';`);
    must(await answer(pickUp(staff(), shop, o.orderId)));
    expect(await hash(o.orderId)).toBe(before);
  });
  it("date, price, bike, plate, deposit, and the names of shop, product and place each change it", async () => {
    const bike = await vehicle(shop, 2);
    const { start, end } = between(12 * DAY, 13 * DAY);
    const o = await bookWithDeposit(shop, bike.id, start, end, baht(900), baht(2_000));
    const seen = [await hash(o.orderId)];
    const unit = () => sqlValue(`select b.unit_id from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${o.orderId}';`);
    const changed = async (what: string) => {
      const now = await hash(o.orderId);
      expect(seen, what).not.toContain(now);
      seen.push(now);
    };
    must(await answer(changeDates(staff(), shop, o.orderId, {
      priced_as: "booked",
      rentals: [{ rental_id: o.rentalId, starts_at: start.toISOString(), ends_at: new Date(end.getTime() + 3_600_000).toISOString() }],
    })));
    await changed("date");
    run(`update platform.units set plate = 'NEW ${randomUUID().slice(0, 6)}' where id = '${unit()}';`);
    await changed("plate");
    const free = bike.units.find((u) => u !== unit())!;
    run(`update platform.unit_blocks set unit_id = '${free}' where reservation_id in (select id from platform.reservations where booking_id = '${o.orderId}');`);
    await changed("bike");
    run(`update platform.products set name = name || ' new' where id = '${bike.id}';`);
    await changed("product");
    run(`update platform.locations set name = name || ' new' where id = '${shop.locationId}';`);
    await changed("place");
    run(`update platform.tenants set name = name || ' new' where id = '${shop.id}';`);
    await changed("shop");
    run(`begin; set local session_replication_role = replica;
      update platform.order_lines set deposit = 100 where order_id = '${o.orderId}';
      update platform.order_charges set deposit = 100 where order_id = '${o.orderId}'; commit;`);
    await changed("deposit");
    run(`begin; set local session_replication_role = replica;
      update platform.order_lines set amount = 100 where order_id = '${o.orderId}';
      update platform.order_charges set total = 100 where order_id = '${o.orderId}'; commit;`);
    await changed("price");
  });
});

describe("who, and which order", () => {
  it("owner, manager and staff; nobody else, and nobody the inner parts", async () => {
    const o = await booked(shop);
    for (const role of ["owner", "manager", "staff"] as const)
      expect(await offerAs(shop.members[role].db, shop, o.orderId), role).toMatchObject({ ok: true });
    for (const db of [shop.members.mechanic.db, other.members.owner.db, outsider.db])
      expect(await offerAs(db, shop, o.orderId)).toEqual({ ok: false, reason: "not_allowed" });
    // Signed out, and with the server's key: no right to call it at all.
    for (const db of [anonClient(), serviceClient()])
      expect(await offerAs(db, shop, o.orderId)).toMatchObject({ code: "42501" });
    const inner = [
      `agreement_offer_core('${shop.id}', '${o.orderId}')`,
      `sign_agreement_core('${shop.id}', 'device', '${shop.members.owner.id}', '{}')`,
      `agreement_view_core('${shop.id}', '${o.orderId}')`,
      `agreement_details('{}')`, `order_has_cover('${shop.id}', '${o.orderId}')`,
      `agreement_strokes_problem('[]')`, `agreement_hash('{}')`,
    ];
    for (const role of ["authenticated", "service_role", "anon"])
      for (const call of inner)
        expect(sql(`begin; set local role ${role}; select platform_private.${call}; rollback;`).failed, `${role} ${call}`)
          .toContain("permission denied");
  });
  it("another shop's order, a canceled one, one without a customer, a deleted customer, no terms", async () => {
    const theirs = await booked(other);
    expect(await offerAs(staff(), shop, theirs.orderId)).toEqual({ ok: false, reason: "not_found" });
    const gone = await booked(shop);
    must(await answer(cancel(staff(), shop, gone.orderId)));
    expect(await offerAs(staff(), shop, gone.orderId)).toEqual({ ok: false, reason: "order_canceled" });
    const nobody = await booked(shop, { customer: null });
    expect(await offerAs(staff(), shop, nobody.orderId)).toEqual({ ok: false, reason: "no_customer" });
    const who = await person(shop);
    const canceled = await booked(shop, { customer: who, charge: 0 });
    must(await answer(cancel(staff(), shop, canceled.orderId)));
    must(await deleteCustomer(shop, who));
    // A deleted customer's order is over; one that isn't can only be made by hand.
    run(`begin; set local session_replication_role = replica;
      update platform.orders set status = 'booked', canceled_at = null, cancelled_by = null, cancel_reason = null where id = '${canceled.orderId}'; commit;`);
    expect(await offerAs(staff(), shop, canceled.orderId)).toEqual({ ok: false, reason: "customer_deleted" });
    const bare = await createTenant("agreement-bare");
    try {
      const o = await booked(bare);
      expect(await offerAs(bare.members.staff.db, bare, o.orderId)).toEqual({ ok: false, reason: "no_terms" });
      await save(bare.members.owner.db, bare.id, 0, { en: { ...plain("x"), notice: full.notice } });
      expect(await offerAs(bare.members.staff.db, bare, o.orderId)).toMatchObject({ ok: true, order: { decimals: 0 } });
    } finally {
      await deleteTenant(bare);
    }
  });
  it.each(["walk_in", "booking_page"])("a hold that ran out (%s): hold_expired, and nothing is changed", async (channel) => {
    const { start: from, end: to } = between(DAY, 2 * DAY);
    const o = await booked(shop, { action: "hold", rentals: [{ from, to }] });
    run(`begin; set local session_replication_role = replica; update platform.orders set channel = '${channel}' where id = '${o.orderId}'; commit;`);
    expect(await offerAs(staff(), shop, o.orderId)).toMatchObject({ ok: true });
    runOut(o.orderId);
    expect(await offerAs(staff(), shop, o.orderId)).toEqual({ ok: false, reason: "hold_expired" });
    expect(sqlValue(`select status from platform.orders where id = '${o.orderId}';`)).toBe("new");
  });
});

describe("one look", () => {
  it("everything it reads through is stable or immutable, so one statement sees one moment", () => {
    const volatile = sqlValue(`select coalesce(string_agg(p.oid::regprocedure::text, ', '), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private') and p.provolatile = 'v'
        and p.proname in ('agreement_offer', 'agreement_offer_core', 'order_has_cover', 'order_time_zone',
          'reservation_units', 'deposits_required', 'is_flag_only_charge', 'currency_exponent', 'agreement_hash',
          'agreement_view', 'agreement_view_core', 'order_agreements');`);
    expect(volatile).toBe("none");
    // And no helper is missing from that list.
    const called = sqlValue(`select string_agg(distinct m[1], ',' order by m[1]) from pg_proc p,
      regexp_matches(p.prosrc, 'platform_private\\.([a-z_]+)\\(', 'g') m
      where p.oid = 'platform_private.agreement_offer_core(uuid,uuid,text)'::regprocedure;`);
    expect(called.split(",")).toEqual([
      "agreement_hash", "currency_exponent", "deposits_required", "is_flag_only_charge",
      "order_has_cover", "order_time_zone", "reservation_units",
    ]);
  });
});
