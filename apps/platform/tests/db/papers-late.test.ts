/**
 * Papers made late, with the button (migration 20270101003220, the header's
 * "A LATE PAPER"): the amounts and the VAT are those of the payment's row,
 * whenever the paper is made. What the order looks like by then may differ,
 * and must not leave a paper missing for ever or give a wrong reason.
 *   - an earlier credit note whose refund the server has reversed never
 *     counts, also when the reversal came after the refund whose note is
 *     made now;
 *   - the reason follows what the refund was put on, before the order's
 *     status of today;
 *   - a deposit's return slip says what is held when it is made, so the
 *     slips are right in the order of their numbers;
 *   - a shop that is no longer registered for VAT makes no credit note on an
 *     old tax invoice: it stays missing and says why (the question is
 *     Korn's; a wrong paper is worse than a missing one).
 */
import { afterAll, describe, expect, it } from "vitest";
import { parsePaper } from "../../lib/papers/check";
import { drawPaper } from "../../lib/papers/draw";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { addCharge, brokenInvariants, ledger, makeOrder, serverPays, taken } from "./ledger";
import { between, order as bookedOrder, vehicle } from "./order-status";
import { BANGKOK, makeMissing, orderDocuments, papers, saveSettings, switchOn } from "./papers";

const service = serviceClient();
const tenants: TestTenant[] = [];
let clock = Date.parse("2035-03-05T03:00:00Z");
const next = () => new Date((clock += 600_000)).toISOString();

async function shop(label: string) {
  const tenant = await createTenant(label, BANGKOK);
  tenants.push(tenant);
  await switchOn(tenant);
  return tenant;
}
let made: Promise<TestTenant> | undefined;
const the = () => (made ??= shop("papers-late"));

const refund = async (tenant: TestTenant, order: string, amount: number) =>
  taken(
    await ledger(service, "record_refund", tenant, {
      order_id: order,
      amount,
      method: "transfer",
      source: "system",
      received_at: next(),
    }),
  ).payment_id as string;
const reverse = async (tenant: TestTenant, order: string, paymentId: string) =>
  taken(
    await ledger(service, "record_reversal", tenant, {
      order_id: order,
      reverses_payment_id: paymentId,
      source: "provider",
      received_at: next(),
    }),
  );
/** While the order's name can't be printed, no paper of it is made. */
const unprintable = (tenant: TestTenant, order: string) =>
  sqlValue(`
    insert into platform.order_buyers (tenant_id, order_id, name)
    values ('${tenant.id}', '${order}', 'Иван');`);
const printable = (order: string) =>
  sqlValue(`update platform.order_buyers set name = 'Ivan' where order_id = '${order}';`);
const press = async (tenant: TestTenant, payment: string) =>
  (await makeMissing(tenant.members.staff.db, tenant, payment)).data;
const stands = async (tenant: TestTenant, order: string, payment: string) =>
  (await orderDocuments(tenant.members.staff.db, tenant, order)).payments!.find(
    (p) => p.payment_id === payment,
  )!.paper;

/** The payment's one paper, read as the app reads it, parsed and drawn. */
async function drawn(tenant: TestTenant, order: string, payment: string) {
  const rows = (await papers(order)).filter((p) => p.payment_id === payment);
  expect(rows.length).toBe(1);
  const { data, error } = await tenant.members.staff.db.rpc(
    "document_view" as never,
    { p_tenant_id: tenant.id, p_document_id: rows[0].id } as never,
  );
  if (error) throw new Error(error.message);
  const answer = data as unknown as { ok: boolean; paper?: unknown };
  const pdf = await drawPaper(answer.paper, { test: true, copy: false });
  expect(Buffer.from(pdf.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  return parsePaper(answer.paper);
}

/** ฿1,500.00 at 7% on a real booking, paid. */
async function paidBooking(tenant: TestTenant) {
  const bike = await vehicle(tenant);
  const { start: from, end: to } = between(2 * 1440, 5 * 1440);
  const booked = await bookedOrder(tenant, [
    { product: bike.id, from, to, unit: bike.units[0] },
  ]);
  await addCharge(tenant, booked.orderId, { total: 150000, groups: [[700, 150000]] });
  await serverPays(tenant, booked.orderId, 150000, { received_at: next() });
  return booked.orderId;
}
const cancel = async (tenant: TestTenant, order: string) => {
  const { data, error } = await tenant.members.staff.db.rpc("cancel_order", {
    p_tenant_id: tenant.id,
    p_order_id: order,
    p_cancel_reason: "no_show",
  });
  expect(error).toBeNull();
  expect(data).toMatchObject({ ok: true });
};

afterAll(async () => {
  try {
    for (const tenant of tenants) expect(brokenInvariants(tenant)).toEqual([]);
  } finally {
    for (const tenant of tenants) await deleteTenant(tenant);
  }
}, 240_000);

describe("a credit note made late", () => {
  it("after an earlier refund was reversed: ฿1,500.00 paid; R1 300.00 has its note; R2 200.00 fails; R1 is reversed; R3 1,300.00 has its note; then R2's is made: original 186.92, difference 186.92, right 0.00", async () => {
    const bkk = await the();
    const order = await makeOrder(bkk);
    await addCharge(bkk, order, { total: 150000, groups: [[700, 150000]] });
    await serverPays(bkk, order, 150000, { received_at: next() });
    await addCharge(bkk, order, {
      kind: "difference",
      total: -150000,
      groups: [[700, -150000]],
    });
    const r1 = await refund(bkk, order, 30000);
    expect((await drawn(bkk, order, r1)).content.rate_groups).toEqual([
      { rate_bp: 700, gross: 30000, net: 28037, vat: 1963 },
    ]);
    unprintable(bkk, order);
    const r2 = await refund(bkk, order, 20000);
    expect(await stands(bkk, order, r2)).toBe("missing");
    await reverse(bkk, order, r1);
    printable(order);
    const r3 = await refund(bkk, order, 130000);
    const second = await drawn(bkk, order, r3);
    expect(second.content.rate_groups).toEqual([
      { rate_bp: 700, gross: 130000, net: 121495, vat: 8505 },
    ]);

    expect(await press(bkk, r2)).toMatchObject({ ok: true });
    const late = await drawn(bkk, order, r2);
    expect(late.content.rate_groups).toEqual([
      { rate_bp: 700, gross: 20000, net: 18692, vat: 1308 },
    ]);
    expect(late.content.corrects).toMatchObject({
      figures: { original: 18692, difference: 18692, right: 0 },
      earlier: [second.number],
    });
  }, 120_000);
});

describe("the reason on a note made after the order was canceled", () => {
  for (const [kind, reason] of [
    ["difference", "price_changed"],
    ["early_return", "shorter_rental"],
  ] as const)
    it(`a refund of ฿300.00 on a charge "${kind}" before the cancel still says ${reason}`, async () => {
      const bkk = await the();
      const order = await paidBooking(bkk);
      await addCharge(bkk, order, { kind, total: -30000, groups: [[700, -30000]] });
      unprintable(bkk, order);
      const back = await refund(bkk, order, 30000);
      expect(await stands(bkk, order, back)).toBe("missing");
      await cancel(bkk, order);
      printable(order);
      expect(await press(bkk, back)).toMatchObject({ ok: true });
      expect((await drawn(bkk, order, back)).content.reason).toBe(reason);
    }, 120_000);

  it("a refund made because of the cancel says booking canceled, also on an order whose price had changed before: ฿300.00 given back for the price, or still open as credit when it was canceled", async () => {
    const bkk = await the();
    for (const first of [true, false]) {
      const order = await paidBooking(bkk);
      await addCharge(bkk, order, {
        kind: "difference",
        total: -30000,
        groups: [[700, -30000]],
      });
      if (first) {
        const price = await refund(bkk, order, 30000);
        expect((await drawn(bkk, order, price)).content.reason).toBe("price_changed");
      }
      await cancel(bkk, order);
      const all = await refund(bkk, order, first ? 120000 : 150000);
      const note = await drawn(bkk, order, all);
      expect(note.content.reason).toBe("booking_canceled");
      // It is on no charge: the cancel took every charge away.
      expect(note.content.lines.map((l) => l.kind)).toEqual(["returned"]);
    }
  }, 120_000);
});

describe("a shop that is no longer registered for VAT", () => {
  it("refunds ฿300.00 of an old tax invoice: the money goes back, the credit note stays missing and says why, the invoice stands; registered again, the note is made", async () => {
    const plain = await shop("papers-late-vat");
    const order = await makeOrder(plain);
    await addCharge(plain, order, { total: 150000, groups: [[700, 150000]] });
    await serverPays(plain, order, 150000, { received_at: next() });
    await addCharge(plain, order, {
      kind: "difference",
      total: -30000,
      groups: [[700, -30000]],
    });
    const owner = plain.members.owner.db;
    expect((await saveSettings(owner, plain, { vat_registered: false })).data).toMatchObject({
      ok: true,
    });
    const back = await refund(plain, order, 30000);
    expect(await stands(plain, order, back)).toBe("missing");
    expect(await press(plain, back)).toEqual({
      ok: false,
      reason: "paper_failed",
      why: "paper_vat_unregistered",
    });
    expect((await papers(order)).map((p) => [p.kind, p.status])).toEqual([["TI", "issued"]]);

    expect((await saveSettings(owner, plain, { vat_registered: true })).data).toMatchObject({
      ok: true,
    });
    expect(await press(plain, back)).toMatchObject({ ok: true });
    expect((await drawn(plain, order, back)).kind).toBe("credit_note");
  }, 120_000);
});

describe("a deposit's return slip made late", () => {
  it("a return slip made after a later return's: each says what is held when it is made, in the order of the numbers", async () => {
    const tenant = await the();
    const order = await makeOrder(tenant);
    const deposit = async (kind: string, amount: number, from?: string) =>
      taken(
        await ledger(service, "record_deposit", tenant, {
          order_id: order,
          kind,
          amount,
          method: "cash",
          source: "system",
          received_at: next(),
          ...(from ? { deposit_source_id: from } : {}),
        }),
      ).payment_id as string;
    const inn = await deposit("deposit_in", 300000);
    unprintable(tenant, order);
    const first = await deposit("deposit_out", 100000, inn);
    printable(order);
    const second = await deposit("deposit_out", 50000, inn);
    expect(await stands(tenant, order, first)).toBe("missing");
    expect(await press(tenant, first)).toMatchObject({ ok: true });
    const slips = [await drawn(tenant, order, second), await drawn(tenant, order, first)];
    expect(slips.map((p) => p.content)).toMatchObject([
      { deposit_held_after: 150000, deposit_return: { taken: 300000, returned_earlier: 100000 } },
      { deposit_held_after: 150000, deposit_return: { taken: 300000, returned_earlier: 50000 } },
    ]);
  }, 60_000);
});
