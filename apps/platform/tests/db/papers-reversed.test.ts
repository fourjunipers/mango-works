/**
 * Papers: money that went back and then did not (migration 20270101003220).
 * The server reverses a deposit return or a refund the bank failed
 * (record_reversal()); nothing else of a deposit can be reversed.
 *
 * A wrong slip is a fault; a missing one is acceptable if the payment stays
 * and the page says so. So:
 *   - a slip made after a reversal counts the reversed return back: it says
 *     what the shop really holds;
 *   - a return or a refund that was reversed before its paper was made is
 *     due no paper any more ("reversed"), and is not listed as missing;
 *   - a credit note made after a reversed refund starts from what the
 *     invoice is really worth, and can be made.
 * The paper of a return or refund that was reversed AFTER it was made stays
 * as it is: canceling a paper is not built in this part (see the report).
 */
import { afterAll, describe, expect, it } from "vitest";
import { parsePaper } from "../../lib/papers/check";
import type { Paper as DrawnPaper } from "../../lib/papers/content";
import { drawPaper } from "../../lib/papers/draw";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { addCharge, brokenInvariants, ledger, makeOrder, money, serverPays, taken } from "./ledger";
import {
  makeMissing,
  openSwitch,
  orderDocuments,
  papers,
  papersList,
  saveSettings,
  SELLER,
} from "./papers";

const service = serviceClient();
const tenants: TestTenant[] = [];
let clock = Date.parse("2035-03-05T03:00:00Z");
const next = () => new Date((clock += 3_600_000)).toISOString();

async function shop(label: string) {
  const tenant = await createTenant(label, {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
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
let made: Promise<TestTenant> | undefined;
const the = () => (made ??= shop("reversed"));

async function drawn(tenant: TestTenant, documentId: string): Promise<DrawnPaper> {
  const { data, error } = await tenant.members.staff.db.rpc(
    "document_view" as never,
    { p_tenant_id: tenant.id, p_document_id: documentId } as never,
  );
  if (error) throw new Error(error.message);
  const answer = data as unknown as { ok: boolean; paper?: unknown };
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  const paper = parsePaper(answer.paper);
  const pdf = await drawPaper(answer.paper, { test: true, copy: false });
  expect(Buffer.from(pdf.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  return paper;
}
const drawnAll = async (tenant: TestTenant, order: string) =>
  Promise.all((await papers(order)).map((p) => drawn(tenant, p.id)));

const deposit = async (
  tenant: TestTenant,
  order: string,
  kind: string,
  amount: number,
  more: Record<string, unknown> = {},
) =>
  taken(
    await ledger(service, "record_deposit", tenant, {
      order_id: order,
      kind,
      amount,
      source: "system",
      received_at: next(),
      ...(kind === "deposit_capture" ? {} : { method: "transfer" }),
      ...more,
    }),
  );
const reverse = (tenant: TestTenant, order: string, paymentId: string) =>
  ledger(service, "record_reversal", tenant, {
    order_id: order,
    reverses_payment_id: paymentId,
    source: "provider",
    received_at: next(),
  });
const refund = async (tenant: TestTenant, order: string, amount: number) =>
  taken(
    await ledger(service, "record_refund", tenant, {
      order_id: order,
      amount,
      method: "transfer",
      source: "system",
      received_at: next(),
    }),
  );
const heldNow = async (tenant: TestTenant, order: string) =>
  (await money(tenant, order) as unknown as { deposit_held: number }).deposit_held;
const paperOfRow = async (tenant: TestTenant, order: string, paymentId: string) =>
  (await orderDocuments(tenant.members.staff.db, tenant, order)).payments!.find(
    (p) => p.payment_id === paymentId,
  )!;

afterAll(async () => {
  try {
    for (const tenant of tenants) expect(brokenInvariants(tenant)).toEqual([]);
  } finally {
    for (const tenant of tenants) await deleteTenant(tenant);
  }
}, 240_000);

describe("a deposit return that the server reverses", () => {
  it("after its return slip: the next slips count it back. 3,000.00 taken, 1,000.00 back and reversed, then 2,000.00 back: that slip says nothing was returned earlier and 1,000.00 is still held; the last 1,000.00 back gets its slip too", async () => {
    const bkk = await the();
    const order = await makeOrder(bkk);
    const inn = await deposit(bkk, order, "deposit_in", 300000);
    const first = await deposit(bkk, order, "deposit_out", 100000, {
      deposit_source_id: inn.payment_id,
    });
    expect((await papers(order)).map((p) => p.kind)).toEqual(["DP", "DR"]);
    taken(await reverse(bkk, order, first.payment_id));
    expect(await heldNow(bkk, order)).toBe(300000);
    // The reversal itself is due no paper, and nothing is missing.
    const read = await orderDocuments(bkk.members.staff.db, bkk, order);
    expect(read.payments?.filter((p) => p.paper === "missing")).toEqual([]);

    const second = await deposit(bkk, order, "deposit_out", 200000, {
      deposit_source_id: inn.payment_id,
    });
    expect(await heldNow(bkk, order)).toBe(100000);
    expect(await paperOfRow(bkk, order, second.payment_id)).toMatchObject({ paper: "made" });
    const last = await deposit(bkk, order, "deposit_out", 100000, {
      deposit_source_id: inn.payment_id,
    });
    expect(await heldNow(bkk, order)).toBe(0);
    expect(await paperOfRow(bkk, order, last.payment_id)).toMatchObject({ paper: "made" });

    const all = await drawnAll(bkk, order);
    expect(all.map((p) => [p.kind, p.total])).toEqual([
      ["deposit_slip", 300000],
      ["deposit_return_slip", 100000],
      ["deposit_return_slip", 200000],
      ["deposit_return_slip", 100000],
    ]);
    expect(all[2].content).toMatchObject({
      deposit_held_after: 100000,
      deposit_return: { taken: 300000, kept: [], returned_earlier: 0 },
    });
    expect(all[3].content).toMatchObject({
      deposit_held_after: 0,
      deposit_return: { taken: 300000, kept: [], returned_earlier: 200000 },
    });
    // The slip of the return that was reversed stands as it was made.
    expect(all[1]).toMatchObject({ status: "issued" });
    expect(all[1].content).toMatchObject({ deposit_held_after: 200000 });
  }, 120_000);

  it("a later deposit slip counts a reversed return back as well: 1,000.00 taken, 1,000.00 back and reversed, 500.00 more taken: the slip says 1,500.00 is held", async () => {
    const bkk = await the();
    const order = await makeOrder(bkk);
    const inn = await deposit(bkk, order, "deposit_in", 100000);
    const back = await deposit(bkk, order, "deposit_out", 100000, {
      deposit_source_id: inn.payment_id,
    });
    taken(await reverse(bkk, order, back.payment_id));
    await deposit(bkk, order, "deposit_in", 50000);
    expect(await heldNow(bkk, order)).toBe(150000);
    const all = await drawnAll(bkk, order);
    expect(all.map((p) => p.kind)).toEqual([
      "deposit_slip",
      "deposit_return_slip",
      "deposit_slip",
    ]);
    expect(all[2].content.deposit_held_after).toBe(150000);
  }, 120_000);

  it("before its return slip was made: the return is due no slip any more. The page says reversed, nothing is missing, the button makes nothing, and a later return gets a right slip", async () => {
    const bkk = await the();
    const order = await makeOrder(bkk);
    const inn = await deposit(bkk, order, "deposit_in", 300000);
    // While the order's name can't be printed, no paper is made.
    sqlValue(`
      insert into platform.order_buyers (tenant_id, order_id, name)
      values ('${bkk.id}', '${order}', 'Иван');`);
    const back = await deposit(bkk, order, "deposit_out", 100000, {
      deposit_source_id: inn.payment_id,
    });
    expect(await paperOfRow(bkk, order, back.payment_id)).toMatchObject({ paper: "missing" });
    taken(await reverse(bkk, order, back.payment_id));
    sqlValue(`update platform.order_buyers set name = 'Ivan' where order_id = '${order}';`);

    expect(await paperOfRow(bkk, order, back.payment_id)).toMatchObject({
      paper: "reversed",
      document_id: null,
    });
    expect(
      (await papersList(bkk.members.manager.db, bkk)).missing?.filter(
        (m) => m.order_id === order,
      ),
    ).toEqual([]);
    const pressed = await makeMissing(bkk.members.staff.db, bkk, back.payment_id);
    expect(pressed.error).toBeNull();
    expect(pressed.data?.ok).toBe(false);
    expect((await papers(order)).map((p) => p.kind)).toEqual(["DP"]);

    await deposit(bkk, order, "deposit_out", 300000, { deposit_source_id: inn.payment_id });
    const all = await drawnAll(bkk, order);
    expect(all.map((p) => p.kind)).toEqual(["deposit_slip", "deposit_return_slip"]);
    expect(all[1].content).toMatchObject({
      deposit_held_after: 0,
      deposit_return: { taken: 300000, kept: [], returned_earlier: 0 },
    });
    // Check 2 holds here: slips less return slips are what is held and kept.
    expect(await heldNow(bkk, order)).toBe(0);
  }, 120_000);

  it("a deposit taken and money kept from it can't be reversed at all (invalid_payment): nothing changes, and the papers stand", async () => {
    const bkk = await the();
    const order = await makeOrder(bkk);
    await addCharge(bkk, order, { total: 120000, groups: [[700, 120000]] });
    const inn = await deposit(bkk, order, "deposit_in", 300000);
    const kept = await deposit(bkk, order, "deposit_capture", 120000, {
      deposit_source_id: inn.payment_id,
    });
    for (const id of [inn.payment_id, kept.payment_id, kept.capture_id as string]) {
      const called = await reverse(bkk, order, id);
      expect(called.error).toBeNull();
      expect(called.data).toMatchObject({ ok: false, reason: "invalid_payment" });
    }
    await deposit(bkk, order, "deposit_out", 180000, { deposit_source_id: inn.payment_id });
    const all = await drawnAll(bkk, order);
    expect(all.map((p) => p.kind).sort()).toEqual([
      "deposit_return_slip",
      "deposit_slip",
      "tax_invoice",
    ]);
    const slip = all.find((p) => p.kind === "deposit_return_slip")!;
    expect(slip.content).toMatchObject({
      deposit_held_after: 0,
      deposit_return: {
        taken: 300000,
        kept: [{ charge: "rental", title: null, amount: 120000 }],
        returned_earlier: 0,
      },
    });
  }, 120_000);
});

describe("a refund that the server reverses", () => {
  const paidAndCredited = async (bkk: TestTenant) => {
    const order = await makeOrder(bkk);
    await addCharge(bkk, order, { total: 30000, groups: [[700, 30000]] });
    await serverPays(bkk, order, 30000, { received_at: next() });
    await addCharge(bkk, order, { kind: "difference", total: -30000, groups: [[700, -30000]] });
    return order;
  };

  it("after its credit note: 300.00 paid, 100.00 refunded and reversed, 200.00 refunded. The second note is made, starts from the whole invoice (280.37) and does not name the first as an earlier note", async () => {
    const bkk = await the();
    const order = await paidAndCredited(bkk);
    const first = await refund(bkk, order, 10000);
    taken(await reverse(bkk, order, first.payment_id));
    const second = await refund(bkk, order, 20000);
    expect(await paperOfRow(bkk, order, second.payment_id)).toMatchObject({ paper: "made" });
    const all = await drawnAll(bkk, order);
    expect(all.map((p) => p.kind)).toEqual(["tax_invoice", "credit_note", "credit_note"]);
    expect(all[2].content.rate_groups).toEqual([
      { rate_bp: 700, gross: 20000, net: 18692, vat: 1308 },
    ]);
    expect(all[2].content.corrects).toMatchObject({
      figures: { original: 28037, difference: 18692, right: 9345 },
      invoice_left: [{ rate_bp: 700, net: 28037, vat: 1963 }],
      earlier: [],
    });
    // The last 100.00: what is left, 93.45 and 6.55.
    await refund(bkk, order, 10000);
    const third = (await drawnAll(bkk, order))[3];
    expect(third.content.rate_groups).toEqual([
      { rate_bp: 700, gross: 10000, net: 9345, vat: 655 },
    ]);
    expect(third.content.corrects).toMatchObject({
      figures: { original: 9345, difference: 9345, right: 0 },
      earlier: [all[2].number],
    });
  }, 120_000);

  it("before its credit note was made: no note is due any more; the page says reversed and nothing is missing", async () => {
    const bkk = await the();
    const order = await paidAndCredited(bkk);
    sqlValue(`
      insert into platform.order_buyers (tenant_id, order_id, name)
      values ('${bkk.id}', '${order}', 'Иван');`);
    const first = await refund(bkk, order, 10000);
    expect(await paperOfRow(bkk, order, first.payment_id)).toMatchObject({ paper: "missing" });
    taken(await reverse(bkk, order, first.payment_id));
    sqlValue(`update platform.order_buyers set name = 'Ivan' where order_id = '${order}';`);
    expect(await paperOfRow(bkk, order, first.payment_id)).toMatchObject({ paper: "reversed" });
    const read = await orderDocuments(bkk.members.staff.db, bkk, order);
    expect(read.payments?.filter((p) => p.paper === "missing")).toEqual([]);
    const pressed = await makeMissing(bkk.members.staff.db, bkk, first.payment_id);
    expect(pressed.data?.ok).toBe(false);
    expect((await papers(order)).map((p) => p.kind)).toEqual(["TI"]);
  }, 120_000);
});
