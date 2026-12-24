/**
 * Papers: what a line says when the charge is a real one (migration
 * 20270101003220, platform_private.paper_charge()). The other papers tests
 * write their charges by hand, with no lines; here every charge is made by
 * the order functions: create_order() with a bike, a helmet and an item for
 * sale, a product with a long name, extend_rental(), swap_rental_unit(), and
 * the extra charges staff type (add_staff_charge(), 20270101002950).
 *
 * On the paper: the sort, the title, the plate, the times at the shop's
 * place and the quantity; in baht, on a Thai paper and on an English one;
 * each read as the app reads it, parsed and drawn.
 *
 * What a line never does is guess: a charge of several things has no one
 * quantity, a charge over two vehicles names both plates (papers 1.3:
 * papers-plates.test.ts), and names that are
 * together longer than a title may be are left out, never shortened.
 */
import { afterAll, describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { parsePaper } from "../../lib/papers/check";
import { limits, type Paper as DrawnPaper } from "../../lib/papers/content";
import { drawPaper } from "../../lib/papers/draw";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { brokenInvariants, serverPays } from "./ledger";
import { answer, between, minutes, order, pickUp, saleItem, vehicle } from "./order-status";
import { brokenChecks, openSwitch, paperOf, saveSettings, SELLER } from "./papers";
import { charges } from "../../lib/papers/templates/v1/labels";
import { letters, paperText, readPdf } from "../papers/read-pdf";
import { extendRental, extension, gear, swapCharge, swapUnit } from "./rental-changes";
import { addStaffCharge, done as must, giveDepositBack, keepDeposit, outBike, pay } from "./staff-charges";

const tenants: TestTenant[] = [];

async function shop(label: string, locale: string) {
  const tenant = await createTenant(label, {
    country: "TH",
    currency: "THB",
    locale,
    timezone: "Asia/Bangkok",
  });
  tenants.push(tenant);
  openSwitch(tenant);
  const called = await saveSettings(tenant.members.owner.db, tenant, {
    ...SELLER,
    vat_registered: true,
    switch_on: true,
  });
  if (!called.data?.ok) throw new Error(JSON.stringify(called.data ?? called.error));
  return tenant;
}

async function drawn(tenant: TestTenant, documentId: string): Promise<DrawnPaper> {
  const { data, error } = await tenant.members.staff.db.rpc(
    "document_view" as never,
    { p_tenant_id: tenant.id, p_document_id: documentId } as never,
  );
  if (error) throw new Error(error.message);
  const answered = data as unknown as { ok: boolean; paper?: unknown };
  if (!answered.ok) throw new Error(JSON.stringify(answered));
  const paper = parsePaper(answered.paper);
  const pdf = await drawPaper(answered.paper, { test: true, copy: false });
  expect(Buffer.from(pdf.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  return paper;
}

/** The one line of the payment's paper, drawn. */
async function lineOf(tenant: TestTenant, paymentId: string) {
  const row = await paperOf(paymentId);
  const paper = await drawn(tenant, row.id);
  expect(paper.content.lines.length).toBe(1);
  return { ...paper.content.lines[0], language: paper.content.language };
}

/** A time as a paper writes it: at the shop's place (Bangkok), to the minute. */
const local = (at: Date) =>
  new Date(at.getTime() + 7 * 3_600_000).toISOString().slice(0, 16);
const named = (productId: string, name: string) =>
  sqlValue(`update platform.products set name = '${name}' where id = '${productId}';`);
const plated = (unitId: string, plate: string) =>
  sqlValue(`update platform.units set plate = '${plate}' where id = '${unitId}';`);
const paidInFull = async (tenant: TestTenant, orderId: string, amount: number) =>
  (await serverPays(tenant, orderId, amount)).payment_id;
const day = (n: number) => minutes(n * 24 * 60);
const t = (d: Date) => d.toISOString();

afterAll(async () => {
  try {
    for (const tenant of tenants) {
      expect(brokenChecks(tenant)).toEqual([]);
      expect(brokenInvariants(tenant)).toEqual([]);
    }
  } finally {
    for (const tenant of tenants) await deleteTenant(tenant);
  }
}, 240_000);

for (const [language, locale, words] of [
  ["th", "th-TH", { swap: "เปลี่ยนรถ" }],
  ["en", "en-GB", { swap: "Vehicle swap" }],
] as const) {
  describe(`real charges on a ${language === "th" ? "Thai" : "English"} paper`, () => {
    let made: Promise<TestTenant> | undefined;
    const the = () => (made ??= shop(`lines-${language}`, locale));

    it("a bike alone: its name, its plate, its times at the shop's place, quantity 1", async () => {
      const tenant = await the();
      const bike = await vehicle(tenant);
      named(bike.id, `Honda Click 125i ${language} one`);
      plated(bike.units[0], "1กข 1234");
      const { start: from, end: to } = between(1 * 1440, 4 * 1440);
      const booked = await order(tenant, [{ product: bike.id, from, to, unit: bike.units[0] }], {
        charge: 150000,
      });
      const line = await lineOf(tenant, await paidInFull(tenant, booked.orderId, 150000));
      expect(line).toMatchObject({
        language,
        kind: "charge",
        charge: "rental",
        title: `Honda Click 125i ${language} one`,
        plate: "1กข 1234",
        starts: local(from),
        ends: local(to),
        quantity: 1,
        amount: 150000,
      });
    }, 120_000);

    it("a bike, a helmet and two bottles of oil in one charge: every name, the bike's plate, the rental's times, and no quantity, because there is no one quantity", async () => {
      const tenant = await the();
      const bike = await vehicle(tenant);
      const helmet = await gear(tenant);
      const oil = await saleItem(tenant, 10);
      named(bike.id, `Yamaha NMAX ${language}`);
      named(helmet, `หมวกกันน็อก ${language}`);
      named(oil, `Engine oil ${language}`);
      plated(bike.units[0], "2ขค 5678");
      const { start: from, end: to } = between(1 * 1440, 3 * 1440);
      const booked = await order(
        tenant,
        [
          { product: bike.id, from, to, unit: bike.units[0] },
          { product: helmet, from, to, parent: 0, type: "gear" },
        ],
        { charge: 30000, sale: { product: oil, quantity: 2, amount: 20000 } },
      );
      const line = await lineOf(tenant, await paidInFull(tenant, booked.orderId, 80000));
      expect(line).toMatchObject({
        kind: "charge",
        charge: "rental",
        plate: "2ขค 5678",
        starts: local(from),
        ends: local(to),
        quantity: null,
        amount: 80000,
      });
      expect(line.title!.split(", ").sort()).toEqual(
        [`Engine oil ${language}`, `Yamaha NMAX ${language}`, `หมวกกันน็อก ${language}`].sort(),
      );
    }, 120_000);

    it("two helmets and nothing else: the helmet's name, no plate, and the quantity the charge's line says", async () => {
      const tenant = await the();
      const helmet = await gear(tenant);
      named(helmet, `Full-face helmet ${language}`);
      const { start: from, end: to } = between(2 * 1440, 3 * 1440);
      const booked = await order(
        tenant,
        [{ product: helmet, from, to, quantity: 2, type: "gear" }],
        { charge: 10000 },
      );
      const stored = Number(
        sqlValue(`select quantity from platform.order_lines where order_id = '${booked.orderId}';`),
      );
      const line = await lineOf(tenant, await paidInFull(tenant, booked.orderId, 10000));
      expect(line).toMatchObject({
        charge: "rental",
        title: `Full-face helmet ${language}`,
        plate: null,
        starts: local(from),
        ends: local(to),
        quantity: stored,
      });
    }, 120_000);

    it("a product with a long name: printed whole, over several lines; names that are together longer than a title may be are left out, and the paper is still made", async () => {
      const tenant = await the();
      // 120 letters, the longest name a product may have.
      const long = (n: number) =>
        `${language === "th" ? "รถจักรยานยนต์ให้เช่ารุ่นพิเศษ" : "Special edition touring scooter"} ${n} ${"ABS Smart Key ".repeat(9)}`
          .padEnd(120, "x")
          .slice(0, 120);
      const bike = await vehicle(tenant);
      named(bike.id, long(1));
      const { start: from, end: to } = between(1 * 1440, 2 * 1440);
      const one = await order(tenant, [{ product: bike.id, from, to, unit: bike.units[0] }], {
        charge: 50000,
      });
      const line = await lineOf(tenant, await paidInFull(tenant, one.orderId, 50000));
      expect(long(1).length).toBe(120);
      expect(line.title).toBe(long(1));

      // Five such names are more than 500 letters: none is printed.
      const more = [
        await vehicle(tenant),
        await vehicle(tenant),
        await vehicle(tenant),
        await vehicle(tenant),
      ];
      more.forEach((v, i) => named(v.id, long(i + 2)));
      const all = [bike, ...more];
      const later = between(5 * 1440, 6 * 1440);
      const many = await order(
        tenant,
        all.map((v) => ({ product: v.id, from: later.start, to: later.end, unit: v.units[0] })),
        { charge: 10000 },
      );
      expect(all.map((_, i) => long(i + 1)).join(", ").length).toBeGreaterThan(limits.title);
      const second = await lineOf(tenant, await paidInFull(tenant, many.orderId, 50000));
      expect(second).toMatchObject({
        charge: "rental",
        title: null,
        plate: null,
        starts: local(later.start),
        ends: local(later.end),
        quantity: null,
      });
    }, 180_000);

    it("an extension: its own line, the bike's name and plate, from the old end to the new one", async () => {
      const tenant = await the();
      const staff = tenant.members.staff.db;
      const bike = await vehicle(tenant);
      named(bike.id, `Honda PCX ${language} extended`);
      plated(bike.units[0], "3คง 9012");
      const booked = await order(
        tenant,
        [{ product: bike.id, from: minutes(-120), to: day(5), unit: bike.units[0] }],
        { charge: 300000 },
      );
      await paidInFull(tenant, booked.orderId, 300000);
      expect((await answer(pickUp(staff, tenant, booked.orderId))).ok).toBe(true);
      const endsAt = new Date(
        sqlValue(`
          update platform.rentals set picked_up_at = starts_at where order_id = '${booked.orderId}';
          select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          from platform.rentals where id = '${booked.rentalIds[0]}';`)
          .split("\n")
          .pop()!,
      );
      const newEnd = day(8);
      const done = await answer(
        extendRental(staff, tenant, booked.orderId, booked.rentalIds[0], {
          ends_at: t(newEnd),
          was_ends_at: t(endsAt),
          charges: extension(bike.id, endsAt, newEnd, 60000),
        }),
      );
      expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
      const line = await lineOf(tenant, await paidInFull(tenant, booked.orderId, 60000));
      expect(line).toMatchObject({
        kind: "charge",
        charge: "extension",
        title: `Honda PCX ${language} extended`,
        plate: "3คง 9012",
        starts: local(endsAt),
        ends: local(newEnd),
        quantity: 1,
        amount: 60000,
      });
    }, 120_000);

    it("a swap: our words for it, then both bikes' names and both plates, because the charge is about two vehicles", async () => {
      const tenant = await the();
      const staff = tenant.members.staff.db;
      const [a, b] = [await vehicle(tenant), await vehicle(tenant)];
      named(a.id, `Old bike ${language}`);
      named(b.id, `New bike ${language}`);
      plated(a.units[0], "4งจ 1111");
      plated(b.units[0], "5จฉ 2222");
      const out = between(-24 * 60, 10 * 24 * 60);
      const booked = await order(
        tenant,
        [{ product: a.id, from: out.start, to: out.end, unit: a.units[0] }],
        { charge: 300000 },
      );
      await paidInFull(tenant, booked.orderId, 300000);
      expect((await answer(pickUp(staff, tenant, booked.orderId))).ok).toBe(true);
      const endsAt = new Date(
        sqlValue(`
          update platform.rentals set picked_up_at = starts_at where order_id = '${booked.orderId}';
          select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          from platform.rentals where id = '${booked.rentalIds[0]}';`)
          .split("\n")
          .pop()!,
      );
      const at = new Date(Date.now() - 1000);
      const done = await answer(
        swapUnit(staff, tenant, booked.orderId, booked.rentalIds[0], {
          unit_id: b.units[0],
          was_unit_id: a.units[0],
          at: t(at),
          charge: swapCharge(b.id, a.id, at, endsAt, 180000, 150000),
        }),
      );
      expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
      const line = await lineOf(tenant, await paidInFull(tenant, booked.orderId, 30000));
      expect(line).toMatchObject({
        kind: "charge",
        charge: "other",
        plate: "4งจ 1111, 5จฉ 2222",
        starts: local(at),
        ends: local(endsAt),
        quantity: null,
        amount: 30000,
      });
      const [ours, names] = line.title!.split(": ");
      expect(ours).toBe(words.swap);
      expect(names.split(", ").sort()).toEqual([`New bike ${language}`, `Old bike ${language}`]);

      // Damage on the bike that came back in the swap: the plate is the one
      // the charge was typed for, not that of the bike the customer has now.
      must(
        await addStaffCharge(staff, tenant, {
          order_id: booked.orderId,
          unit_id: a.units[0],
          reason: "damage",
          amount: 120000,
        }),
      );
      const damage = await lineOf(tenant, (await pay(tenant, booked.orderId, 120000)).payment_id!);
      expect(damage).toMatchObject({ charge: "damage", plate: "4งจ 1111", amount: 120000 });
    }, 120_000);

    for (const reason of ["damage", "lost_item", "fuel", "cleaning", "other"] as const)
      it(`an extra charge typed by staff for "${reason}": ฿1,200.00 says what it is, on a receipt without VAT, with the bike's plate, and never what staff typed`, async () => {
        const tenant = await the();
        const staff = tenant.members.staff.db;
        const bike = await outBike(tenant, { charge: 150000, paid: 150000 });
        const plate = `6ชซ ${reason}`;
        plated(bike.unitId, plate);
        must(
          await addStaffCharge(staff, tenant, {
            order_id: bike.orderId,
            unit_id: bike.unitId,
            reason,
            note: "Private words of staff",
            amount: 120000,
          }),
        );
        const { payment_id } = await pay(tenant, bike.orderId, 120000);
        const line = await lineOf(tenant, payment_id!);
        // "Other" has no word of its own in the drawing: the app's own words,
        // as the sales file writes them.
        const app = language === "th" ? th : en;
        const other = `${app.OrderPage.chargeName.staff_charge} (${app.StaffCharges.reason.other})`;
        expect(line).toEqual({
          language,
          kind: "charge",
          charge: reason,
          title: reason === "other" ? other : null,
          plate,
          starts: null,
          ends: null,
          quantity: null,
          list_price: null,
          discount: null,
          amount: 120000,
          rates: [null],
        });
        // What is printed.
        const row = await paperOf(payment_id!);
        expect(row.kind).toBe("RC");
        expect(JSON.stringify(row.content)).not.toContain("Private words");
        const { data } = await staff.rpc(
          "document_view" as never,
          { p_tenant_id: tenant.id, p_document_id: row.id } as never,
        );
        const text = letters(
          paperText(
            readPdf(
              await drawPaper((data as unknown as { paper: unknown }).paper, {
                test: true,
                copy: false,
                compress: false,
              }),
            ),
          ),
        );
        const [thai, english] = charges[reason] ?? [other, other];
        expect(text).toContain(letters(language === "th" ? thai : english));
        expect(text).toContain(letters("1,200.00"));
        for (const never of ["Private words", "Other charge", "รายการอื่น"])
          expect(text).not.toContain(letters(never));
      }, 120_000);

    it("an extra charge kept from the deposit: ฿1,200.00 of ฿3,000.00 for damage; the receipt and the return slip both call it damage", async () => {
      const tenant = await the();
      const bike = await outBike(tenant, { charge: 150000, paid: 150000, deposit: 300000 });
      must(
        await addStaffCharge(tenant.members.staff.db, tenant, {
          order_id: bike.orderId,
          unit_id: bike.unitId,
          reason: "damage",
          note: "Private words of staff",
          amount: 120000,
        }),
      );
      const kept = await keepDeposit(tenant, bike.orderId, bike.depositId!, 120000);
      expect(kept.error).toBeNull();
      expect(await lineOf(tenant, kept.data!.payment_id!)).toMatchObject({
        charge: "damage",
        title: null,
        amount: 120000,
      });
      const back = await giveDepositBack(tenant, bike.orderId, bike.depositId!, 180000);
      expect(back.error).toBeNull();
      const slip = await drawn(tenant, (await paperOf(back.data!.payment_id!)).id);
      expect(slip.content.deposit_return).toEqual({
        taken: 300000,
        kept: [{ charge: "damage", title: null, amount: 120000 }],
        returned_earlier: 0,
      });
      expect(slip.content.deposit_held_after).toBe(0);
    }, 120_000);
  });
}
