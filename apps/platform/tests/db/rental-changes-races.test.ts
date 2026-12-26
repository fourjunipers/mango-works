/**
 * Phase 3, stage 6: the rental changes' races, with true concurrency
 * (docs/phase-3-plan.md §8 row 6, §10 items 4, 6 and 7; products-redesign
 * §9.19 "Tests when built"). Each round releases the calls at the same
 * instant from a gate, in Bangkok (THB), New York (USD, daylight saving) and
 * Saigon (VND). Every round: an outcome the rules allow, nothing half
 * written (each live reservation's block on a unit of its product and place,
 * ending where its booked block period ends), the deadlock count unchanged,
 * and the ledger's invariants holding.
 *
 *   1. The gate test (M3, §10 item 4): extend_rental against move_unit() of
 *      its unit: try_again or clean, never a half move.
 *   2. Swaps (§10 item 6): two onto the last free bike; a swap against a new
 *      booking of that bike; a swap against an extension of the same rental.
 *   3. Against the status machine: swap against return_rental, extend
 *      against pick_up, return_early against a booking of the freed time.
 *   4. Against payments, the hold sweep and stage 5's edits.
 *   5. The forcing tests: the first call commits while the second, having
 *      read without a lock, waits for the first one's locks; the re-read
 *      under the locks is what decides.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  sql,
  sqlBackground,
  type TestTenant,
  until,
} from "./helpers";
import { brokenInvariants, serverPays } from "./ledger";
import { chargesOf } from "./order-edits";
import {
  answer,
  type Answer,
  between,
  deadlocks,
  lateCharge,
  minutes,
  order,
  pickUp,
  pickUpEnded,
  reservationStates,
  returnRental,
  runOut,
  vehicle,
} from "./order-status";
import {
  charge,
  earlyCharge,
  extension,
  longRental,
  periodOf,
  rentalReservations,
  stockInStep,
  swapCharge,
} from "./rental-changes";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 900_000 });

const ROUNDS = 3;
let shops: TestTenant[] = [];
let deadlocksBefore: number;
const t = (d: Date) => d.toISOString();
const day = (n: number) => minutes(n * 24 * 60);

beforeAll(async () => {
  deadlocksBefore = deadlocks();
  shops = [
    await createTenant("rental-races-bkk", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    await createTenant("rental-races-nyc", {
      country: "US",
      currency: "USD",
      locale: "en-US",
      timezone: "America/New_York",
    }),
    await createTenant("rental-races-sgn"),
  ];
});

afterAll(async () => {
  for (const shop of shops) expect(brokenInvariants(shop)).toEqual([]);
  expect(deadlocks()).toBe(deadlocksBefore);
  for (const shop of shops) await deleteTenant(shop);
});

type Call = { as: string | "service_role" | "none"; call: string };

const claims = (as: Call["as"]) =>
  as === "service_role"
    ? '{"role":"service_role"}'
    : as === "none"
      ? null
      : JSON.stringify({ sub: as, role: "authenticated" });

const parsed = ({ out, failed }: { out: string; failed: string }) => {
  const line = out
    .split("\n")
    .reverse()
    .find((l) => l.startsWith("{"));
  return { answer: line ? (JSON.parse(line) as Answer) : null, failed };
};

/** The calls, each in its own session, released together from a gate. */
async function race(calls: Call[]) {
  const gate = await closedGate();
  const marker = `rental-race-${randomUUID().slice(0, 8)}`;
  const sessions = calls.map(({ as, call }) => {
    const c = claims(as);
    return sqlBackground(`
      begin;
      ${c ? `select set_config('request.jwt.claims', '${c}', true);` : ""}
      ${gate.wait(marker)}
      select ${call}::text;
      commit;`);
  });
  await until(
    `select case when count(*) = ${calls.length} then 'all' else '' end
     from pg_stat_activity
     where state = 'active' and query like '%${marker}%' and pid <> pg_backend_pid();`,
    120_000,
  );
  await gate.open();
  return (await Promise.all(sessions)).map(parsed);
}

/**
 * The first call commits while the second, having read without a lock,
 * waits for the first one's locks (as order-edits-races.test.ts' behind()).
 * The marker comes first in the statement: pg_stat_activity keeps only the
 * first 1,024 characters of a query, and a swap's request is longer.
 */
async function behind(first: Call, second: Call) {
  const gate = await closedGate();
  const held = `rental-held-${randomUUID().slice(0, 8)}`;
  const waiting = `rental-waiting-${randomUUID().slice(0, 8)}`;
  const run = ({ as, call }: Call, marker: string, wait: boolean) => {
    const c = claims(as);
    return sqlBackground(`
      begin;
      ${c ? `select set_config('request.jwt.claims', '${c}', true);` : ""}
      select /* ${marker} */ ${call}::text;
      ${wait ? gate.wait(held) : ""}
      commit;`);
  };
  const firstDone = run(first, held, true);
  await until(
    `select 'at gate' from pg_stat_activity
     where state = 'active' and query like '%pg_advisory_xact_lock_shared%${held}%' and pid <> pg_backend_pid();`,
    120_000,
  );
  const secondDone = run(second, waiting, false);
  await until(
    `select 'waiting' from pg_stat_activity
     where wait_event_type = 'Lock' and query like '%${waiting}%' and pid <> pg_backend_pid();`,
    120_000,
  );
  await gate.open();
  return (await Promise.all([firstDone, secondDone])).map(parsed);
}

const json = (value: unknown) =>
  `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

/** The ways a loser may answer: cleanly, with nothing written. */
const CLEAN = new Set([
  "try_again",
  "stale",
  "bookings_changed",
  "unit_taken",
  "unit_busy",
  "not_out",
  "not_extendable",
  "nothing_to_pick_up",
  "unavailable",
  "difference_needed",
  "not_editable",
]);

/**
 * Every racer answered, and each refusal is CLEAN or one of `also`, the
 * refusals that one race alone may give (review of PR 107, M5: a reason in
 * CLEAN is accepted from every race, so a race-specific one goes here).
 */
function settled(
  raced: { answer: Answer | null; failed: string }[],
  also: readonly string[] = [],
) {
  for (const r of raced) {
    expect(r.failed, JSON.stringify(raced)).toBe("");
    expect(r.answer, JSON.stringify(raced)).not.toBeNull();
    if (!r.answer!.ok)
      expect(
        CLEAN.has(r.answer!.reason!) || also.includes(r.answer!.reason!),
        JSON.stringify(raced),
      ).toBe(true);
  }
}

/**
 * A swap that lost to an extension of the same rental: the extension's new
 * period is a later charge the swap did not price, refused under the
 * order's row before anything is written (stage 6). Seen 2 in 20 runs. Only
 * the swap may answer it, and only in that race.
 */
const SWAP_AFTER_EXTENSION = ["charges_changed"] as const;

/** A rental out now on unit `unit`, from `from` to `to` minutes from now. */
async function out(
  shop: TestTenant,
  product: string,
  unit: string,
  from: number,
  to: number,
) {
  const b = await order(
    shop,
    [{ product, from: minutes(from), to: minutes(to), unit }],
    { charge: 3000 },
  );
  // Through pickUpEnded(): its booked time may be over.
  expect(
    (await answer(pickUpEnded(shop.members.staff.db, shop, b.orderId))).ok,
  ).toBe(true);
  const ends = sql(`
    update platform.rentals set picked_up_at = starts_at where order_id = '${b.orderId}';
    select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    from platform.rentals where id = '${b.rentalIds[0]}';`).out;
  return { ...b, endsAt: new Date(ends.split("\n").pop()!) };
}

const extendCall = (
  shop: TestTenant,
  b: { orderId: string; rentalIds: string[]; endsAt: Date },
  product: string,
  to: Date,
) =>
  `platform.extend_rental('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}', ${json(
    {
      ends_at: t(to),
      was_ends_at: t(b.endsAt),
      charges: extension(product, b.endsAt, to, 500),
    },
  )})`;

const swapCall = (
  shop: TestTenant,
  b: { orderId: string; rentalIds: string[]; endsAt: Date },
  from: { product: string; unit: string },
  to: { product: string; unit: string },
  at: Date,
) =>
  `platform.swap_rental_unit('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}', ${json(
    {
      unit_id: to.unit,
      was_unit_id: from.unit,
      at: t(at),
      charge: swapCharge(to.product, from.product, at, b.endsAt, 1800, 1500),
    },
  )})`;

const endOf = (rentalId: string) =>
  new Date(
    sql(
      `select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${rentalId}';`,
    ).out,
  );

describe("the gate test (M3, §10 item 4): extend_rental against move_unit() of its unit", () => {
  it("one waits; the extension answers try_again or is taken; never a half move", async () => {
    let retried = 0;
    let both = 0;
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS * 2; round++) {
        const bike = await vehicle(shop);
        const elsewhere = await vehicle(shop, 0);
        const b = await out(shop, bike.id, bike.units[0], -120, 3 * 24 * 60);
        const to = day(5);
        const calls: Call[] = [
          { as: shop.members.staff.id, call: extendCall(shop, b, bike.id, to) },
          {
            as: shop.members.owner.id,
            call: `platform.move_unit('${shop.id}', '${bike.units[0]}', '${elsewhere.id}', '${shop.locationId}')`,
          },
        ];
        const ordered = round % 2 === 0 ? calls : [...calls].reverse();
        const raced = await race(ordered);
        settled(raced);
        const [extended, moved] =
          round % 2 === 0 ? raced : [...raced].reverse();
        expect(moved.answer!.ok, JSON.stringify(raced)).toBe(true);
        // Never a half move: the reservation names the unit's product, and
        // its block ends where its booked block period does.
        expect(stockInStep(b.orderId), JSON.stringify(raced)).toBe(true);
        expect(
          sql(
            `select r.product_id::text from platform.reservations r where r.id = '${b.reservationIds[0]}';`,
          ).out,
        ).toBe(elsewhere.id);
        const charges = chargesOf(b.orderId);
        if (extended.answer!.ok) {
          both++;
          expect(endOf(b.rentalIds[0]).getTime()).toBe(to.getTime());
          expect(charges).toHaveLength(2);
        } else {
          retried++;
          expect(extended.answer!.reason, JSON.stringify(raced)).toBe(
            "try_again",
          );
          expect(endOf(b.rentalIds[0]).getTime()).toBe(b.endsAt.getTime());
          expect(charges).toHaveLength(1);
        }
      }
    }
    expect(both + retried).toBe(shops.length * ROUNDS * 2);
  });
});

describe("swaps (§10 item 6; products-redesign §9.19)", () => {
  it("two swaps onto the last free bike: one gets it, the other keeps its old bike", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const old = await vehicle(shop, 2);
        const target = await vehicle(shop);
        const one = await out(shop, old.id, old.units[0], -120, 3 * 24 * 60);
        const two = await out(shop, old.id, old.units[1], -120, 3 * 24 * 60);
        const at = new Date(Date.now() - 1000);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: swapCall(
              shop,
              one,
              { product: old.id, unit: old.units[0] },
              { product: target.id, unit: target.units[0] },
              at,
            ),
          },
          {
            as: shop.members.manager.id,
            call: swapCall(
              shop,
              two,
              { product: old.id, unit: old.units[1] },
              { product: target.id, unit: target.units[0] },
              at,
            ),
          },
        ]);
        settled(raced);
        expect(raced.filter((r) => r.answer!.ok)).toHaveLength(1);
        const [won, lost] = raced[0].answer!.ok ? [one, two] : [two, one];
        const lostUnit = lost === one ? old.units[0] : old.units[1];
        expect(
          rentalReservations(won.rentalIds[0]).endsWith(
            `out:${target.units[0]}`,
          ),
        ).toBe(true);
        expect(rentalReservations(lost.rentalIds[0])).toBe(`out:${lostUnit}`);
        expect(stockInStep(one.orderId) && stockInStep(two.orderId)).toBe(true);
      }
    }
  });

  it("a swap against a new booking of the same bike: one of them gets it", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const old = await vehicle(shop);
        const target = await vehicle(shop);
        const b = await out(shop, old.id, old.units[0], -120, 3 * 24 * 60);
        const at = new Date(Date.now() - 1000);
        const lines = [
          {
            product_id: target.id,
            location_id: shop.locationId,
            starts_at: t(day(1)),
            ends_at: t(day(2)),
            quantity: 1,
            unit_ids: [target.units[0]],
          },
        ];
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: swapCall(
              shop,
              b,
              { product: old.id, unit: old.units[0] },
              { product: target.id, unit: target.units[0] },
              at,
            ),
          },
          {
            as: shop.members.manager.id,
            call: `platform.create_order('${shop.id}', ${json({ channel: "walk_in", mode: "staff", action: "reserve", lines })})`,
          },
        ]);
        expect(raced.map((r) => r.failed)).toEqual(["", ""]);
        const swapped = raced[0].answer!.ok;
        const booked = raced[1].answer!.ok;
        expect(swapped !== booked, JSON.stringify(raced)).toBe(true);
        if (!swapped)
          expect(["unit_taken", "try_again"]).toContain(
            raced[0].answer!.reason,
          );
        expect(stockInStep(b.orderId)).toBe(true);
      }
    }
  });

  it("a swap against an extension of the same rental: one waits; the other try_again, or both clean", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const old = await vehicle(shop);
        const target = await vehicle(shop);
        const b = await out(shop, old.id, old.units[0], -120, 3 * 24 * 60);
        const at = new Date(Date.now() - 1000);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: swapCall(
              shop,
              b,
              { product: old.id, unit: old.units[0] },
              { product: target.id, unit: target.units[0] },
              at,
            ),
          },
          {
            as: shop.members.manager.id,
            call: extendCall(shop, b, old.id, day(4)),
          },
        ]);
        settled(raced, SWAP_AFTER_EXTENSION);
        // The extension never answers it: it prices only its own period.
        expect(raced[1].answer!.reason, JSON.stringify(raced)).not.toBe(
          "charges_changed",
        );
        expect(
          raced.some((r) => r.answer!.ok),
          JSON.stringify(raced),
        ).toBe(true);
        // One rental, one live reservation, in step whatever won.
        expect(
          reservationStates(b.orderId)
            .split(",")
            .filter((s) => s === "out"),
        ).toHaveLength(1);
        expect(stockInStep(b.orderId)).toBe(true);
      }
    }
  });

  it("a breakdown swap into repair against a move_unit() of the old bike: one waits; never a half swap, never a lost repair (review of PR 102)", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const old = await vehicle(shop);
        const target = await vehicle(shop);
        const elsewhere = await vehicle(shop, 0);
        const b = await out(shop, old.id, old.units[0], -120, 3 * 24 * 60);
        const at = new Date(Date.now() - 1000);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.swap_rental_unit('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}', ${json(
              {
                unit_id: target.units[0],
                was_unit_id: old.units[0],
                at: t(at),
                repair: true,
                charge: swapCharge(
                  target.id,
                  old.id,
                  at,
                  b.endsAt,
                  1500,
                  1500,
                  { option: "no_charge" },
                ),
              },
            )})`,
          },
          {
            as: shop.members.owner.id,
            call: `platform.move_unit('${shop.id}', '${old.units[0]}', '${elsewhere.id}', '${shop.locationId}')`,
          },
        ]);
        settled(raced);
        const swapped = raced[0].answer!.ok;
        const status = sql(
          `select status from platform.units where id = '${old.units[0]}';`,
        ).out;
        if (swapped) {
          expect(status).toBe("maintenance");
          expect(
            rentalReservations(b.rentalIds[0]).endsWith(
              `out:${target.units[0]}`,
            ),
          ).toBe(true);
        } else {
          // The swap gives way only to the move (deposit follow-ups item 5):
          // the move was taken, and the swap answered try_again (it read
          // before or after the move landed) or unit_busy (the old bike's
          // row, asked for without waiting). Never a raise.
          expect(raced[1].answer, JSON.stringify(raced)).toMatchObject({
            ok: true,
          });
          expect(["try_again", "unit_busy"], JSON.stringify(raced)).toContain(
            raced[0].answer!.reason,
          );
          expect(status).toBe("active");
          expect(rentalReservations(b.rentalIds[0])).toBe(
            `out:${old.units[0]}`,
          );
        }
        expect(stockInStep(b.orderId), JSON.stringify(raced)).toBe(true);
      }
    }
  });

  it("a swap against return_rental of the same rental: never two bikes out, never a swap onto a returned rental", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const old = await vehicle(shop);
        const target = await vehicle(shop);
        const b = await out(shop, old.id, old.units[0], -120, 3 * 24 * 60);
        const at = new Date(Date.now() - 1000);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: swapCall(
              shop,
              b,
              { product: old.id, unit: old.units[0] },
              { product: target.id, unit: target.units[0] },
              at,
            ),
          },
          {
            as: shop.members.manager.id,
            call: `platform.return_rental('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}')`,
          },
        ]);
        settled(raced);
        // return_rental reads the rental's reservations before its locks and
        // answers try_again, nothing written, when a swap committed first has
        // replaced the one it read (stage 4's re-read). Sent again, it returns
        // the bike that is out now. Seen 1 in 20 runs.
        if (!raced[1].answer!.ok) {
          expect(raced[1].answer!.reason, JSON.stringify(raced)).toBe(
            "try_again",
          );
          expect(raced[0].answer!.ok, JSON.stringify(raced)).toBe(true);
          expect(
            (
              await answer(
                returnRental(
                  shop.members.manager.db,
                  shop,
                  b.orderId,
                  b.rentalIds[0],
                ),
              )
            ).ok,
          ).toBe(true);
        }
        expect(reservationStates(b.orderId).includes("out")).toBe(false);
        if (raced[0].answer!.ok) {
          expect(rentalReservations(b.rentalIds[0])).toBe(
            `returned:${old.units[0]},returned:${target.units[0]}`,
          );
        } else {
          expect(rentalReservations(b.rentalIds[0])).toBe(
            `returned:${old.units[0]}`,
          );
        }
      }
    }
  });
});

describe("against the status machine, payments, the sweep and stage 5's edits", () => {
  it("extend_rental of a reserved rental against pick_up: both, or the extension sent again", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const b = await order(
          shop,
          [
            {
              product: bike.id,
              from: minutes(-30),
              to: minutes(600),
              unit: bike.units[0],
            },
          ],
          { charge: 1000 },
        );
        const ends = endOf(b.rentalIds[0]);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: extendCall(
              shop,
              { ...b, endsAt: ends },
              bike.id,
              minutes(900),
            ),
          },
          {
            as: shop.members.manager.id,
            call: `platform.pick_up('${shop.id}', '${b.orderId}')`,
          },
        ]);
        settled(raced);
        expect(raced[1].answer!.ok, JSON.stringify(raced)).toBe(true);
        expect(reservationStates(b.orderId)).toBe("out");
        expect(stockInStep(b.orderId)).toBe(true);
      }
    }
  });

  it("return_early against a booking of the time it frees: the booking only once the time is free", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const b = await out(
          shop,
          bike.id,
          bike.units[0],
          -24 * 60,
          10 * 24 * 60,
        );
        const at = new Date(Date.now() - 1000);
        const lines = [
          {
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: t(day(2)),
            ends_at: t(day(3)),
            quantity: 1,
            unit_ids: [bike.units[0]],
          },
        ];
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.return_early('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}', ${json(
              {
                returned_at: t(at),
                charge: earlyCharge(bike.id, at, b.endsAt, 2000),
              },
            )})`,
          },
          {
            as: shop.members.manager.id,
            call: `platform.create_order('${shop.id}', ${json({ channel: "walk_in", mode: "staff", action: "reserve", lines })})`,
          },
        ]);
        expect(raced.map((r) => r.failed)).toEqual(["", ""]);
        expect(raced[0].answer!.ok, JSON.stringify(raced)).toBe(true);
        // The booking waited for the return, or came first and was refused.
        if (!raced[1].answer!.ok)
          expect(["unavailable", "unit_taken", "try_again"]).toContain(
            raced[1].answer!.reason,
          );
        expect(reservationStates(b.orderId)).toBe("returned");
      }
    }
  });

  it("return_early against a payment: the credit and the payment both placed; the invariants hold", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const b = await out(
          shop,
          bike.id,
          bike.units[0],
          -24 * 60,
          10 * 24 * 60,
        );
        const at = new Date(Date.now() - 1000);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.return_early('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}', ${json(
              {
                returned_at: t(at),
                charge: earlyCharge(bike.id, at, b.endsAt, 2000),
              },
            )})`,
          },
          {
            as: "service_role",
            call: `platform.record_payment('${shop.id}', ${json({ order_id: b.orderId, amount: 1000, method: "transfer", source: "system", received_at: new Date().toISOString() })})`,
          },
        ]);
        settled(raced);
        expect(
          raced.every((r) => r.answer!.ok),
          JSON.stringify(raced),
        ).toBe(true);
        expect(brokenInvariants(shop)).toEqual([]);
      }
    }
  });

  it("edit_return_time against a payment onto the late charge: the edit voids it, or sees money and asks for a difference", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const b = await out(shop, bike.id, bike.units[0], -600, -240);
        await serverPays(shop, b.orderId, 3000);
        const at = new Date(Date.now() - 60_000);
        const back = await answer(
          returnRental(shop.members.staff.db, shop, b.orderId, b.rentalIds[0], {
            returned_at: t(at),
            late_charge: lateCharge(
              [{ index: 0, productId: bike.id, endsAt: b.endsAt }],
              at,
              500,
            ),
          }),
        );
        expect(back.ok).toBe(true);
        // Before the booked end: on time with no grace (charge rules CR2).
        const onTime = new Date(b.endsAt.getTime() - 10 * 60_000);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.edit_return_time('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}', ${json(
              {
                returned_at: t(onTime),
                was_returned_at: t(at),
                reason: "Typed wrong",
              },
            )})`,
          },
          {
            as: "service_role",
            call: `platform.record_payment('${shop.id}', ${json({ order_id: b.orderId, amount: 500, method: "transfer", source: "system", received_at: new Date().toISOString() })})`,
          },
        ]);
        settled(raced);
        expect(raced[1].answer!.ok, JSON.stringify(raced)).toBe(true);
        for (const c of chargesOf(b.orderId))
          if (c.status === "void") expect(c.allocated).toBe(0);
        if (!raced[0].answer!.ok)
          expect(raced[0].answer!.reason).toBe("difference_needed");
        expect(brokenInvariants(shop)).toEqual([]);
      }
    }
  });

  it("extend_rental against the hold sweep releasing another order's run-out hold in its way: extended either way", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const b = await out(shop, bike.id, bike.units[0], -120, 2 * 24 * 60);
        const held = await order(
          shop,
          [{ product: bike.id, from: day(3), to: day(4), unit: bike.units[0] }],
          { action: "hold" },
        );
        runOut(held.orderId);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: extendCall(shop, b, bike.id, day(5)),
          },
          { as: "none", call: `(select platform.release_expired_holds())` },
        ]);
        expect(raced.map((r) => r.failed)).toEqual(["", ""]);
        expect(raced[0].answer, JSON.stringify(raced)).toMatchObject({
          ok: true,
        });
        expect(stockInStep(b.orderId)).toBe(true);
      }
    }
  });

  it("a swap against change_rental_dates of another rental of the order (stage 5): both, or one sent again", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const old = await vehicle(shop, 2);
        const target = await vehicle(shop);
        // One reading of the clock each: change_rental_dates counts the days.
        const second = between(5 * 24 * 60, 6 * 24 * 60);
        const moved = between(7 * 24 * 60, 8 * 24 * 60);
        const b = await order(
          shop,
          [
            {
              product: old.id,
              from: minutes(-120),
              to: day(3),
              unit: old.units[0],
            },
            {
              product: old.id,
              from: second.start,
              to: second.end,
              unit: old.units[1],
            },
          ],
          { charge: 1000 },
        );
        await answer(
          pickUp(shop.members.staff.db, shop, b.orderId, {
            rental_ids: [b.rentalIds[0]],
          }),
        );
        sql(
          `update platform.rentals set picked_up_at = starts_at where id = '${b.rentalIds[0]}';`,
        );
        const at = new Date(Date.now() - 1000);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: swapCall(
              shop,
              { ...b, endsAt: endOf(b.rentalIds[0]) },
              { product: old.id, unit: old.units[0] },
              { product: target.id, unit: target.units[0] },
              at,
            ),
          },
          {
            as: shop.members.manager.id,
            call: `platform.change_rental_dates('${shop.id}', '${b.orderId}', ${json({ rentals: [{ rental_id: b.rentalIds[1], starts_at: t(moved.start), ends_at: t(moved.end) }], priced_as: "booked" })})`,
          },
        ]);
        settled(raced);
        expect(raced.some((r) => r.answer!.ok)).toBe(true);
        expect(stockInStep(b.orderId)).toBe(true);
      }
    }
  });
});

describe("the forcing tests: each re-read under the locks, with the order or a unit changed while the call waits", () => {
  it("extend_rental read the rental; move_unit() of its unit lands first: try_again, nothing extended", async () => {
    for (const shop of shops) {
      const bike = await vehicle(shop);
      const elsewhere = await vehicle(shop, 0);
      const b = await out(shop, bike.id, bike.units[0], -120, 3 * 24 * 60);
      const [moved, extended] = await behind(
        {
          as: shop.members.owner.id,
          call: `platform.move_unit('${shop.id}', '${bike.units[0]}', '${elsewhere.id}', '${shop.locationId}')`,
        },
        {
          as: shop.members.staff.id,
          call: extendCall(shop, b, bike.id, day(5)),
        },
      );
      expect([moved.failed, extended.failed]).toEqual(["", ""]);
      expect(moved.answer, JSON.stringify(moved)).toMatchObject({ ok: true });
      expect(extended.answer, JSON.stringify(extended)).toMatchObject({
        ok: false,
        reason: "try_again",
      });
      expect(endOf(b.rentalIds[0]).getTime()).toBe(b.endsAt.getTime());
      expect(stockInStep(b.orderId)).toBe(true);
    }
  });

  it("extend_rental read the rental out; return_rental lands first: try_again, nothing extended", async () => {
    for (const shop of shops) {
      const bike = await vehicle(shop);
      const b = await out(shop, bike.id, bike.units[0], -120, 3 * 24 * 60);
      const [returned, extended] = await behind(
        {
          as: shop.members.manager.id,
          call: `platform.return_rental('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}')`,
        },
        {
          as: shop.members.staff.id,
          call: extendCall(shop, b, bike.id, day(5)),
        },
      );
      expect(returned.answer!.ok).toBe(true);
      expect(extended.answer, JSON.stringify(extended)).toMatchObject({
        ok: false,
        reason: "try_again",
      });
      expect(chargesOf(b.orderId)).toHaveLength(1);
    }
  });

  it("swap_rental_unit chose the new bike; a move_unit() of it to another product lands first: try_again, the old bike kept", async () => {
    for (const shop of shops) {
      const old = await vehicle(shop);
      const target = await vehicle(shop);
      const elsewhere = await vehicle(shop, 0);
      const b = await out(shop, old.id, old.units[0], -120, 3 * 24 * 60);
      const at = new Date(Date.now() - 1000);
      const [moved, swapped] = await behind(
        {
          as: shop.members.owner.id,
          call: `platform.move_unit('${shop.id}', '${target.units[0]}', '${elsewhere.id}', '${shop.locationId}')`,
        },
        {
          as: shop.members.staff.id,
          call: swapCall(
            shop,
            b,
            { product: old.id, unit: old.units[0] },
            { product: target.id, unit: target.units[0] },
            at,
          ),
        },
      );
      expect(moved.answer, JSON.stringify(moved)).toMatchObject({ ok: true });
      expect(swapped.answer, JSON.stringify(swapped)).toMatchObject({
        ok: false,
        reason: "try_again",
      });
      expect(rentalReservations(b.rentalIds[0])).toBe(`out:${old.units[0]}`);
    }
  });

  // Deposit follow-ups, item 5: the race below ("a breakdown swap into
  // repair against a move_unit() of the old bike") raised invalid_charge
  // about 1 run in 3, when the move committed before the swap read anything:
  // the swap's credit line names the product the caller saw (the old bike's,
  // as its period line has it), and the unlocked check compared it with the
  // reservation, which the move had already taken to its new product. A
  // stale view, answered try_again with nothing written; sent again with the
  // product the reservation names now, the swap is taken.
  it("swap_rental_unit priced before a move_unit() of the old bike that committed first: try_again, nothing written; sent again as it is now, taken", async () => {
    for (const shop of shops) {
      const old = await vehicle(shop);
      const target = await vehicle(shop);
      const elsewhere = await vehicle(shop, 0);
      const b = await out(shop, old.id, old.units[0], -120, 3 * 24 * 60);
      const at = new Date(Date.now() - 1000);
      const moved = parsed(
        sql(`
          select set_config('request.jwt.claims', '${claims(shop.members.owner.id)}', false);
          select platform.move_unit('${shop.id}', '${old.units[0]}', '${elsewhere.id}', '${shop.locationId}')::text;`),
      );
      expect(moved.answer, JSON.stringify(moved)).toMatchObject({ ok: true });
      const charges = chargesOf(b.orderId).length;
      const swap = (credited: string) =>
        parsed(
          sql(`
            select set_config('request.jwt.claims', '${claims(shop.members.staff.id)}', false);
            select ${swapCall(
              shop,
              b,
              { product: credited, unit: old.units[0] },
              { product: target.id, unit: target.units[0] },
              at,
            )}::text;`),
        );
      const stale = swap(old.id);
      expect(stale.failed).toBe("");
      expect(stale.answer).toEqual({ ok: false, reason: "try_again" });
      expect(rentalReservations(b.rentalIds[0])).toBe(`out:${old.units[0]}`);
      expect(chargesOf(b.orderId)).toHaveLength(charges);
      expect(stockInStep(b.orderId)).toBe(true);
      // A product that is neither the reservation's nor the credited
      // period's is still the caller's mistake.
      const wrong = swap(target.id);
      expect(wrong.failed).toContain("invalid_charge");
      // As it is now: the reservation's product.
      const again = swap(elsewhere.id);
      expect(again.failed).toBe("");
      expect(again.answer, JSON.stringify(again)).toMatchObject({ ok: true });
      expect(
        rentalReservations(b.rentalIds[0]).endsWith(`out:${target.units[0]}`),
      ).toBe(true);
    }
  });

  // The other side of the same race: the NEW bike's unit moved to another
  // product by a move_unit() that committed before the swap read anything.
  // The swap's period line names the product the caller priced the new bike
  // as, which its unit has just left: a stale view, try_again with nothing
  // written; sent again with the unit's product now, taken. A product the
  // unit was never moved off is still the caller's mistake.
  it("swap_rental_unit priced the new bike before a move_unit() of it that committed first: try_again, nothing written; sent again as it is now, taken", async () => {
    for (const shop of shops) {
      const old = await vehicle(shop);
      const target = await vehicle(shop);
      const elsewhere = await vehicle(shop, 0);
      const stranger = await vehicle(shop, 0);
      const b = await out(shop, old.id, old.units[0], -120, 3 * 24 * 60);
      const at = new Date(Date.now() - 1000);
      const moved = parsed(
        sql(`
          select set_config('request.jwt.claims', '${claims(shop.members.owner.id)}', false);
          select platform.move_unit('${shop.id}', '${target.units[0]}', '${elsewhere.id}', '${shop.locationId}')::text;`),
      );
      expect(moved.answer, JSON.stringify(moved)).toMatchObject({ ok: true });
      const charges = chargesOf(b.orderId).length;
      const swap = (priced: string) =>
        parsed(
          sql(`
            select set_config('request.jwt.claims', '${claims(shop.members.staff.id)}', false);
            select ${swapCall(
              shop,
              b,
              { product: old.id, unit: old.units[0] },
              { product: priced, unit: target.units[0] },
              at,
            )}::text;`),
        );
      const stale = swap(target.id);
      expect(stale.failed).toBe("");
      expect(stale.answer).toEqual({ ok: false, reason: "try_again" });
      expect(rentalReservations(b.rentalIds[0])).toBe(`out:${old.units[0]}`);
      expect(chargesOf(b.orderId)).toHaveLength(charges);
      expect(stockInStep(b.orderId)).toBe(true);
      // A product the unit was never moved off: the caller's mistake.
      const wrong = swap(stranger.id);
      expect(wrong.failed).toContain("invalid_charge");
      expect(chargesOf(b.orderId)).toHaveLength(charges);
      // As it is now: the unit's product.
      const again = swap(elsewhere.id);
      expect(again.failed).toBe("");
      expect(again.answer, JSON.stringify(again)).toMatchObject({ ok: true });
      expect(
        rentalReservations(b.rentalIds[0]).endsWith(`out:${target.units[0]}`),
      ).toBe(true);
    }
  });

  it("swap_rental_unit chose the new bike; another order books it first: unit_taken, the old bike kept", async () => {
    for (const shop of shops) {
      const old = await vehicle(shop);
      const target = await vehicle(shop);
      const b = await out(shop, old.id, old.units[0], -120, 3 * 24 * 60);
      const at = new Date(Date.now() - 1000);
      const lines = [
        {
          product_id: target.id,
          location_id: shop.locationId,
          starts_at: t(day(1)),
          ends_at: t(day(2)),
          quantity: 1,
          unit_ids: [target.units[0]],
        },
      ];
      const [booked, swapped] = await behind(
        {
          as: shop.members.manager.id,
          call: `platform.create_order('${shop.id}', ${json({ channel: "walk_in", mode: "staff", action: "reserve", lines })})`,
        },
        {
          as: shop.members.staff.id,
          call: swapCall(
            shop,
            b,
            { product: old.id, unit: old.units[0] },
            { product: target.id, unit: target.units[0] },
            at,
          ),
        },
      );
      expect(booked.answer!.ok, JSON.stringify(booked)).toBe(true);
      expect(swapped.answer, JSON.stringify(swapped)).toMatchObject({
        ok: false,
        reason: "unit_taken",
      });
      expect(rentalReservations(b.rentalIds[0])).toBe(`out:${old.units[0]}`);
      expect(chargesOf(b.orderId)).toHaveLength(1);
    }
  });

  it("swap_rental_unit read the rental's end; an extension lands first: try_again, nothing swapped", async () => {
    for (const shop of shops) {
      const old = await vehicle(shop);
      const target = await vehicle(shop);
      const b = await out(shop, old.id, old.units[0], -120, 3 * 24 * 60);
      const at = new Date(Date.now() - 1000);
      const [extended, swapped] = await behind(
        {
          as: shop.members.manager.id,
          call: extendCall(shop, b, old.id, day(4)),
        },
        {
          as: shop.members.staff.id,
          call: swapCall(
            shop,
            b,
            { product: old.id, unit: old.units[0] },
            { product: target.id, unit: target.units[0] },
            at,
          ),
        },
      );
      expect(extended.answer!.ok, JSON.stringify(extended)).toBe(true);
      expect(swapped.answer, JSON.stringify(swapped)).toMatchObject({
        ok: false,
        reason: "try_again",
      });
      expect(rentalReservations(b.rentalIds[0])).toBe(`out:${old.units[0]}`);
    }
  });

  it("return_early read the rental out; return_rental lands first: try_again, no credit stored", async () => {
    for (const shop of shops) {
      const bike = await vehicle(shop);
      const b = await out(shop, bike.id, bike.units[0], -24 * 60, 10 * 24 * 60);
      const at = new Date(Date.now() - 1000);
      const [returned, early] = await behind(
        {
          as: shop.members.manager.id,
          call: `platform.return_rental('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}')`,
        },
        {
          as: shop.members.staff.id,
          call: `platform.return_early('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}', ${json(
            {
              returned_at: t(at),
              charge: earlyCharge(bike.id, at, b.endsAt, 2000),
            },
          )})`,
        },
      );
      expect(returned.answer!.ok).toBe(true);
      expect(early.answer, JSON.stringify(early)).toMatchObject({
        ok: false,
        reason: "try_again",
      });
      expect(chargesOf(b.orderId)).toHaveLength(1);
    }
  });

  it("edit_return_time read the return; another edit lands first: try_again, the first edit stands", async () => {
    for (const shop of shops) {
      const bike = await vehicle(shop);
      const b = await out(shop, bike.id, bike.units[0], -600, -240);
      const at = new Date(Date.now() - 60_000);
      await answer(
        returnRental(shop.members.staff.db, shop, b.orderId, b.rentalIds[0], {
          returned_at: t(at),
          late_charge: lateCharge(
            [{ index: 0, productId: bike.id, endsAt: b.endsAt }],
            at,
            500,
          ),
        }),
      );
      const edit = (to: Date, reason: string) =>
        `platform.edit_return_time('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}', ${json(
          {
            returned_at: t(to),
            was_returned_at: t(at),
            reason,
          },
        )})`;
      // Before the booked end: on time with no grace (charge rules CR2).
      const first = new Date(b.endsAt.getTime() - 10 * 60_000);
      const [one, two] = await behind(
        { as: shop.members.manager.id, call: edit(first, "first") },
        {
          as: shop.members.staff.id,
          call: edit(new Date(b.endsAt.getTime() - 20 * 60_000), "second"),
        },
      );
      expect(one.answer, JSON.stringify(one)).toMatchObject({ ok: true });
      expect(two.answer, JSON.stringify(two)).toMatchObject({
        ok: false,
        reason: "try_again",
      });
      expect(
        sql(
          `select (returned_at = '${t(first)}'::timestamptz)::text from platform.rentals where id = '${b.rentalIds[0]}';`,
        ).out,
      ).toBe("true");
    }
  });

  it("swap_rental_unit read the later periods' money; a payment onto them lands first: charges_changed, nothing swapped or voided (re-check of PR 102)", async () => {
    for (const shop of shops) {
      const old = await vehicle(shop);
      const other = await vehicle(shop);
      const span = 30 * 24 * 60 * 60_000;
      const start = new Date(Date.now() - 10 * 86_400_000);
      const bounds = [0, 1, 2, 3].map(
        (i) => new Date(start.getTime() + i * span),
      );
      const r = await longRental(
        shop,
        old.id,
        old.units[0],
        bounds,
        [3000, 3000, 3000],
      );
      const [, m2, m3] = r.chargeIds;
      const seen = [m2, m3].map((id) => ({ charge_id: id, allocated: 0 }));
      const at = new Date(Date.now() - 1000);
      const month = (from: Date, to: Date) =>
        charge("period", [periodOf(0, other.id, from, to, 6000)], {
          due_at: t(from),
        });
      const [paid, swapped] = await behind(
        {
          as: "service_role",
          call: `platform.record_payment('${shop.id}', ${json({ order_id: r.orderId, amount: 6000, method: "transfer", source: "system", received_at: new Date().toISOString() })})`,
        },
        {
          as: shop.members.staff.id,
          call: `platform.swap_rental_unit('${shop.id}', '${r.orderId}', '${r.rentalId}', ${json(
            {
              unit_id: other.units[0],
              was_unit_id: old.units[0],
              at: t(at),
              charge: swapCharge(other.id, old.id, at, bounds[1], 4000, 2000),
              replace: seen,
              charges: [
                month(bounds[1], bounds[2]),
                month(bounds[2], bounds[3]),
              ],
            },
          )})`,
        },
      );
      expect(paid.answer, JSON.stringify(paid)).toMatchObject({ ok: true });
      expect(swapped.answer, JSON.stringify(swapped)).toMatchObject({
        ok: false,
        reason: "charges_changed",
      });
      expect(rentalReservations(r.rentalId)).toBe(`out:${old.units[0]}`);
      expect(
        sql(
          `select string_agg(status, ',' order by id) from platform.order_charges where order_id = '${r.orderId}';`,
        ).out,
      ).toBe("open,open,open");
    }
  });
});
