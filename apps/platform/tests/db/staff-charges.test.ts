/**
 * Extra charges typed by staff (20270101002950): who may, what is refused
 * and in which order, the key, the mechanic's way in by the bike, the void,
 * the table's own rules, and that the typed text is in no log and no error.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { roles } from "@/lib/roles";
import { mayChargeByUnit } from "@/lib/staff-charges";
import {
  createTenant,
  createUser,
  deleteAccount,
  deleteTenant,
  deleteUser,
  NEW_STACK,
  ownTokenClient,
  serviceClient,
  sql,
  sqlValue,
  type Db,
  type TestTenant,
  type TestUser,
} from "./helpers";
import { taken } from "./ledger";
import {
  answer,
  archiveOrder,
  between,
  cancel,
  order,
  pickUp,
  returnRental,
  revertPickup,
  revertReturn,
  unarchiveOrder,
  vehicle,
} from "./order-status";
import { gear, swapUnit } from "./rental-changes";
import {
  addStaffCharge,
  addUnitCharge,
  bringBack,
  broken,
  done,
  handoverOf,
  keepDeposit,
  must,
  outBike,
  type Out,
  rawCall,
  run,
  staffChargesOf,
  stored,
  unitChargeTarget,
  voidStaffCharge,
} from "./staff-charges";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const MAX = 1_000_000_000;
let shop: TestTenant;
let other: TestTenant;
let outsider: TestUser;
let removed: TestUser;
const staff = () => shop.members.staff.db;
const mechanic = () => shop.members.mechanic.db;

beforeAll(async () => {
  [shop, other, outsider, removed] = await Promise.all([
    createTenant("extra-rules"),
    createTenant("extra-rules-other"),
    createUser("extra-outsider"),
    createUser("extra-removed"),
  ]);
  // A person taken off the team: a member once, not now.
  run(`
    insert into platform.memberships (tenant_id, user_id, role) values ('${shop.id}', '${removed.id}', 'staff');
    delete from platform.memberships where tenant_id = '${shop.id}' and user_id = '${removed.id}';`);
});
afterEach(() => {
  expect(broken(shop)).toEqual([]);
  expect(broken(other)).toEqual([]);
});
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
  await Promise.all([deleteUser(outsider), deleteUser(removed)]);
});

const fuel = (o: Pick<Out, "orderId" | "unitId">, more: Record<string, unknown> = {}) => ({
  order_id: o.orderId,
  unit_id: o.unitId,
  reason: "fuel",
  amount: 500,
  ...more,
});
/** The same by the bike alone. */
const byBike = (o: Pick<Out, "unitId">, more: Record<string, unknown> = {}) => ({
  unit_id: o.unitId,
  reason: "damage",
  amount: 500,
  ...more,
});
const refused = (reason: string) => ({ ok: false, reason });
/** How many staff charges, rows and audit lines the shop has. */
const counts = () =>
  sqlValue(`select (select count(*) from platform.order_charges where tenant_id = '${shop.id}')
    || ' ' || (select count(*) from platform.staff_charges where tenant_id = '${shop.id}')
    || ' ' || (select count(*) from platform.audit_events where tenant_id = '${shop.id}');`);

describe("who may", () => {
  it("add_staff_charge(): owner, manager and staff; a mechanic, a driver, a removed member, a stranger, another shop's owner and the server are not_allowed, nothing written", async () => {
    const o = await outBike(shop);
    const before = counts();
    const refusedOnes: [string, Db][] = [
      ["mechanic", mechanic()],
      ["driver", shop.members.driver.db],
      ["removed", removed.db],
      ["stranger", outsider.db],
      ["another shop's owner", other.members.owner.db],
      ["the server", serviceClient()],
    ];
    for (const [who, db] of refusedOnes) {
      const got = await addStaffCharge(db, shop, fuel(o));
      if (who === "the server") expect(got.error?.code, who).toBe("42501");
      else expect(got.data, who).toEqual(refused("not_allowed"));
    }
    expect(counts()).toBe(before);
    for (const role of ["owner", "manager", "staff"] as const) {
      const made = done(await addStaffCharge(shop.members[role].db, shop, fuel(o)));
      expect(stored(String(made.charge_id)).row, role).toMatchObject({
        created_by: shop.members[role].id,
      });
    }
  });

  it("add_unit_charge(): the same three and the mechanic; a driver and the others are not_allowed", async () => {
    const o = await outBike(shop);
    const before = counts();
    for (const db of [shop.members.driver.db, removed.db, outsider.db, other.members.mechanic.db])
      expect((await addUnitCharge(db, shop, byBike(o))).data).toEqual(refused("not_allowed"));
    expect(counts()).toBe(before);
    for (const role of ["owner", "manager", "staff", "mechanic"] as const)
      expect((await addUnitCharge(shop.members[role].db, shop, byBike(o))).data, role).toEqual({
        ok: true,
      });
    expect(staffChargesOf(o.orderId).split(",")).toHaveLength(4);
  });

  it("void_staff_charge(): owner, manager and staff; a mechanic and the others are not_allowed", async () => {
    const o = await outBike(shop);
    const make = async () =>
      String(done(await addStaffCharge(staff(), shop, fuel(o))).charge_id);
    const id = await make();
    for (const db of [
      mechanic(),
      shop.members.driver.db,
      removed.db,
      outsider.db,
      other.members.owner.db,
    ])
      expect((await voidStaffCharge(db, shop, id)).data).toEqual(refused("not_allowed"));
    expect(stored(id).status).toBe("open");
    for (const role of ["owner", "manager", "staff"] as const)
      expect(done(await voidStaffCharge(shop.members[role].db, shop, await make()))).toMatchObject({
        ok: true,
      });
  });

  it.runIf(NEW_STACK)("on the new stack a member's own token can't call the two that take an amount (42501), and can call the void", async () => {
    const o = await outBike(shop);
    const own = ownTokenClient(shop.members.owner);
    expect((await addStaffCharge(own, shop, fuel(o))).error?.code).toBe("42501");
    expect((await addUnitCharge(own, shop, byBike(o))).error?.code).toBe("42501");
    expect((await voidStaffCharge(own, shop, randomUUID())).data).toEqual(refused("not_found"));
  });

  it("the role comes before the shape: a mechanic's empty request is not_allowed, a staff member's is invalid_request", async () => {
    expect((await rawCall(mechanic(), "add_staff_charge", shop, {})).data).toEqual(
      refused("not_allowed"),
    );
    expect((await rawCall(staff(), "add_staff_charge", shop, {})).error).toMatchObject({
      code: "22023",
    });
  });
});

describe("what is refused, in this order: the shape, the order, its state, the bike, the amount", () => {
  it("the shape (22023): keys, types, reasons, notes, fractions; a missing key and a missing note for 'other' have reasons of their own", async () => {
    const o = await outBike(shop);
    const before = counts();
    const bad: [string, unknown][] = [
      ["not an object", []],
      ["null", null],
      ["an unknown key", fuel(o, { currency: "VND" })],
      ["no order", fuel(o, { order_id: null })],
      ["an order that is no id", fuel(o, { order_id: "1" })],
      ["no bike", fuel(o, { unit_id: null })],
      ["an unknown reason", fuel(o, { reason: "theft" })],
      ["no reason", fuel(o, { reason: null })],
      ["a reason that is no text", fuel(o, { reason: 1 })],
      ["no amount", fuel(o, { amount: null })],
      ["half a unit", fuel(o, { amount: 1.5 })],
      ["an amount in words", fuel(o, { amount: "ten" })],
      ["an amount that is true", fuel(o, { amount: true })],
      ["a note that is no text", fuel(o, { note: 5 })],
      ["a note of 501", fuel(o, { note: "n".repeat(501) })],
      ["a key that is no id", fuel(o, { idempotency_key: "k" })],
    ];
    for (const [what, request] of bad) {
      const sent =
        request && !Array.isArray(request)
          ? { idempotency_key: randomUUID(), ...(request as object) }
          : request;
      const got = await rawCall(staff(), "add_staff_charge", shop, sent);
      expect(got.error?.code, what).toBe("22023");
    }
    expect((await rawCall(staff(), "add_staff_charge", shop, fuel(o))).data).toEqual(
      refused("idempotency_key_required"),
    );
    for (const note of [undefined, null, "", "   "])
      expect((await addStaffCharge(staff(), shop, fuel(o, { reason: "other", note }))).data).toEqual(
        refused("note_needed"),
      );
    expect(counts()).toBe(before);
    // 500 characters are taken, by characters and not by bytes.
    done(await addStaffCharge(staff(), shop, fuel(o, { reason: "other", note: "ก".repeat(500) })));
    // A blank note with another reason is no note.
    const blank = done(await addStaffCharge(staff(), shop, fuel(o, { note: "  " })));
    expect(stored(String(blank.charge_id)).row.note).toBeNull();
  });

  it("another shop's order and one that is nowhere are not_found, whatever else is wrong", async () => {
    const theirs = await outBike(other);
    for (const order_id of [theirs.orderId, randomUUID()])
      expect(
        (await addStaffCharge(staff(), shop, fuel(theirs, { order_id, amount: 0 }))).data,
      ).toEqual(refused("not_found"));
  });

  it("the state comes before the bike and the amount: not picked up yet; canceled", async () => {
    const o = await outBike(shop, { pickedUp: false });
    const bad = { unit_id: randomUUID(), amount: 0 };
    expect((await addStaffCharge(staff(), shop, fuel(o, bad))).data).toEqual(refused("not_picked_up"));
    must(await answer(cancel(staff(), shop, o.orderId)));
    expect((await addStaffCharge(staff(), shop, fuel(o, bad))).data).toEqual(
      refused("order_canceled"),
    );
  });

  it("the bike comes before the amount: one of another order, another shop's, a helmet; one of this order that hasn't left is not_picked_up", async () => {
    const [a, b, elsewhere, theirs, helmet] = [
      await vehicle(shop),
      await vehicle(shop),
      await outBike(shop),
      await outBike(other),
      await gear(shop),
    ];
    const { start, end } = between(-60, 600);
    const o = await order(shop, [
      { product: a.id, from: start, to: end, unit: a.units[0] },
      { product: b.id, from: start, to: end, unit: b.units[0] },
      { product: helmet, from: start, to: end, parent: 0, type: "gear" },
    ]);
    must(
      await answer(
        pickUp(staff(), shop, o.orderId, { rental_ids: [o.rentalIds[0], o.rentalIds[2]] }),
      ),
    );
    const at = (unit_id: string) =>
      addStaffCharge(staff(), shop, fuel({ orderId: o.orderId, unitId: unit_id }, { amount: 0 }));
    for (const unit of [elsewhere.unitId, theirs.unitId, randomUUID()])
      expect((await at(unit)).data).toEqual(refused("unit_not_on_order"));
    // A helmet is lost with the bike it went with: the bike is named.
    const helmetUnit = sqlValue(
      `select b.unit_id from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.rental_id = '${o.rentalIds[2]}' limit 1;`,
    );
    expect(helmetUnit).not.toBe("");
    expect((await at(helmetUnit)).data).toEqual(refused("unit_not_on_order"));
    expect((await at(b.units[0])).data).toEqual(refused("not_picked_up"));
    expect((await at(a.units[0])).data).toEqual({ ...refused("invalid_amount"), max: MAX });
  });

  it("the amount: 0, less, and one over the limit are invalid_amount; 1 and the limit are taken", async () => {
    const o = await outBike(shop);
    for (const amount of [0, -1, MAX + 1, 999_999_999_999_999])
      expect((await addStaffCharge(staff(), shop, fuel(o, { amount }))).data, String(amount)).toEqual(
        { ...refused("invalid_amount"), max: MAX },
      );
    expect(staffChargesOf(o.orderId)).toBe("");
    done(await addStaffCharge(staff(), shop, fuel(o, { amount: 1 })));
    done(await addStaffCharge(staff(), shop, fuel(o, { amount: MAX })));
    expect(staffChargesOf(o.orderId)).toBe(`open 1,open ${MAX}`);
  });

  it("allowed while the bike is out, once it is back, and after its return is undone; not after its pickup is undone", async () => {
    const o = await outBike(shop);
    done(await addStaffCharge(staff(), shop, fuel(o, { amount: 1 })));
    await bringBack(shop, o);
    done(await addStaffCharge(staff(), shop, fuel(o, { amount: 2 })));
    must(await answer(revertReturn(shop.members.owner.db, shop, o.orderId, o.rentalId)));
    done(await addStaffCharge(staff(), shop, fuel(o, { amount: 3 })));
    must(await answer(revertPickup(shop.members.owner.db, shop, o.orderId)));
    expect((await addStaffCharge(staff(), shop, fuel(o))).data).toEqual(refused("not_picked_up"));
    expect(staffChargesOf(o.orderId)).toBe("open 1,open 2,open 3");
  });
});

describe("the same press sent twice makes one charge", () => {
  it("one key: the second is answered with the first; anything different is key_reused; another shop's key is its own", async () => {
    const o = await outBike(shop);
    const twin = await outBike(shop);
    const key = randomUUID();
    const request = fuel(o, { note: "Half empty", idempotency_key: key });
    const first = done(await addStaffCharge(staff(), shop, request));
    expect(first).not.toHaveProperty("repeat");
    expect(done(await addStaffCharge(staff(), shop, request))).toEqual({ ...first, repeat: true });
    for (const more of [
      { amount: 501 },
      { reason: "damage" },
      { note: "Quite empty" },
      { note: null },
      { order_id: twin.orderId, unit_id: twin.unitId },
    ])
      expect((await addStaffCharge(staff(), shop, { ...request, ...more })).data).toEqual(
        refused("key_reused"),
      );
    // Another person's press is another press.
    expect((await addStaffCharge(shop.members.owner.db, shop, request)).data).toEqual(
      refused("key_reused"),
    );
    expect(staffChargesOf(o.orderId)).toBe("open 500");
    const theirs = await outBike(other);
    done(await addStaffCharge(other.members.staff.db, other, fuel(theirs, { idempotency_key: key })));
  });

  it("a repeat is answered as saved even when the order has been archived meanwhile", async () => {
    const o = await outBike(shop, { charge: 1000, paid: 1000, deposit: 500 });
    await bringBack(shop, o);
    const request = fuel(o, { idempotency_key: randomUUID() });
    done(await addStaffCharge(staff(), shop, request));
    taken(await keepDeposit(shop, o.orderId, o.depositId!, 500));
    must(await answer(archiveOrder(shop.members.owner.db, shop, o.orderId)));
    expect(done(await addStaffCharge(staff(), shop, request))).toMatchObject({ repeat: true });
    expect(staffChargesOf(o.orderId)).toBe("open 500");
  });

  it("by the bike: a second press is saved, once, even when the bike has gone out to somebody else since; a new press with the old hand-over is handover_changed and charges nobody", async () => {
    const bike = await vehicle(shop);
    // Six seconds of the first are left: back before its end, and the next
    // can leave from its own start.
    const first = between(-120, 0.1);
    const one = await order(shop, [
      { product: bike.id, from: first.start, to: first.end, unit: bike.units[0] },
    ]);
    must(await answer(pickUp(staff(), shop, one.orderId)));
    must(await answer(returnRental(staff(), shop, one.orderId, one.rentalIds[0])));
    const before = await unitChargeTarget(mechanic(), shop, bike.units[0]);
    expect(before).toMatchObject({ ok: true, state: "returned" });
    const request = byBike(
      { unitId: bike.units[0] },
      { handover_id: before.handover_id, idempotency_key: randomUUID() },
    );
    expect((await addUnitCharge(mechanic(), shop, request)).data).toEqual({ ok: true });
    const next = { start: first.end, end: between(0, 600).end };
    const two = await order(shop, [
      { product: bike.id, from: next.start, to: next.end, unit: bike.units[0] },
    ]);
    run(`select pg_sleep_until('${next.start.toISOString()}');`);
    must(await answer(pickUp(staff(), shop, two.orderId)));
    expect((await addUnitCharge(mechanic(), shop, request)).data).toEqual({ ok: true });
    expect((await addUnitCharge(mechanic(), shop, { ...request, amount: 501 })).data).toEqual(
      refused("key_reused"),
    );
    expect(staffChargesOf(one.orderId)).toBe("open 500");
    expect(staffChargesOf(two.orderId)).toBe("");
    // A new press from the old screen: the bike came back from A, B has it.
    expect(
      (await addUnitCharge(mechanic(), shop, { ...request, idempotency_key: randomUUID() })).data,
    ).toEqual(refused("handover_changed"));
    expect([one, two].map((o) => staffChargesOf(o.orderId))).toEqual(["open 500", ""]);
    // The screen shows B's, and only then is B charged.
    const now = await unitChargeTarget(mechanic(), shop, bike.units[0]);
    expect(now).toMatchObject({ ok: true, state: "out" });
    expect(now.handover_id).not.toBe(before.handover_id);
    expect(Date.parse(now.since!)).toBeGreaterThan(Date.parse(before.since!));
    expect(
      (
        await addUnitCharge(
          mechanic(),
          shop,
          byBike({ unitId: bike.units[0] }, { handover_id: now.handover_id }),
        )
      ).data,
    ).toEqual({ ok: true });
    expect(staffChargesOf(two.orderId)).toBe("open 500");
  });
});

describe("the mechanic's way in: the bike and its hand-over", () => {
  it("the app shows the button to exactly those the database lets add one by the bike", () => {
    expect(roles.filter(mayChargeByUnit).join(",")).toBe(
      sqlValue("select array_to_string(platform_private.staff_charge_roles('add_by_unit'), ',');"),
    );
  });

  it("the last that came back; never out: handover_changed; another shop's bike and a helmet: not_found; the amount and the note as for staff", async () => {
    const o = await outBike(shop);
    await bringBack(shop, o);
    expect((await addUnitCharge(mechanic(), shop, byBike(o))).data).toEqual({ ok: true });
    expect(staffChargesOf(o.orderId)).toBe("open 500");
    const fresh = await vehicle(shop);
    expect((await addUnitCharge(mechanic(), shop, byBike({ unitId: fresh.units[0] }))).data).toEqual(
      refused("handover_changed"),
    );
    const theirs = await outBike(other);
    const helmet = await gear(shop);
    const helmetUnit = sqlValue(
      `select id from platform.units where product_id = '${helmet}' limit 1;`,
    );
    for (const unitId of [theirs.unitId, helmetUnit, randomUUID()])
      expect((await addUnitCharge(mechanic(), shop, byBike({ unitId }))).data).toEqual(
        refused("not_found"),
      );
    expect((await addUnitCharge(mechanic(), shop, byBike(o, { amount: 0 }))).data).toEqual({
      ...refused("invalid_amount"),
      max: MAX,
    });
    expect((await addUnitCharge(mechanic(), shop, byBike(o, { reason: "other" }))).data).toEqual(
      refused("note_needed"),
    );
    // The hand-over is needed, and is an id; another bike's is not this one's.
    for (const handover_id of [null, "1"])
      expect((await addUnitCharge(mechanic(), shop, byBike(o, { handover_id }))).error?.code).toBe(
        "22023",
      );
    const twin = await outBike(shop);
    for (const handover_id of [handoverOf(shop, twin.unitId), handoverOf(other, theirs.unitId)])
      expect((await addUnitCharge(mechanic(), shop, byBike(o, { handover_id }))).data).toEqual(
        refused("handover_changed"),
      );
    expect(staffChargesOf(twin.orderId)).toBe("");
    // Staff, who name the order, name no hand-over.
    expect(
      (await addStaffCharge(staff(), shop, fuel(o, { handover_id: handoverOf(shop, o.unitId) })))
        .error?.code,
    ).toBe("22023");
    // The order is never his to name.
    expect(
      (await addUnitCharge(mechanic(), shop, byBike(o, { order_id: o.orderId }))).error?.code,
    ).toBe("22023");
  });

  it("unit_charge_target(): the same four roles; out or back, since when, and the hand-over's id, and not one word more", async () => {
    const o = await outBike(shop);
    for (const db of [shop.members.driver.db, removed.db, outsider.db, other.members.mechanic.db])
      expect(await unitChargeTarget(db, shop, o.unitId)).toEqual(refused("not_allowed"));
    const at = (column: string) =>
      Date.parse(
        sqlValue(
          `select to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from platform.rentals where id = '${o.rentalId}';`,
        ),
      );
    for (const role of ["owner", "manager", "staff", "mechanic"] as const) {
      const got = await unitChargeTarget(shop.members[role].db, shop, o.unitId);
      expect(Object.keys(got).sort(), role).toEqual(["handover_id", "ok", "since", "state"]);
      expect(got).toMatchObject({ ok: true, state: "out" });
      expect(got.handover_id).toBe(handoverOf(shop, o.unitId));
      expect(Math.abs(Date.parse(got.since!) - at("picked_up_at"))).toBeLessThan(2);
    }
    await bringBack(shop, o);
    const back = await unitChargeTarget(mechanic(), shop, o.unitId);
    expect(back).toMatchObject({ ok: true, state: "returned" });
    expect(Math.abs(Date.parse(back.since!) - at("returned_at"))).toBeLessThan(2);
    const fresh = await vehicle(shop);
    expect(await unitChargeTarget(mechanic(), shop, fresh.units[0])).toEqual(refused("not_rented"));
    const theirs = await outBike(other);
    const helmet = sqlValue(
      `select id from platform.units where product_id = '${await gear(shop)}' limit 1;`,
    );
    for (const unitId of [theirs.unitId, helmet, randomUUID()])
      expect(await unitChargeTarget(mechanic(), shop, unitId)).toEqual(refused("not_found"));
    must(await answer(archiveOrder(shop.members.owner.db, shop, o.orderId)));
    expect(await unitChargeTarget(mechanic(), shop, o.unitId)).toEqual(
      refused("ask_owner_or_manager"),
    );
  });

  it("a pickup undone while the mechanic types: handover_changed, and there is nobody to charge", async () => {
    const o = await outBike(shop);
    const shown = await unitChargeTarget(mechanic(), shop, o.unitId);
    must(await answer(revertPickup(shop.members.owner.db, shop, o.orderId)));
    expect(
      (await addUnitCharge(mechanic(), shop, byBike(o, { handover_id: shown.handover_id }))).data,
    ).toEqual(refused("handover_changed"));
    expect(await unitChargeTarget(mechanic(), shop, o.unitId)).toEqual(refused("not_rented"));
    expect(staffChargesOf(o.orderId)).toBe("");
  });

  it("the last one is archived: ask_owner_or_manager; unarchived, it is saved", async () => {
    const o = await outBike(shop);
    await bringBack(shop, o);
    must(await answer(archiveOrder(shop.members.owner.db, shop, o.orderId)));
    expect((await addUnitCharge(mechanic(), shop, byBike(o))).data).toEqual(
      refused("ask_owner_or_manager"),
    );
    must(await answer(unarchiveOrder(shop.members.owner.db, shop, o.orderId)));
    expect((await addUnitCharge(mechanic(), shop, byBike(o))).data).toEqual({ ok: true });
  });

  it("after a swap, the bike that came back early is its own hand-over: the charge names it", async () => {
    const two = await vehicle(shop, 2);
    const { start, end } = between(-60, 600);
    const o = await order(shop, [{ product: two.id, from: start, to: end, unit: two.units[0] }], {
      charge: 1000,
    });
    must(await answer(pickUp(staff(), shop, o.orderId)));
    must(
      await answer(
        swapUnit(staff(), shop, o.orderId, o.rentalIds[0], {
          unit_id: two.units[1],
          was_unit_id: two.units[0],
          same_price: true,
        }),
      ),
    );
    // The first came back at the swap, the second went out then.
    const [first, second] = [
      await unitChargeTarget(mechanic(), shop, two.units[0]),
      await unitChargeTarget(mechanic(), shop, two.units[1]),
    ];
    expect(first).toMatchObject({ ok: true, state: "returned" });
    expect(second).toMatchObject({ ok: true, state: "out" });
    expect(second.since).toBe(first.since);
    expect(second.handover_id).not.toBe(first.handover_id);
    expect((await addUnitCharge(mechanic(), shop, byBike({ unitId: two.units[0] }))).data).toEqual({
      ok: true,
    });
    expect(
      sqlValue(
        `select unit_id || ' ' || rental_id from platform.staff_charges where order_id = '${o.orderId}';`,
      ),
    ).toBe(`${two.units[0]} ${o.rentalIds[0]}`);
  });

  it("he reads neither the charge nor its row, and no answer names an order, a customer or an amount", async () => {
    const o = await outBike(shop);
    const seen = [
      (await addUnitCharge(mechanic(), shop, byBike(o))).data,
      (await addUnitCharge(mechanic(), shop, byBike(o, { amount: -5 }))).data,
    ];
    const text = JSON.stringify(seen);
    expect(text).not.toContain(o.orderId);
    expect(seen).toEqual([{ ok: true }, { ...refused("invalid_amount"), max: MAX }]);
    for (const table of ["staff_charges", "order_charges", "order_lines"] as const) {
      const { data, error } = await mechanic().from(table).select("*").eq("tenant_id", shop.id);
      expect(error, table).toBeNull();
      expect(data, table).toEqual([]);
    }
    const { data } = await staff().from("staff_charges").select("charge_id").eq("order_id", o.orderId);
    expect(data).toHaveLength(1);
  });
});

describe("void_staff_charge()", () => {
  it("only a charge of this kind, of this shop; the reason is needed, 1 to 500 characters", async () => {
    const o = await outBike(shop, { charge: 1000 });
    const theirs = await outBike(other);
    const foreign = done(await addStaffCharge(other.members.staff.db, other, fuel(theirs)));
    for (const id of [o.chargeId!, String(foreign.charge_id), randomUUID()])
      expect((await voidStaffCharge(staff(), shop, id)).data).toEqual(refused("not_found"));
    expect(
      sqlValue(`select status from platform.order_charges where id = '${o.chargeId}';`),
    ).toBe("open");
    const id = String(done(await addStaffCharge(staff(), shop, fuel(o))).charge_id);
    for (const reason of [null, "", "  "])
      expect((await voidStaffCharge(staff(), shop, id, reason)).data).toEqual(
        refused("reason_needed"),
      );
    for (const reason of [5, "r".repeat(501)])
      expect((await voidStaffCharge(staff(), shop, id, reason)).error?.code).toBe("22023");
    expect(stored(id).status).toBe("open");
    done(await voidStaffCharge(staff(), shop, id, " Wrong bike "));
    expect(stored(id)).toMatchObject({ status: "void", row: { void_reason: "Wrong bike" } });
  });
});

describe("the typed text and the History", () => {
  it("neither the note nor the void's reason is in the audit log, the History or an error; the History says who, why and how much", async () => {
    const o = await outBike(shop);
    const note = `Broken mirror ${randomUUID()}`;
    const why = `Another bike ${randomUUID()}`;
    const made = done(await addStaffCharge(staff(), shop, fuel(o, { reason: "damage", note })));
    done(await voidStaffCharge(staff(), shop, String(made.charge_id), why));
    const log = sqlValue(
      `select coalesce(string_agg(e::text, E'\\n'), '') from platform.audit_events e where e.tenant_id = '${shop.id}';`,
    );
    expect(log).toContain("add_staff_charge");
    expect(log).toContain("void_staff_charge");
    for (const text of [note, why]) expect(log).not.toContain(text);
    const { data } = await staff().rpc("order_history", {
      p_tenant_id: shop.id,
      p_order_id: o.orderId,
    });
    const events = (data as unknown as { events: { event: string; detail: object; by: string }[] })
      .events;
    expect(
      events.filter((e) => e.event.endsWith("staff_charge")).map((e) => [e.event, e.detail]),
    ).toEqual([
      ["add_staff_charge", { reason: "damage", amount: 500, charge_id: made.charge_id, rental_id: o.rentalId }],
      ["void_staff_charge", { reason: "damage", amount: 500, charge_id: made.charge_id, rental_id: o.rentalId }],
    ]);
    expect(JSON.stringify(data)).not.toContain(note);
    const failed = await rawCall(staff(), "add_staff_charge", shop, {
      ...fuel(o, { note, reason: "theft" }),
      idempotency_key: randomUUID(),
    });
    expect(JSON.stringify(failed.error)).not.toContain(note);
    const long = `${note}${"x".repeat(500)}`;
    const tooLong = await addStaffCharge(staff(), shop, fuel(o, { note: long }));
    expect(JSON.stringify(tooLong.error)).not.toContain(note);
  });
});

describe("platform.staff_charges, the table", () => {
  it("a staff member who typed one, and one who voided one, are deleted: wiped and disabled, and the charge, its note and who stay", async () => {
    const gone = await createUser("extra-typed", { via: "feeder" });
    run(
      `insert into platform.memberships (tenant_id, user_id, role) values ('${shop.id}', '${gone.id}', 'staff');`,
    );
    const o = await outBike(shop);
    const made = done(await addStaffCharge(gone.db, shop, fuel(o, { note: "Scratched left side" })));
    const second = done(await addStaffCharge(staff(), shop, fuel(o)));
    done(await voidStaffCharge(gone.db, shop, String(second.charge_id), "Typed twice"));
    const { error } = await deleteAccount(gone.id);
    expect(error).toBeNull();
    expect(
      sqlValue(`select (disabled_at is not null) || ' ' || (email is null) from platform.users where id = '${gone.id}';`),
    ).toBe("true true");
    expect(stored(String(made.charge_id))).toMatchObject({
      status: "open",
      total: 500,
      row: { created_by: gone.id, note: "Scratched left side" },
    });
    expect(stored(String(second.charge_id))).toMatchObject({
      status: "void",
      row: { voided_by: gone.id, void_reason: "Typed twice" },
    });
    // Their charge can still be taken off, by somebody else.
    done(await voidStaffCharge(staff(), shop, String(made.charge_id)));
  });

  it("nobody writes it but the functions; it is append-only but for one void, for the database's owner too; never truncated", async () => {
    const o = await outBike(shop);
    const id = String(done(await addStaffCharge(staff(), shop, fuel(o))).charge_id);
    for (const db of [shop.members.owner.db, serviceClient()]) {
      expect((await db.from("staff_charges").update({ note: "x" }).eq("charge_id", id)).error?.code).toBe("42501");
      expect((await db.from("staff_charges").delete().eq("charge_id", id)).error?.code).toBe("42501");
    }
    const refusedSql = (statement: string) => sql(`\\set VERBOSITY verbose\n${statement}`).failed;
    for (const statement of [
      `update platform.staff_charges set note = 'x' where charge_id = '${id}';`,
      `update platform.staff_charges set reason = 'damage' where charge_id = '${id}';`,
      `delete from platform.staff_charges where charge_id = '${id}';`,
      `truncate platform.staff_charges;`,
    ])
      expect(refusedSql(statement), statement).toMatch(/42501/);
    done(await voidStaffCharge(staff(), shop, id));
    expect(
      refusedSql(`update platform.staff_charges set void_reason = 'y' where charge_id = '${id}';`),
    ).toMatch(/42501/);
  });

  it("each shop reads its own", async () => {
    const o = await outBike(shop);
    done(await addStaffCharge(staff(), shop, fuel(o)));
    const theirs = await other.members.owner.db
      .from("staff_charges")
      .select("charge_id")
      .eq("tenant_id", shop.id);
    expect(theirs.data).toEqual([]);
  });

  it("a shop with staff charges, one of them void, is deleted whole", async () => {
    const gone = await createTenant("extra-gone");
    try {
      const o = await outBike(gone);
      done(await addStaffCharge(gone.members.staff.db, gone, fuel(o)));
      const id = String(done(await addStaffCharge(gone.members.staff.db, gone, fuel(o))).charge_id);
      done(await voidStaffCharge(gone.members.staff.db, gone, id));
    } finally {
      await deleteTenant(gone);
    }
    expect(
      sqlValue(`select count(*) from platform.staff_charges where tenant_id = '${gone.id}';`),
    ).toBe("0");
  });
});

describe("what counts elsewhere", () => {
  it("the returning customer's count and discount, and the deposit asked for, don't see it; the customer's totals and the order list do", async () => {
    const o = await outBike(shop, { charge: 1000, paid: 1000 });
    const facts = () =>
      sqlValue(`select coalesce(platform_private.took_returning_discount('${shop.id}', '${o.orderId}')::text, 'null')
        || ' ' || platform_private.completed_rentals('${shop.id}', (select customer_id from platform.orders where id = '${o.orderId}'))
        || ' ' || (select (platform_private.order_money_core('${shop.id}', '${o.orderId}') ->> 'deposit_required'));`);
    const before = facts();
    done(await addStaffCharge(staff(), shop, fuel(o)));
    expect(facts()).toBe(before);
    const list = await staff().rpc("order_list", { p_tenant_id: shop.id } as never);
    expect(JSON.stringify(list.data)).toContain(o.orderId);
    const view = await staff().rpc("order_view", { p_tenant_id: shop.id, p_order_id: o.orderId });
    expect(JSON.stringify(view.data)).toContain('"staff_charge"');
  });
});
