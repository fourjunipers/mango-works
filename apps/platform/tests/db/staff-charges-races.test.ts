/**
 * Extra charges typed by staff (20270101002950) against everything else
 * that takes the order's row. Each race is forced, never timed: one session
 * makes its call and waits at a gate with its transaction open, the other
 * makes its call and is SEEN waiting for a lock, then the gate opens. Every
 * race runs both ways round. The deadlock count never moves, and the
 * ledger's invariants hold after each.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sqlBackground,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { deadlocks } from "./ledger";
import { chargesOf } from "./order-edits";
import {
  answer,
  between,
  order,
  pickUp,
  returnRental,
  revertPickup,
  statusOf,
  vehicle,
} from "./order-status";
import {
  addStaffCharge,
  addUnitCharge,
  bringBack,
  broken,
  done,
  handoverOf,
  must,
  outBike,
  type Out,
  staffChargesOf,
  sums,
  unitChargeTarget,
} from "./staff-charges";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
let before: number;
type Who = "owner" | "staff" | "mechanic" | "job";
type Answer = Record<string, unknown> & { ok?: boolean; reason?: string };

beforeAll(async () => {
  shop = await createTenant("extra-races");
  before = deadlocks();
}, 120_000);
afterEach(() => {
  expect(broken(shop)).toEqual([]);
  expect(deadlocks()).toBe(before);
});
afterAll(async () => deleteTenant(shop), 120_000);

const lit = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
const claims = (who: Who) =>
  who === "job"
    ? ""
    : `select set_config('request.jwt.claims', '${JSON.stringify({
        sub: shop.members[who].id,
        role: "authenticated",
      })}', true);`;

/** What a session answered: its last JSON line, or its error. */
const read = ({ out, failed }: { out: string; failed: string }): Answer => {
  if (failed) return { failed };
  const line = out
    .split("\n")
    .reverse()
    .find((l) => l.startsWith("{"));
  return line ? (JSON.parse(line) as Answer) : { failed: `no answer: ${out}` };
};

type Call = { who: Who; call: string };

/**
 * `first` makes its call and holds its locks at a gate; `second` makes its
 * call and is seen waiting for a lock; the gate opens. Both answers.
 */
async function forced(first: Call | Call[], second: Call): Promise<[Answer, Answer]> {
  const gate = await closedGate();
  const tag = randomUUID().slice(0, 8);
  const holder = sqlBackground(`
    begin;
    ${[first]
      .flat()
      .map((c) => `${claims(c.who)}\nselect ${c.call}::text;`)
      .join("\n")}
    ${gate.wait(`first-${tag}`)}
    commit;`);
  await holding(`first-${tag}`, holder);
  const waiter = sqlBackground(`
    begin;
    ${claims(second.who)}
    select ${second.call}::text /* second-${tag} */;
    commit;`);
  await seenWaitingForLock(`second-${tag}`);
  await gate.open();
  return [read(await holder), read(await waiter)];
}

const add = (o: Out, amount: number, key: string = randomUUID()): Call => ({
  who: "staff",
  call: `platform.add_staff_charge('${shop.id}', ${lit({
    order_id: o.orderId,
    unit_id: o.unitId,
    reason: "damage",
    amount,
    idempotency_key: key,
  })})`,
});
/** By the bike, with the hand-over it has when this is written. */
const addByBike = (unitId: string, amount: number, key: string = randomUUID()): Call => ({
  who: "mechanic",
  call: `platform.add_unit_charge('${shop.id}', ${lit({
    unit_id: unitId,
    handover_id: handoverOf(shop, unitId),
    reason: "damage",
    amount,
    idempotency_key: key,
  })})`,
});
const voids = (chargeId: string): Call => ({
  who: "staff",
  call: `platform.void_staff_charge('${shop.id}', ${lit({ charge_id: chargeId, reason: "Wrong bike" })})`,
});
const pays = (o: Out, amount: number): Call => ({
  who: "staff",
  call: `platform.record_payment('${shop.id}', ${lit({
    order_id: o.orderId,
    amount,
    method: "cash",
    idempotency_key: randomUUID(),
  })})`,
});
const keeps = (o: Out, depositId: string, amount: number): Call => ({
  who: "staff",
  call: `platform.record_deposit('${shop.id}', ${lit({
    order_id: o.orderId,
    kind: "deposit_capture",
    amount,
    deposit_source_id: depositId,
    idempotency_key: randomUUID(),
  })})`,
});
const returns = (o: Out): Call => ({
  who: "staff",
  call: `platform.return_rental('${shop.id}', '${o.orderId}', '${o.rentalId}', '{}'::jsonb)`,
});
const undoesReturn = (o: Out): Call => ({
  who: "owner",
  call: `platform.revert_return('${shop.id}', '${o.orderId}', '${o.rentalId}')`,
});
const undoesPickup = (o: Out): Call => ({
  who: "owner",
  call: `platform.revert_pickup('${shop.id}', '${o.orderId}', null)`,
});
const cancels = (o: Out): Call => ({
  who: "staff",
  call: `platform.cancel_order('${shop.id}', '${o.orderId}')`,
});
const archives: () => Call = () => ({
  who: "job",
  call: `platform_private.archive_settled_orders(now() + interval '30 days', 500, '${shop.id}')`,
});
const OK = { ok: true };

describe("two presses", () => {
  it("one key: one charge, the second answered with the first", async () => {
    const o = await outBike(shop);
    const key = randomUUID();
    const [one, two] = await forced(add(o, 800, key), add(o, 800, key));
    expect(one).toMatchObject(OK);
    expect(two).toEqual({ ...one, repeat: true });
    expect(staffChargesOf(o.orderId)).toBe("open 800");
  });

  it("two keys: two charges, both open", async () => {
    const o = await outBike(shop);
    const [one, two] = await forced(add(o, 800), add(o, 200));
    expect(one).toMatchObject({ ...OK, balance: 800 });
    expect(two).toMatchObject({ ...OK, balance: 1000 });
    expect(staffChargesOf(o.orderId)).toBe("open 800,open 200");
  });

  it("one key by the bike: saved twice, one charge; two keys: two", async () => {
    const o = await outBike(shop);
    const key = randomUUID();
    expect(await forced(addByBike(o.unitId, 800, key), addByBike(o.unitId, 800, key))).toEqual([
      OK,
      OK,
    ]);
    expect(staffChargesOf(o.orderId)).toBe("open 800");
    expect(await forced(addByBike(o.unitId, 1), addByBike(o.unitId, 2))).toEqual([OK, OK]);
    expect(staffChargesOf(o.orderId)).toBe("open 800,open 1,open 2");
  });

  it("one key on two orders at the same moment: one charge; the other is try_again, and then key_reused", async () => {
    const [a, b] = [await outBike(shop), await outBike(shop)];
    const key = randomUUID();
    const second = add(b, 800, key);
    const [one, two] = await forced(add(a, 800, key), second);
    expect(one).toMatchObject(OK);
    expect(two).toEqual({ ok: false, reason: "try_again" });
    expect(staffChargesOf(b.orderId)).toBe("");
    const again = await addStaffCharge(shop.members.staff.db, shop, {
      order_id: b.orderId,
      unit_id: b.unitId,
      reason: "damage",
      amount: 800,
      idempotency_key: key,
    });
    expect(again.data).toEqual({ ok: false, reason: "key_reused" });
  });
});

describe("against the ledger", () => {
  it("a payment of what is open: first the payment, the charge stays open; first the charge, the payment pays the older charge", async () => {
    const a = await outBike(shop, { charge: 1500 });
    const [paid, made] = await forced(pays(a, 1500), add(a, 800));
    expect(paid).toMatchObject(OK);
    expect(made).toMatchObject({ ...OK, open: 800, balance: 800 });

    const b = await outBike(shop, { charge: 1500 });
    const [first, second] = await forced(add(b, 800), pays(b, 1500));
    expect(first).toMatchObject({ ...OK, balance: 2300 });
    expect(second).toMatchObject({ ...OK, balance: 800 });
    expect(chargesOf(b.orderId).map((c) => [c.kind, c.allocated])).toEqual([
      ["booking", 1500],
      ["staff_charge", 0],
    ]);
  });

  it("the deposit kept: first the keeping, nothing is open to keep; first the charge, it is kept against it", async () => {
    const a = await outBike(shop, { charge: 1500, paid: 1500, deposit: 3000 });
    const [kept, made] = await forced(
      // Refused, but its transaction holds the order's row all the same.
      keeps(a, a.depositId!, 800),
      add(a, 800),
    );
    expect(kept).toMatchObject({ ok: false, reason: "overpayment", open: 0 });
    expect(made).toMatchObject({ ...OK, open: 800 });

    const b = await outBike(shop, { charge: 1500, paid: 1500, deposit: 3000 });
    const [first, second] = await forced(add(b, 800), keeps(b, b.depositId!, 800));
    expect(first).toMatchObject(OK);
    expect(second).toMatchObject(OK);
    expect(await sums(shop, b.orderId)).toMatchObject({ open: 0, held: 2200 });
  });

  it("a void against a payment on the same charge: one of the two wins, never both", async () => {
    const make = async (o: Out) =>
      String(
        done(
          await addStaffCharge(shop.members.staff.db, shop, {
            order_id: o.orderId,
            unit_id: o.unitId,
            reason: "damage",
            amount: 800,
          }),
        ).charge_id,
      );
    const a = await outBike(shop);
    const [voided, late] = await forced(voids(await make(a)), pays(a, 800));
    expect(voided).toMatchObject(OK);
    expect(late).toMatchObject({ ok: false, reason: "overpayment", open: 0 });
    expect(await sums(shop, a.orderId)).toMatchObject({ open: 0, credit: 0 });

    const b = await outBike(shop);
    const [paid, refused] = await forced(pays(b, 800), voids(await make(b)));
    expect(paid).toMatchObject(OK);
    expect(refused).toEqual({ ok: false, reason: "has_payments" });
    expect(staffChargesOf(b.orderId)).toBe("open 800");

    const c = await outBike(shop);
    const id = await make(c);
    const [one, two] = await forced(voids(id), voids(id));
    expect(one).toMatchObject(OK);
    expect(two).toMatchObject({ ...OK, repeat: true });
  });
});

describe("against the order's own changes", () => {
  it("an edit of the dates", async () => {
    // Bike B, not out yet, on the same order: its dates move.
    const scene = async () => {
      const [a, b] = [await vehicle(shop), await vehicle(shop)];
      const { start, end } = between(-60, 600);
      const o = await order(shop, [
        { product: a.id, from: start, to: end, unit: a.units[0] },
        { product: b.id, from: start, to: end, unit: b.units[0] },
      ]);
      must(
        await answer(
          pickUp(shop.members.staff.db, shop, o.orderId, { rental_ids: [o.rentalIds[0]] }),
        ),
      );
      const out = { ...o, unitId: a.units[0], rentalId: o.rentalIds[0] } as Out;
      const moves: Call = {
        who: "staff",
        call: `platform.change_rental_dates('${shop.id}', '${o.orderId}', ${lit({
          rentals: [
            {
              rental_id: o.rentalIds[1],
              starts_at: start.toISOString(),
              ends_at: new Date(end.getTime() + 3_600_000).toISOString(),
            },
          ],
          priced_as: "booked",
        })})`,
      };
      return { out, moves };
    };
    for (const chargeFirst of [true, false]) {
      const { out, moves } = await scene();
      const got = chargeFirst
        ? await forced(add(out, 800), moves)
        : await forced(moves, add(out, 800));
      expect(got).toMatchObject([OK, OK]);
      expect(staffChargesOf(out.orderId)).toBe("open 800");
    }
  });

  it("a return, and a return undone", async () => {
    for (const chargeFirst of [true, false]) {
      const o = await outBike(shop);
      expect(
        chargeFirst ? await forced(add(o, 800), returns(o)) : await forced(returns(o), add(o, 800)),
      ).toMatchObject([OK, OK]);
      expect(staffChargesOf(o.orderId)).toBe("open 800");
      expect(
        chargeFirst
          ? await forced(add(o, 200), undoesReturn(o))
          : await forced(undoesReturn(o), add(o, 200)),
      ).toMatchObject([OK, OK]);
      expect(staffChargesOf(o.orderId)).toBe("open 800,open 200");
    }
  });

  it("a pickup undone, and a cancel after it: the charge that comes second is refused, the one that came first goes with the order", async () => {
    const a = await outBike(shop);
    expect(await forced(undoesPickup(a), add(a, 800))).toMatchObject([
      OK,
      { ok: false, reason: "not_picked_up" },
    ]);
    const b = await outBike(shop);
    expect(await forced([undoesPickup(b), cancels(b)], add(b, 800))).toMatchObject([
      OK,
      { ok: false, reason: "order_canceled" },
    ]);
    expect(staffChargesOf(b.orderId)).toBe("");

    // First the charge: a bike that is out can't be canceled; the cancel
    // waits, then says so, and the charge stands.
    const c = await outBike(shop);
    expect(await forced(add(c, 800), cancels(c))).toMatchObject([
      OK,
      { ok: false, reason: "not_cancellable" },
    ]);
    must(await answer(revertPickup(shop.members.owner.db, shop, c.orderId)));
    must(read(await sqlBackground(`begin; ${claims("staff")} select ${cancels(c).call}::text; commit;`)) as { ok: boolean });
    expect(staffChargesOf(c.orderId)).toBe("void 800");
  });

  it("the archive job: first the job, order_archived (the mechanic: ask_owner_or_manager); first the charge, the job skips the order", async () => {
    const settled = async () => {
      const o = await outBike(shop, { charge: 1500, paid: 1500 });
      await bringBack(shop, o);
      return o;
    };
    const a = await settled();
    const [ran, late] = await forced(archives(), add(a, 800));
    expect(ran).toMatchObject({ archived: 1 });
    expect(late).toEqual({ ok: false, reason: "order_archived" });
    expect(statusOf(a.orderId)).toBe("archived");

    const m = await settled();
    const [, asked] = await forced(archives(), addByBike(m.unitId, 800));
    expect(asked).toEqual({ ok: false, reason: "ask_owner_or_manager" });
    expect(staffChargesOf(m.orderId)).toBe("");

    // The job never waits (skip locked), so nothing is seen waiting: it
    // runs while the charge's session stands at its gate.
    const b = await settled();
    const gate = await closedGate();
    const tag = `arch-${randomUUID().slice(0, 8)}`;
    const holder = sqlBackground(
      `begin; ${claims("staff")} select ${add(b, 800).call}::text; ${gate.wait(tag)} commit;`,
    );
    await holding(tag, holder);
    const job = read(await sqlBackground(`select ${archives().call}::text;`));
    expect(job).toMatchObject({ archived: 0, skipped: 1 });
    await gate.open();
    expect(read(await holder)).toMatchObject(OK);
    expect(read(await sqlBackground(`select ${archives().call}::text;`))).toMatchObject({
      archived: 0,
    });
    expect(statusOf(b.orderId)).toBe("booked");
  });
});

describe("the bike moves on while the mechanic presses", () => {
  it("back from one customer and out to the next in between: handover_changed, nobody is charged; the screen shows the next one, and only then is he", async () => {
    const bike = await vehicle(shop);
    // The first has six seconds left; the next starts at its end.
    const now = between(-60, 0.1);
    const one = await order(shop, [
      { product: bike.id, from: now.start, to: now.end, unit: bike.units[0] },
    ]);
    must(await answer(pickUp(shop.members.staff.db, shop, one.orderId)));
    const next = { start: now.end, end: between(0, 600).end };
    const two = await order(shop, [
      { product: bike.id, from: next.start, to: next.end, unit: bike.units[0] },
    ]);
    const o = { ...one, unitId: bike.units[0], rentalId: one.rentalIds[0] } as Out;
    const got = await forced(
      [
        returns(o),
        { who: "staff", call: `pg_sleep_until('${next.start.toISOString()}')` },
        { who: "staff", call: `platform.pick_up('${shop.id}', '${two.orderId}', null)` },
      ],
      addByBike(bike.units[0], 800),
    );
    expect(got[0]).toMatchObject(OK);
    expect(got[1]).toEqual({ ok: false, reason: "handover_changed" });
    expect(staffChargesOf(one.orderId) + staffChargesOf(two.orderId)).toBe("");
    const shown = await unitChargeTarget(shop.members.mechanic.db, shop, bike.units[0]);
    expect(shown).toMatchObject({ ok: true, state: "out" });
    expect(
      (
        await addUnitCharge(shop.members.mechanic.db, shop, {
          unit_id: bike.units[0],
          handover_id: shown.handover_id,
          reason: "damage",
          amount: 800,
        })
      ).data,
    ).toEqual(OK);
    expect(staffChargesOf(two.orderId)).toBe("open 800");
  });

  it("a bike's delete holds its row: the charge waits holding the order's row, and the delete, which wants no order, is refused by the bike's own past", async () => {
    const o = await outBike(shop);
    await bringBack(shop, o);
    const gate = await closedGate();
    const tag = `unit-${randomUUID().slice(0, 8)}`;
    const holder = sqlBackground(`
      begin;
      select 1 from platform.units where id = '${o.unitId}' for update;
      ${gate.wait(tag)}
      commit;`);
    await holding(tag, holder);
    const press = `press-${randomUUID().slice(0, 8)}`;
    const waiter = sqlBackground(
      `begin; ${claims("staff")} select ${add(o, 800).call}::text /* ${press} */; commit;`,
    );
    await seenWaitingForLock(press);
    // Nothing is written yet: the bike's row comes before the charge.
    expect(
      sqlValue(
        `select count(*) from pg_locks l join pg_stat_activity a on a.pid = l.pid
         where a.query like '%${press}%' and a.query not like '%pg_locks%'
           and l.relation = 'platform.order_charges'::regclass and l.mode = 'RowExclusiveLock';`,
      ),
    ).toBe("0");
    await gate.open();
    expect(read(await waiter)).toMatchObject(OK);
    await holder;
    const gone = await sqlBackground(`delete from platform.units where id = '${o.unitId}';`);
    expect(gone.failed).not.toBe("");
  });

  it("two bikes of one order charged at once, each by its own mechanic's press: both saved", async () => {
    const [a, b] = [await vehicle(shop), await vehicle(shop)];
    const { start, end } = between(-60, 600);
    const o = await order(shop, [
      { product: a.id, from: start, to: end, unit: a.units[0] },
      { product: b.id, from: start, to: end, unit: b.units[0] },
    ]);
    must(await answer(pickUp(shop.members.staff.db, shop, o.orderId)));
    must(await answer(returnRental(shop.members.staff.db, shop, o.orderId, o.rentalIds[0])));
    expect(await forced(addByBike(a.units[0], 1), addByBike(b.units[0], 2))).toEqual([OK, OK]);
    expect(staffChargesOf(o.orderId)).toBe("open 1,open 2");
  });
});
