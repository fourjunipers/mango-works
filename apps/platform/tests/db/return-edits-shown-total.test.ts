/**
 * Issue 234: Edit return time and Change late charge send back the figures
 * their preview showed, and Confirm refuses total_changed, with nothing
 * sent, when it prices the edit otherwise now.
 *
 * The dialogs preview through lib/order-changes.ts editReturnFor() and
 * changeLateFor(); Confirm builds the edit again from what the database
 * holds now (lib/order-edit-confirm.ts confirmEditReturn() and
 * confirmChangeLate(), the code the actions run) and compares, to the
 * satang: for Edit return time the late charge and the difference (with an
 * amount typed, the figures priced with it: Mark, 15 Dec 2026, D1); for
 * Change late charge the late charge now, the amount typed and the
 * difference (D2). These edits price a time staff picked or an amount they
 * typed by the order's own late rules (as booked), so only a change to the
 * order moves a figure: here, a second change to the same late charge made
 * meanwhile.
 *
 * Fixed past days (Mark, 15 Dec 2026): each case has a vehicle of its own
 * and a slot of its own in October 2026 (three days and an hour, the first
 * from 10:00 Bangkok on 1 October, all over by 23 October), booked
 * for two days and returned 30 minutes past the booked end: one late day,
 * ฿300. Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  changeContext,
  changeLateFor,
  editReturnFor,
  returnFor,
  type ChangeContext,
  type LateOverride,
} from "@/lib/order-changes";
import {
  confirmChangeLate,
  confirmEditReturn,
  type ConfirmSend,
  type Confirmed,
  type ShownEditReturn,
  type ShownLateChange,
} from "@/lib/order-edit-confirm";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { customer, vehicle, answer, pickUpEnded } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

const MIN = 60_000;
const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;

let shop: TestTenant;
type Member = "owner" | "staff";
const db = (who: Member) => shop.members[who].db;

function run(statement: string) {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
  return done.out;
}

beforeAll(async () => {
  shop = await createTenant("shown-returns", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 120_000);
afterAll(async () => deleteTenant(shop));

/** The shop's settings, written straight (as late-charge-change.test.ts writes them). */
beforeEach(() => {
  run(`update platform.tenants set late_return_grace_minutes = 0, staff_can_change_price = true, staff_can_waive_late_charge = true,
       staff_can_edit_return_time = true where id = '${shop.id}';`);
  run(`
    insert into platform.pricing_settings (tenant_id, currency, deposit_mode, day_counting, late_hourly)
    values ('${shop.id}', 'THB', 'none', 'periods_24h', false)
    on conflict (tenant_id) do update set deposit_mode = 'none', day_counting = 'periods_24h', late_hourly = false;`);
});

// ------------------------------------------------------------------ days

/** 10:00 Bangkok on Thursday 1 October 2026. */
const D0 = Date.parse("2026-10-01T03:00:00Z");
let slots = 0;
const SLOT = 3 * DAY + 60 * MIN;
/** A slot of its own for each case: booked for two days, back 30 minutes late, edited to a day later at most. */
function times() {
  const start = D0 + slots++ * SLOT;
  if (slots > 8) throw new Error("October has room for eight cases");
  return {
    start: new Date(start),
    end: new Date(start + 2 * DAY),
    back: new Date(start + 2 * DAY + 30 * MIN),
    /** A day later than the return: two late days. */
    later: new Date(start + 3 * DAY + 30 * MIN),
  };
}

// ------------------------------------------------------------------ calls

type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;

async function call(
  fn: string,
  args: Record<string, unknown>,
  who: Member = "staff",
): Promise<Answer> {
  const { data, error } = await db(who).rpc(
    fn as never,
    { p_tenant_id: shop.id, ...args } as never,
  );
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}

const send =
  (who: Member = "staff"): ConfirmSend =>
  async (fn, args) => {
    const { data, error } = await db(who).rpc(fn as never, args as never);
    if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
    return data as unknown as Answer as never;
  };

async function ctxOf(
  orderId: string,
  who: Member = "staff",
): Promise<ChangeContext> {
  const ctx = await changeContext(db(who) as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

// ------------------------------------------------------------------ orders

type Returned = {
  orderId: string;
  rentalId: string;
  t: ReturnType<typeof times>;
};

/** Two days on a bike of its own at ฿300 a day, picked up at the start and returned a day late (฿300); paid in full when `paid`. */
async function lateReturned(paid: boolean): Promise<Returned> {
  const t = times();
  const bike = await vehicle(shop, 1);
  const priced = await db("owner").rpc("save_product_pricing", {
    p_product_id: bike.id,
    p_settings: {
      pricing_method: "per_period",
      price_amount: thb(300),
      price_period: "day",
    } as never,
  });
  if (priced.error) throw new Error(priced.error.message);
  const saved = await bookAsStaff(db("owner") as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: [{ productId: bike.id, quantity: 1, start: t.start, end: t.end }],
    idempotencyKey: randomUUID(),
  });
  if (!saved.ok) throw new Error(`book: ${JSON.stringify(saved)}`);
  const orderId = saved.booking_id;
  const rentalId = saved.lines[0].rental_ids[0];
  const picked = await answer(pickUpEnded(shop.members.owner.db, shop, orderId));
  expect(picked, `pick up ${JSON.stringify(picked)}`).toMatchObject({
    ok: true,
  });
  run(
    `update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`,
  );
  const built = await returnFor(
    await ctxOf(orderId, "owner"),
    rentalId,
    t.back,
    null,
    "Back earlier",
    new Date(),
    null,
  );
  if (!built.ok) throw new Error(`return: ${JSON.stringify(built)}`);
  const back = await call(
    "return_rental",
    { p_order_id: orderId, p_rental_id: rentalId, p_request: built.request },
    "owner",
  );
  expect(back, `return ${JSON.stringify(back)}`).toMatchObject({ ok: true });
  expect(lateTotal(orderId)).toBe(thb(300));
  if (paid) {
    const owed = Number(
      sqlValue(
        `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status <> 'void';`,
      ),
    );
    const payment = await call(
      "record_payment",
      {
        p_payment: {
          order_id: orderId,
          amount: owed,
          method: "cash",
          kind: "payment",
          idempotency_key: randomUUID(),
        },
      },
      "owner",
    );
    expect(payment, "payment").toMatchObject({ ok: true });
  }
  return { orderId, rentalId, t };
}

/** The live late charges and differences beside them. */
const lateTotal = (orderId: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status <> 'void' and kind in ('late_return', 'difference');`,
    ),
  );

/** Everything either edit could have written. */
function written(orderId: string): string {
  return sqlValue(`select json_build_object(
    'charges', (select coalesce(json_agg(json_build_object('id', c.id, 'kind', c.kind, 'status', c.status, 'total', c.total) order by c.id), '[]')
      from platform.order_charges c where c.order_id = '${orderId}'),
    'rentals', (select coalesce(json_agg(json_build_object('id', n.id, 'returned_at', n.returned_at, 'late_charged', n.late_charged, 'return_charge_id', n.return_charge_id) order by n.id), '[]')
      from platform.rentals n where n.order_id = '${orderId}'),
    'blocks', (select coalesce(json_agg(json_build_object('id', b.id, 'period', b.period) order by b.id), '[]')
      from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${orderId}'),
    'audit', (select count(*) from platform.audit_events a where a.entity_id = '${orderId}')
  )::text;`);
}

async function refusedUnwritten(
  r: Returned,
  confirm: () => Promise<Confirmed>,
) {
  const before = { rows: written(r.orderId), late: lateTotal(r.orderId) };
  const confirmed = await confirm();
  expect({ confirmed, late: lateTotal(r.orderId) }).toEqual({
    confirmed: { sent: false, answer: { ok: false, reason: "total_changed" } },
    late: before.late,
  });
  expect(written(r.orderId)).toBe(before.rows);
}

function landed(r: Returned, confirmed: Confirmed, late: number) {
  expect(confirmed, JSON.stringify(confirmed)).toMatchObject({
    sent: true,
    answer: { ok: true },
  });
  expect(lateTotal(r.orderId)).toBe(late);
}

/** The owner changes the late charge to `amount` meanwhile (a second change to the same charge). */
async function ownerChanges(r: Returned, amount: number) {
  const built = await changeLateFor(
    await ctxOf(r.orderId, "owner"),
    r.rentalId,
    { amount, reason: "Agreed" },
  );
  if (!built.ok || !built.request)
    throw new Error(`change: ${JSON.stringify(built)}`);
  const answer = await call(
    "change_late_charge",
    {
      p_order_id: r.orderId,
      p_rental_id: r.rentalId,
      p_request: built.request,
    },
    "owner",
  );
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
}

// ------------------------------------------------------------------ Edit return time

/** What Edit return time shows (with an amount typed, the preview priced with it: D1), and sends back. */
async function previewEdit(
  r: Returned,
  at: Date,
  override: LateOverride | null = null,
): Promise<ShownEditReturn> {
  const built = await editReturnFor(
    await ctxOf(r.orderId),
    r.rentalId,
    at,
    "Corrected",
    null,
    override,
  );
  if (!built.ok) throw new Error(JSON.stringify(built));
  return { amount: built.preview.amount, difference: built.preview.difference };
}
const confirmShownEdit = async (
  r: Returned,
  at: Date,
  shown: ShownEditReturn,
  override: LateOverride | null = null,
) =>
  confirmEditReturn(
    await ctxOf(r.orderId),
    r.rentalId,
    at,
    "Corrected",
    null,
    override,
    shown,
    send(),
  );

describe("Edit return time: Confirm commits only the figures it showed", () => {
  // E0: nothing changed between the preview and Confirm.
  it("E0: back a day late (฿300), corrected to two days late, shown ฿600; nothing changed: ฿600 commits", async () => {
    const r = await lateReturned(false);
    const shown = await previewEdit(r, r.t.later);
    expect(shown).toEqual({ amount: thb(600), difference: null });
    landed(r, await confirmShownEdit(r, r.t.later, shown), thb(600));
  });

  // E1: a second change to the same late charge, made meanwhile: the
  // corrected time carries it (฿300 cut to ฿200: two days are ฿400).
  for (const paid of [false, true])
    it(`E1 (${paid ? "paid" : "unpaid"}): corrected to two days late, shown; the owner cuts the late charge to ฿200 before Confirm: total_changed, nothing written; previewed again, it commits`, async () => {
      const r = await lateReturned(paid);
      const shown = await previewEdit(r, r.t.later);
      expect(shown.amount).toBe(thb(600));
      await ownerChanges(r, thb(200));
      await refusedUnwritten(r, () => confirmShownEdit(r, r.t.later, shown));
      const again = await previewEdit(r, r.t.later);
      expect(again.amount).toBe(thb(400));
      landed(r, await confirmShownEdit(r, r.t.later, again), thb(400));
    });

  // No case for a setting changed before Confirm: the late rules (grace,
  // day counting, hourly) are the order's own, as booked
  // (orders.charge_rules, read through rulesFromStored()), so the shop's
  // settings changed later move none of these figures.

  // E3 (D1): ฿0 typed: the typed preview's figures are shown and sent.
  it("E3: corrected to two days late with ฿0 typed (waived), shown ฿0; nothing changed: ฿0 commits", async () => {
    const r = await lateReturned(false);
    const waived = { amount: 0, reason: "Our mistake" };
    const shown = await previewEdit(r, r.t.later, waived);
    expect(shown.amount).toBe(0);
    landed(r, await confirmShownEdit(r, r.t.later, shown, waived), 0);
  });
});

// ------------------------------------------------------------------ Change late charge

/** What Change late charge shows, and sends back (D2: the late charge now too). */
async function previewLate(
  r: Returned,
  change: LateOverride,
): Promise<ShownLateChange> {
  const built = await changeLateFor(await ctxOf(r.orderId), r.rentalId, change);
  if (!built.ok) throw new Error(JSON.stringify(built));
  const { current, amount, difference } = built.preview;
  if (amount === null) throw new Error("no amount");
  return { current, amount, difference };
}
const confirmShownLate = async (
  r: Returned,
  change: LateOverride,
  shown: ShownLateChange,
) =>
  confirmChangeLate(await ctxOf(r.orderId), r.rentalId, change, shown, send());

describe("Change late charge: Confirm commits only the figures it showed", () => {
  const half = { amount: thb(150), reason: "Agreed at the counter" };

  // L0: nothing changed.
  it("L0 (paid): ฿300 changed to ฿150, shown with a difference of −฿150; nothing changed: it commits", async () => {
    const r = await lateReturned(true);
    const shown = await previewLate(r, half);
    expect(shown).toEqual({
      current: thb(300),
      amount: thb(150),
      difference: -thb(150),
    });
    landed(r, await confirmShownLate(r, half, shown), thb(150));
  });

  // L1 (D2): a second change meanwhile moves the late charge now, even
  // where the amount typed and (unpaid) the difference stay.
  for (const paid of [false, true])
    it(`L1 (${paid ? "paid" : "unpaid"}): ฿300 to ฿150 shown; the owner changes it to ฿250 before Confirm: total_changed, nothing written; previewed again (now ฿250), ฿150 commits`, async () => {
      const r = await lateReturned(paid);
      const shown = await previewLate(r, half);
      expect(shown.current).toBe(thb(300));
      await ownerChanges(r, thb(250));
      await refusedUnwritten(r, () => confirmShownLate(r, half, shown));
      const again = await previewLate(r, half);
      expect(again.current).toBe(thb(250));
      landed(r, await confirmShownLate(r, half, again), thb(150));
    });
});
