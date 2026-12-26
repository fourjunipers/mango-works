/**
 * "A function that writes platform.order_charges holds the order's row
 * first" (docs/phase-3-plan.md §4.3, §4.4, §6.4 "Credit"; migration
 * 20261130000100).
 *
 * Credit is applied by statement triggers on platform.order_charges, inside
 * whichever function wrote the charge. The routine takes the order's row
 * (class 3.1) and then writes ledger rows (class 3.9), so the writer must
 * already hold that row: otherwise the row is taken after the charge, out
 * of the lock order.
 *
 * Two checks:
 *  1. Statically: every function in `platform` and `platform_private` that
 *     writes order_charges is on the reviewed list below, and either takes
 *     the order's row (or inserts the order) before its first write, or is
 *     only called by functions that do. A new writer fails this test until
 *     it is reviewed and listed; one that is listed as taking the row but
 *     writes first fails it too.
 *  2. At run time, for a writer that skipped the row all the same (made
 *     here, in platform_private, and dropped again): the routine takes the
 *     row itself, waits for whoever holds it under the 6-second lock
 *     timeout, and never deadlocks.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PRICE_WRITERS } from "@mango/db/price-writers";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  NEW_STACK,
  seenWaitingForLock,
  sql,
  sqlBackground,
  stillHolding,
  type TestTenant,
} from "./helpers";
import {
  addCharge,
  allocations,
  brokenInvariants,
  deadlocks,
  makeOrder,
  money,
  serverPays,
} from "./ledger";

vi.setConfig(GATE_TIMEOUTS);

type Reviewed =
  | { how: "takes"; reason: string }
  | {
      /** It takes no row itself: every caller holds the order's row. */
      how: "held";
      /** Every function that calls it (to write), found by this test. */
      callers: string[];
      /** A call that writes nothing (a check): not counted. */
      notACall?: RegExp;
      reason: string;
    };

/** Reviewed writers of platform.order_charges. Add one only after a review. */
const REVIEWED: Record<string, Reviewed> = {
  "platform_private.cancel_reservation": {
    how: "takes",
    reason:
      "Voids the order's open charges on a whole-order cancel (through void_order_charges(), stage 6), after taking the order's row `for no key update` (first of the rows).",
  },
  "platform_private.settle_order_hold": {
    how: "held",
    callers: [
      "platform.cancel_rental",
      "platform.change_line_price",
      "platform.change_rental_dates",
      "platform.extend_rental",
      "platform.pick_up",
      "platform.restore_order",
      "platform.return_early",
      "platform.return_rental",
      "platform.revert_pickup",
      "platform.revert_return",
      "platform.save_order",
      "platform.swap_order_coupon",
      "platform.swap_rental_unit",
      "platform.unarchive_order",
      "platform.unreserve_order",
      "platform_private.archive_core",
      "platform_private.assign_units",
      "platform_private.cancel_reservation",
      "platform_private.close_expired_holds_on_orders",
      "platform_private.confirm_hold",
      "platform_private.reserve_core",
    ],
    reason:
      "Voids the charges of a hold that has run out (an online order becomes canceled). Called only under the order's row, which each of its callers takes just before (stage 4 added the six status functions, 20261201000100; stage 5 the seven edits, 20261202000100). Stage 8 (20261205000100; Mark, 1 Dec 2026): the close job settles run-out holds through it, after taking the order's row `for no key update skip locked` and nothing before it; it calls it only for an order with no held reservation, so it locks no reservation and deletes no block.",
  },
  "platform_private.void_order_charges": {
    how: "held",
    callers: [
      "platform_private.cancel_reservation",
      "platform_private.settle_order_hold",
    ],
    reason:
      "Stage 6 (20261203000100, review of PR 102): the whole-order void of a cancel (cancel_reservation(), which takes the order's row first) and of a run-out online hold (settle_order_hold(), held by its own callers). It takes the row again itself (no wait), then keeps a written-off credit on the order's payments (keep_written_off_credit(), a ledger writer). A new caller fails this list until it is reviewed.",
  },
  "platform_private.edit_return": {
    how: "takes",
    reason:
      "Stage 6 (20261203000100) as edit_return_time(); since CR3b (20261215000100) the core of platform.edit_return_time() and platform.change_late_charge(), which only call it. Takes no advisory lock (it moves no block, §4.3); the order's row `for no key update` first, then voids the return's late charge (only one with no money on it) or stores a late or difference charge (or, for a waiver with money and no difference, a zero difference that records it).",
  },
  "platform.revert_return": {
    how: "takes",
    reason:
      "Takes the order's row `for no key update` (first of the rows, after the stock and unit locks), then writes charges directly: it voids the return's own charge (its late or early-return charge, only one with no money on it; stage 4, 20261201000100, and stage 6). Since 20261208000100 (review of PR 110, S2) it also takes back that return's difference charge (kind 'difference' with 'price_change' in its snapshot, written in the same transaction as the return's charge, with lines on the return's rentals): voided when no money is on it, otherwise left as it is and a credit charge inserted beside it, its order_lines mirrored line by line by a direct insert. That credit is not written through store_charges(): it copies lines already stored, prices nothing and carries no price change, and store_charges() would re-validate them as caller input under the price-change rules (docs/phase-3-plan.md §14, the last review of PR 110). Tests: order-changes.test.ts › 'revert_return takes back only THIS return's difference' and 'revert_return with a paid difference'.",
  },
  "platform_private.store_charges": {
    how: "held",
    callers: [
      "platform.cancel_rental",
      "platform.change_line_price",
      "platform.change_rental_dates",
      "platform.extend_rental",
      "platform.refund_order",
      "platform.return_early",
      "platform.return_rental",
      "platform.save_order",
      "platform.swap_order_coupon",
      "platform.swap_rental_unit",
      "platform_private.add_staff_charge_core",
      "platform_private.edit_return",
      "platform_private.reserve_core",
    ],
    // reserve_core() and edit_charges() (stage 5) and the stage 6 functions
    // call it with p_store
    // false, before any lock: it checks the charges and writes nothing.
    notACall:
      /platform_private\.store_charges\([^;]*?, false(, [a-z_]+|, array\['[a-z_]+'\])?\)/g,
    reason:
      "Inserts charges. reserve_core() stores a new order's after it has inserted the order (a row no other transaction can see or wait for), and an addition's, and a draft's priced again at Reserve or Hold (issue 119, 20270101000500), under the order's row taken in its attempt; return_rental() stores a late charge, and the stage 5 edits (save_order, change_rental_dates, cancel_rental, swap_order_coupon) their charges, under the order's row, which each took first; change_line_price() (20270101004020), as save_order(), the charges of a price typed on a saved line; add_staff_charge_core() (20270101002950) the one charge a person typed, under the row it took first of all; refund_order() (20270101003750) the one credit charge of a refund that lowers the order, under the order's row, its first and only lock.",
  },
  "platform_private.replace_charges": {
    how: "held",
    callers: [
      "platform.cancel_rental",
      "platform.change_line_price",
      "platform.change_rental_dates",
      "platform.save_order",
      "platform.swap_order_coupon",
      "platform.swap_rental_unit",
      "platform_private.reserve_core",
    ],
    // A shape check before any lock (p_under_row false) reads nothing and
    // writes nothing.
    notACall: /platform_private\.replace_charges\([^;]*?, false\)/g,
    reason:
      "Stage 5 (20261202000100): voids the charges an edit re-prices that hold no money, and checks the rest under the order's row. Every caller takes the order's row (in reserve_core, inside the attempt for an addition or a draft priced again at Reserve or Hold) before its first counted call. Made again in 20270101003660, from that body: the locks and who calls it are as they were.",
  },
  "platform.void_staff_charge": {
    how: "takes",
    reason:
      "Extra charges typed by staff (20270101002950): voids one charge of kind staff_charge with no payment on it, after taking the order's row `for no key update`, its only lock.",
  },
  "platform.restore_order": {
    how: "takes",
    reason:
      "Stage 5 (20261202000100): un-voids the charges the order's cancel voided, after taking the order's row `for no key update`, first of the rows. Made again in 20270101003705 (the cancel's note), from that body, and in 20270101004030: a booking of the shop's own page goes to reserve_core() instead, with no lock held. In 20270101004040 it ends by calling restore_money(), under that row.",
  },
  "platform_private.reserve_core": {
    how: "takes",
    reason:
      "Restore of a booking of the shop's own page (20270101004030): opens the charges its cancel voided again, in one statement, under the order's row, which the attempt takes `for no key update` after its unit locks. Every other charge it writes goes through store_charges() and replace_charges() (above).",
  },
};

type Fn = { name: string; body: string };

/** A function body as one line of lower-case code, comments out. */
const code = (body: string) =>
  body
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();

const WRITES = /(insert into|update|delete from) platform\.order_charges\b/;
/** Taking the order's row, or making the order. */
const OWNS_ORDER =
  /from platform\.orders [a-z_]+ where [^;]*?for no key update|insert into platform\.orders\b/;

const at = (text: string, pattern: RegExp) => {
  const found = pattern.exec(text);
  return found ? found.index : -1;
};

/** What is wrong with the writers of order_charges among `functions`. */
function chargeWriterProblems(
  functions: Fn[],
  reviewed: Record<string, Reviewed> = REVIEWED,
): string[] {
  const problems: string[] = [];
  const bodies = new Map(functions.map((f) => [f.name, code(f.body)]));
  const ownsBefore = (name: string, index: number) => {
    const owns = at(bodies.get(name)!, OWNS_ORDER);
    return owns >= 0 && owns < index;
  };
  // Where each writer writes: its own statement or, for a function on the
  // reviewed list, its first call of a writer listed as "held" (that one
  // writes for it). So a reviewed function that writes only through another
  // (settle_order_hold() and cancel_reservation() through
  // void_order_charges(), stage 6) keeps its entry and its callers' check.
  // Found to a fixed point, so a chain of held writers is followed.
  const writesAt = new Map<string, number>();
  for (const [name, body] of bodies) {
    if (WRITES.test(body)) writesAt.set(name, at(body, WRITES));
  }
  for (let grown = true; grown; ) {
    grown = false;
    for (const [held, entry] of Object.entries(reviewed)) {
      if (entry.how !== "held" || !writesAt.has(held)) continue;
      const call = `${held.toLowerCase()}(`;
      for (const [caller, text] of bodies) {
        if (caller === held || !reviewed[caller]) continue;
        const counted = entry.notACall
          ? text.replace(entry.notACall, (m) => " ".repeat(m.length))
          : text;
        const index = counted.indexOf(call);
        if (index < 0) continue;
        const before = writesAt.get(caller);
        if (before === undefined || index < before) {
          writesAt.set(caller, index);
          grown = true;
        }
      }
    }
  }
  const writers = [...writesAt.keys()].map((name) => [name, bodies.get(name)!] as const);
  for (const [name] of writers) {
    const entry = reviewed[name];
    if (!entry) {
      problems.push(
        `${name} writes platform.order_charges and is not on the reviewed list`,
      );
      continue;
    }
    if (entry.how === "takes") {
      if (!ownsBefore(name, writesAt.get(name)!))
        problems.push(
          `${name} writes platform.order_charges before it takes the order's row`,
        );
      continue;
    }
    const call = `${name.toLowerCase()}(`;
    const callers = [...bodies]
      .filter(([caller]) => caller !== name)
      .map(([caller, text]) => {
        const counted = entry.notACall
          ? text.replace(entry.notACall, (m) => " ".repeat(m.length))
          : text;
        return [caller, counted.indexOf(call)] as const;
      })
      .filter(([, index]) => index >= 0);
    const found = callers.map(([caller]) => caller).sort();
    if (JSON.stringify(found) !== JSON.stringify([...entry.callers].sort()))
      problems.push(
        `${name} is called by ${found.join(", ") || "nobody"}; the reviewed list says ${entry.callers.join(", ")}`,
      );
    for (const [caller, index] of callers) {
      // A caller that is itself on the list as "held" answers for its own
      // callers.
      if (reviewed[caller]?.how === "held") continue;
      if (!ownsBefore(caller, index))
        problems.push(
          `${caller} calls ${name} before it takes the order's row`,
        );
    }
  }
  for (const name of Object.keys(reviewed)) {
    if (!writers.some(([writer]) => writer === name))
      problems.push(
        `${name} is on the reviewed list but writes no order_charges (or is gone)`,
      );
    expect(reviewed[name].reason.length, name).toBeGreaterThan(40);
  }
  return problems;
}

const allFunctions = (): Fn[] =>
  JSON.parse(
    sql(`
      select coalesce(jsonb_agg(jsonb_build_object(
        'name', n.nspname || '.' || p.proname, 'body', p.prosrc)), '[]'::jsonb)
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private') and p.prokind = 'f';`)
      .out,
  ) as Fn[];

const ROGUE = "platform_private.rogue_charge_writer";

/** A definer function that writes a charge and never takes the order's row. */
const createRogue = () => {
  const made = sql(`
    create or replace function ${ROGUE}(p_tenant_id uuid, p_order_id uuid, p_total bigint)
    returns uuid
    language plpgsql
    security definer
    set search_path = ''
    as $function$
    declare
      v_id uuid;
    begin
      insert into platform.order_charges (
        tenant_id, order_id, kind, currency, priced_at, total, tax_total, snapshot
      )
      select p_tenant_id, p_order_id, 'addition', o.currency, now(), p_total, 0, '{}'::jsonb
      from platform.orders o
      where o.id = p_order_id
      returning id into v_id;
      return v_id;
    end;
    $function$;
    revoke all on function ${ROGUE}(uuid, uuid, bigint) from public, anon, authenticated;`);
  if (made.failed) throw new Error(made.failed);
};
const dropRogue = () =>
  sql(`drop function if exists ${ROGUE}(uuid, uuid, bigint);`);

describe("the writers of platform.order_charges (static)", () => {
  it("the checker reads code, not comments, and knows the order's row from another table's", () => {
    const fn = (body: string): Fn[] => [{ name: "platform.f", body }];
    const takes = {
      "platform.f": { how: "takes", reason: "x".repeat(41) },
    } as const;
    expect(
      chargeWriterProblems(
        fn(`perform 1 from platform.orders o where o.id = x for no key update;
            update platform.order_charges set status = 'void';`),
        takes,
      ),
    ).toEqual([]);
    // The lock is only in a comment.
    expect(
      chargeWriterProblems(
        fn(`-- from platform.orders o where o.id = x for no key update
            update platform.order_charges set status = 'void';`),
        takes,
      ),
    ).toEqual([
      "platform.f writes platform.order_charges before it takes the order's row",
    ]);
    // A lock on another table, or a read of orders without the lock.
    for (const body of [
      `perform 1 from platform.order_lines o where o.id = x for no key update;
       insert into platform.order_charges (id) values (x);`,
      `perform 1 from platform.orders o where o.id = x;
       delete from platform.order_charges where id = x;`,
      // The lock comes after the write.
      `insert into platform.order_charges (id) values (x);
       perform 1 from platform.orders o where o.id = x for no key update;`,
    ]) {
      expect(chargeWriterProblems(fn(body), takes), body).toHaveLength(1);
    }
    // Not listed at all.
    expect(
      chargeWriterProblems(
        fn(`insert into platform.order_charges (id) values (x);`),
        {},
      ),
    ).toEqual([
      "platform.f writes platform.order_charges and is not on the reviewed list",
    ]);
  });

  it("every writer is on the reviewed list and holds the order's row first; no reviewed line is stale", () => {
    expect(chargeWriterProblems(allFunctions())).toEqual([]);
  });

  it("the ledger's own functions write no order_charges, and each takes the order's row before it writes a ledger row", () => {
    const ledgerWrite =
      /insert into platform\.(payments|payment_allocations)\b/;
    const writers = allFunctions()
      .map((f) => ({ name: f.name, body: code(f.body) }))
      .filter((f) => ledgerWrite.test(f.body));
    expect(writers.map((f) => f.name).sort()).toEqual([
      // A refund in one step (20270101003750): beside record_refund()'s rows
      // it writes credit_applied rows, which set its own credit charge
      // against the very charges the refund opened.
      "platform.refund_order",
      // A payment typed wrong, taken back (20270101004090).
      "platform.undo_payment",
      "platform_private.apply_order_credit",
      "platform_private.keep_written_off_credit",
      "platform_private.record_chargeback",
      "platform_private.record_deposit",
      "platform_private.record_payment",
      "platform_private.record_refund",
      "platform_private.record_reversal",
      // What was kept at a cancel, taken back by the restore (20270101004040).
      "platform_private.restore_money",
      "platform_private.write_off_credit",
    ]);
    for (const f of writers) {
      expect(WRITES.test(f.body), f.name).toBe(false);
      const lock = at(
        f.body,
        /from platform\.orders o where o\.id = [a-z_]+ and o\.tenant_id = p_tenant_id for no key update/,
      );
      expect(lock, `${f.name}: the order's row`).toBeGreaterThan(0);
      expect(lock, `${f.name}: before any ledger row`).toBeLessThan(
        at(f.body, ledgerWrite),
      );
      // No advisory lock and no other row lock: the order's row is the
      // only lock that can wait. undo_payment() alone takes a second row
      // after it, its place's, to take turns with the cash close.
      expect(f.body, f.name).not.toMatch(
        /pg_advisory|lock_products|lock_units/,
      );
      expect(
        f.body.match(/\bfor (no key update|update|share|key share)\b/g),
        f.name,
      ).toEqual(
        f.name === "platform.undo_payment"
          ? ["for no key update", "for no key update"]
          : ["for no key update"],
      );
    }
    // Each has the 6-second lock timeout, and so has every entry point.
    const timeouts = sql(`
      select n.nspname || '.' || p.proname || ' ' || coalesce(array_to_string(p.proconfig, ','), '')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform_private' and p.proname in (
          'apply_order_credit', 'record_chargeback', 'record_deposit', 'record_payment',
          'record_refund', 'record_reversal', 'restore_money', 'write_off_credit'))
        or (n.nspname = 'platform' and p.proname in (
          'record_chargeback', 'record_deposit', 'record_payment', 'record_refund',
          'record_reversal', 'refund_order', 'take_order_money', 'undo_payment', 'write_off_credit'))
      order by 1;`).out.split("\n");
    expect(timeouts).toHaveLength(16);
    for (const line of timeouts) expect(line).toContain("lock_timeout=6s");
  });

  // neon-move-plan.md §8a.2 row 2f and §8a point 7 (D5): on the new stack
  // a signed-in user calls no function that writes charges or a ledger row,
  // nor any of the 14 that take a price, by their own token. The named
  // exceptions take no amount from the caller: revert_return and
  // restore_order (point 7, "take no amount"), and the seven payment
  // functions (take_order_money() calls two of them, refund_order() calls
  // record_refund(), undo_payment() takes back a whole entry), whose money staff counted (point 7, "not on the list":
  // they stay on the user's own token).
  it.runIf(NEW_STACK)("on the new stack authenticated may execute none of these writers and none of the price writers, apart from ten named", () => {
    const allowed = [
      "platform.record_deposit",
      "platform.record_payment",
      "platform.record_refund",
      // A refund in one step (20270101003750): staff only.
      "platform.refund_order",
      "platform.restore_order",
      "platform.revert_return",
      // The rental and its deposit in one call (20270101003690).
      "platform.take_order_money",
      // Takes no amount: the payment it names, whole (20270101004090).
      "platform.undo_payment",
      // Takes no amount (20270101002950).
      "platform.void_staff_charge",
      "platform.write_off_credit",
    ];
    const ledger = [
      "apply_order_credit", "keep_written_off_credit", "record_chargeback",
      "record_deposit", "record_payment", "record_refund", "record_reversal",
      "restore_money", "write_off_credit",
    ];
    const names = [
      ...Object.keys(REVIEWED),
      ...ledger.map((f) => `platform_private.${f}`),
      ...ledger.map((f) => `platform.${f}`),
      "platform.refund_order",
      "platform.take_order_money",
      "platform.undo_payment",
      ...PRICE_WRITERS.map((f) => `platform.${f}`),
    ];
    const rows = sql(`
      select n.nspname || '.' || p.proname || ' ' || has_function_privilege('authenticated', p.oid, 'execute')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname || '.' || p.proname = any (array[${names.map((n) => `'${n}'`).join(", ")}])
      order by 1;`).out.split("\n");
    // Every name is there (three ledger names exist only in platform_private).
    const found = new Set(rows.map((r) => r.split(" ")[0]));
    expect(names.filter((n) => !found.has(n)).sort()).toEqual([
      "platform.apply_order_credit",
      "platform.keep_written_off_credit",
      "platform.restore_money",
    ]);
    expect(rows.filter((r) => r.endsWith(" true")).map((r) => r.split(" ")[0])).toEqual(allowed);
  });
});

describe("a writer that skipped the order's row (a rogue function, made here and dropped)", () => {
  let shop: TestTenant;
  let before: number;

  beforeAll(async () => {
    shop = await createTenant("rogue", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    });
    createRogue();
    before = deadlocks();
  }, 120_000);

  afterAll(async () => {
    dropRogue();
    try {
      if (shop) expect(brokenInvariants(shop)).toEqual([]);
    } finally {
      await deleteTenant(shop);
    }
  }, 120_000);

  const rogue = (orderId: string, total: number) =>
    `select ${ROGUE}('${shop.id}', '${orderId}', ${total});`;

  /** A session that holds the order's row until the gate opens. */
  const holdOrderRow = async (orderId: string, marker: string) => {
    const gate = await closedGate();
    const session = sqlBackground(`
      begin;
      select 1 from platform.orders where id = '${orderId}' for no key update;
      ${gate.wait(marker)}
      commit;`);
    await holding(marker, session);
    return { gate, session };
  };

  it("the static check finds it: a new writer of order_charges that does not take the order's row fails the reviewed-writers test", () => {
    expect(chargeWriterProblems(allFunctions())).toEqual([
      `${ROGUE} writes platform.order_charges and is not on the reviewed list`,
    ]);
    // Listed as a writer that takes the row, it still fails: it does not.
    expect(
      chargeWriterProblems(allFunctions(), {
        ...REVIEWED,
        [ROGUE]: {
          how: "takes",
          reason: "It says it takes the order's row first, and it does not.",
        },
      }),
    ).toEqual([
      `${ROGUE} writes platform.order_charges before it takes the order's row`,
    ]);
  });

  it("a direct insert into order_charges by the owner is refused; no signed-in person can call the rogue either", async () => {
    const order = await makeOrder(shop);
    const refused = await shop.members.owner.db.from("order_charges").insert({
      tenant_id: shop.id,
      order_id: order,
      kind: "addition",
      currency: "THB",
      priced_at: "2035-01-01T00:00:00Z",
      total: 100,
      tax_total: 0,
      snapshot: {},
    });
    expect(refused.error?.code).toBe("42501");
    const { out } = sql(
      `select has_function_privilege('authenticated', '${ROGUE}(uuid, uuid, bigint)', 'execute');`,
    );
    expect(out).toBe("f");
  });

  it("with nobody holding the order's row, the routine takes it itself and the credit is applied", async () => {
    const order = await makeOrder(shop);
    const paid = await serverPays(shop, order, 900, { source: "provider" });
    const made = sql(rogue(order, 600));
    expect(made.failed).toBe("");
    const charge = made.out.split("\n")[0];
    expect(await allocations(order)).toMatchObject([
      {
        payment_id: paid.payment_id,
        charge_id: charge,
        amount: 600,
        reason: "credit",
      },
    ]);
    expect(await money(shop, order)).toMatchObject({
      balance: -300,
      credit: 300,
      open: 0,
    });
  });

  it("while another session holds the order's row, it waits there, then goes on: the charge is written and the credit applied; 0 deadlocks", async () => {
    const order = await makeOrder(shop);
    await serverPays(shop, order, 900, { source: "provider" });
    const { gate, session } = await holdOrderRow(order, "rogue-waits");
    const call = sqlBackground(rogue(order, 600));
    await seenWaitingForLock("rogue_charge_writer");
    await stillHolding("rogue-waits");
    // Nothing of it can be seen yet.
    expect((await money(shop, order)).charges).toEqual([]);
    await gate.open();
    expect((await session).failed).toBe("");
    const done = await call;
    expect(done.failed).toBe("");
    expect(await money(shop, order)).toMatchObject({
      balance: -300,
      credit: 300,
      open: 0,
    });
    expect((await allocations(order)).map((a) => [a.amount, a.reason])).toEqual(
      [[600, "credit"]],
    );
    expect(deadlocks()).toBe(before);
  });

  it("the holder is a ledger call that then writes its own rows: the rogue waits for it and never deadlocks", async () => {
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: 500 });
    const gate = await closedGate();
    // A payment in flight: it has the order's row and has written its
    // payment and allocation rows (each takes a key-share lock on the
    // order's row, as the rogue's charge does).
    const session = sqlBackground(`
      begin;
      select platform_private.record_payment('${shop.id}',
        '{"order_id": "${order}", "amount": 800, "method": "transfer", "source": "provider",
          "received_at": "2035-02-01T03:00:00Z"}'::jsonb, false);
      ${gate.wait("payment-in-flight")}
      commit;`);
    await holding("payment-in-flight", session);
    const call = sqlBackground(rogue(order, 700));
    await seenWaitingForLock("rogue_charge_writer");
    await gate.open();
    expect((await session).failed).toBe("");
    expect((await call).failed).toBe("");
    // ฿800 came in: 500 on the first charge, 300 of credit on the rogue's.
    expect(await money(shop, order)).toMatchObject({
      balance: 400,
      open: 400,
      credit: 0,
    });
    expect(deadlocks()).toBe(before);
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("a holder that keeps the order's row past the 6-second lock timeout: the rogue gives up (55P03) with nothing written", async () => {
    const order = await makeOrder(shop);
    await serverPays(shop, order, 900, { source: "provider" });
    const { gate, session } = await holdOrderRow(order, "rogue-times-out");
    const started = Date.now();
    const done = await sqlBackground(rogue(order, 600));
    const waited = Date.now() - started;
    expect(done.failed).toContain("canceling statement due to lock timeout");
    // It waited for the lock timeout of apply_order_credit(), not for ever
    // and not for none.
    expect(waited).toBeGreaterThan(5_000);
    expect(waited).toBeLessThan(30_000);
    await stillHolding("rogue-times-out");
    await gate.open();
    expect((await session).failed).toBe("");
    const read = await money(shop, order);
    expect(read.charges).toEqual([]);
    expect(read).toMatchObject({ balance: -900, credit: 900 });
    expect(await allocations(order)).toEqual([]);
    expect(deadlocks()).toBe(before);
  });
});
