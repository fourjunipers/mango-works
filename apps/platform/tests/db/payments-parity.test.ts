/**
 * The database's sums against @mango/core (docs/phase-3-plan.md §6.4
 * "Credit": "Where the sums are done"; migration 20261130000100).
 *
 * Credit is applied inside the database, so the split of a payment over a
 * charge's rate groups (platform_private.charge_split) and a payment's VAT
 * (platform_private.payment_vat) are worked out in SQL. `paymentVat` and
 * `splitOverGroups` in packages/core/src/payment-vat.ts are the same
 * arithmetic. This test holds the two equal on 1,000 generated payments:
 * three shops (THB, USD, VND), charges whose prices include VAT and charges
 * with VAT added on top, one to three rate groups a charge with or without
 * a part that is not taxable, part payments, payments across several
 * charges, exact settlements and overpayments.
 *
 * Change the rounding on either side and it fails: the generated set has
 * hundreds of groups whose VAT rounds up, and exact halves (at a 100% rate
 * an odd gross is a tie).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  paymentVat,
  type RateBp,
  type RatePart,
  splitOverGroups,
} from "@mango/core/payment-vat";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { brokenInvariants, defaultTaxRate } from "./ledger";

const PAYMENTS = 1_000;

/** mulberry32: the same 1,000 payments every run. */
function generator(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Charge = {
  id: string;
  total: number;
  /** In the charge's own order; what is not taxable last. */
  parts: { rateBp: RateBp; gross: number }[];
  inclusive: boolean;
};
type Payment = { key: string; amount: number };
type Order = {
  id: string;
  shop: number;
  charges: Charge[];
  payments: Payment[];
};

const RATES = [700, 1000, 800, 887, 1500, 0, 10000];

let shops: { tenant: TestTenant; defaultRate: RateBp }[];
let orders: Order[];

beforeAll(async () => {
  const [bangkok, newYork, saigon] = await Promise.all([
    createTenant("parity-bkk", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    createTenant("parity-nyc", {
      country: "US",
      currency: "USD",
      locale: "en-US",
      timezone: "America/New_York",
    }),
    createTenant("parity-sgn"),
  ]);
  await Promise.all([
    defaultTaxRate(bangkok, 700),
    defaultTaxRate(saigon, 1000),
  ]);
  shops = [
    { tenant: bangkok, defaultRate: 700 },
    // No default tax profile: money on no charge is not taxed.
    { tenant: newYork, defaultRate: null },
    { tenant: saigon, defaultRate: 1000 },
  ];

  const random = generator(20261130);
  const whole = (from: number, to: number) =>
    from + Math.floor(random() * (to - from + 1));
  orders = [];
  let made = 0;
  while (made < PAYMENTS) {
    const shop = orders.length % 3;
    // Both tax styles in every shop.
    const inclusive = Math.floor(orders.length / 3) % 2 === 0;
    const rates = [...RATES].sort(() => random() - 0.5);
    const charges: Charge[] = Array.from({ length: whole(1, 3) }, () => {
      const parts: Charge["parts"] = Array.from(
        { length: whole(1, 3) },
        (_, index) => {
          const rateBp = rates[index];
          // Small amounts too: that is where rounding shows.
          const base = random() < 0.2 ? whole(1, 60) : whole(61, 2_000_000);
          const gross = inclusive
            ? base
            : base + Math.floor((2 * base * rateBp + 10_000) / 20_000);
          return { rateBp, gross };
        },
      );
      if (random() < 0.3) parts.push({ rateBp: null, gross: whole(1, 50_000) });
      return {
        id: randomUUID(),
        total: parts.reduce((sum, part) => sum + part.gross, 0),
        parts,
        inclusive,
      };
    });
    let open = charges.reduce((sum, charge) => sum + charge.total, 0);
    const payments: Payment[] = [];
    const count = Math.min(whole(2, 5), PAYMENTS - made);
    for (let n = 0; n < count && open >= 0; n++) {
      const last = n === count - 1;
      let amount: number;
      if (last && random() < 0.35) {
        // More than is open: the rest stays unplaced (and ends the order).
        amount = open + whole(1, 30_000);
      } else if (last && random() < 0.5 && open > 0) {
        amount = open;
      } else {
        amount = whole(1, Math.max(1, Math.floor(open * 0.7)));
      }
      if (open === 0) amount = whole(1, 30_000);
      payments.push({ key: randomUUID(), amount });
      open -= amount;
      made++;
      if (open < 0) break;
    }
    orders.push({ id: randomUUID(), shop, charges, payments });
  }

  // Everything in one script, as the database's owner: the orders, their
  // charges, and each payment through the core.
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const code = (n: number) =>
    Array.from({ length: 6 }, (_, i) => letters[Math.floor(n / 32 ** i) % 32])
      .reverse()
      .join("");
  const offset = Math.floor(Math.random() * 500_000_000);
  const script = ["begin;"];
  orders.forEach((order, index) => {
    const { tenant } = shops[order.shop];
    script.push(
      `insert into platform.orders (id, tenant_id, code, number, status, channel, mode, currency)
       values ('${order.id}', '${tenant.id}', '${code(index + 1_000_000)}',
         ${1_000_000_000 + offset + index}, 'booked', 'walk_in', 'staff', '${tenant.currency}');`,
    );
    order.charges.forEach((charge, position) => {
      const groups = charge.parts
        .filter((part) => part.rateBp !== null)
        .map((part) => ({ rate_bp: part.rateBp, gross: String(part.gross) }));
      script.push(
        `insert into platform.order_charges
           (id, tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total,
             rate_groups, snapshot)
         values ('${charge.id}', '${tenant.id}', '${order.id}',
           '${position === 0 ? "booking" : "period"}', '${tenant.currency}', now(),
           '2036-0${position + 1}-01T00:00:00Z', ${charge.total}, 0,
           '${JSON.stringify(groups)}', '{}');`,
      );
    });
    for (const payment of order.payments) {
      script.push(
        `select platform_private.record_payment('${tenant.id}', '${JSON.stringify(
          {
            order_id: order.id,
            amount: payment.amount,
            method: "transfer",
            source: "system",
            received_at: "2035-02-01T03:00:00Z",
            idempotency_key: payment.key,
          },
        )}'::jsonb, false) ->> 'ok';`,
      );
    }
  });
  script.push("commit;");
  const { out, failed } = sql(script.join("\n"));
  if (failed) throw new Error(failed);
  if (out.split("\n").filter((line) => line === "true").length !== PAYMENTS)
    throw new Error("Not every payment was recorded");
}, 300_000);

afterAll(async () => {
  try {
    for (const { tenant } of shops ?? [])
      expect(brokenInvariants(tenant)).toEqual([]);
  } finally {
    await Promise.all((shops ?? []).map(({ tenant }) => deleteTenant(tenant)));
  }
}, 120_000);

type StoredGroup = { rate_bp: number | null; gross: string };
type StoredPayment = {
  key: string;
  amount: number;
  rate_groups: (StoredGroup & { net: string; vat: string })[];
  allocations: {
    charge_id: string;
    amount: number;
    rate_groups: StoredGroup[];
  }[];
};

describe("the database's sums equal @mango/core's", () => {
  it(`on ${PAYMENTS} generated payments: every allocation's split over the charge's rate groups, and every payment's VAT (THB, USD, VND; VAT included and on top)`, () => {
    const ids = shops.map(({ tenant }) => `'${tenant.id}'`).join(", ");
    const stored = JSON.parse(
      sql(`
        select jsonb_agg(jsonb_build_object(
          'key', p.idempotency_key, 'amount', p.amount, 'rate_groups', p.rate_groups,
          'allocations', coalesce((
            select jsonb_agg(jsonb_build_object(
              'charge_id', a.charge_id, 'amount', a.amount, 'rate_groups', a.rate_groups))
            from platform.payment_allocations a
            where a.payment_id = p.id), '[]'::jsonb)))
        from platform.payments p
        where p.tenant_id in (${ids});`).out,
    ) as StoredPayment[];
    expect(stored).toHaveLength(PAYMENTS);
    const byKey = new Map(stored.map((row) => [row.key, row]));

    let compared = 0;
    let groups = 0;
    let roundedUp = 0;
    let ties = 0;
    let unplaced = 0;
    let acrossCharges = 0;
    const styles = new Set<string>();
    for (const order of orders) {
      const { defaultRate, tenant } = shops[order.shop];
      // What each rate group of each charge still has open.
      const open = order.charges.map((charge) =>
        charge.parts.map((part) => ({ ...part })),
      );
      for (const payment of order.payments) {
        const row = byKey.get(payment.key)!;
        expect(row, payment.key).toBeDefined();
        let left = payment.amount;
        const expected: { chargeId: string; parts: RatePart[] }[] = [];
        order.charges.forEach((charge, index) => {
          const rest = open[index].reduce((sum, part) => sum + part.gross, 0);
          if (left === 0 || rest === 0) return;
          const take = Math.min(left, rest);
          const parts = splitOverGroups(
            BigInt(take),
            open[index].map((part) => ({
              rateBp: part.rateBp,
              gross: BigInt(part.gross),
            })),
          );
          for (const part of parts) {
            open[index].find((o) => o.rateBp === part.rateBp)!.gross -= Number(
              part.gross,
            );
          }
          expected.push({ chargeId: charge.id, parts });
          left -= take;
          styles.add(
            `${tenant.currency} ${charge.inclusive ? "included" : "on top"}`,
          );
        });

        // The allocations: which charges, how much, and the split.
        const allocations = new Map(
          row.allocations.map((a) => [a.charge_id, a]),
        );
        expect(allocations.size, payment.key).toBe(expected.length);
        for (const { chargeId, parts } of expected) {
          const got = allocations.get(chargeId)!;
          expect(got, `${payment.key} on ${chargeId}`).toBeDefined();
          expect(
            got.rate_groups,
            `the split of ${payment.key} on ${chargeId}`,
          ).toEqual(
            parts.map((part) => ({
              rate_bp: part.rateBp,
              gross: String(part.gross),
            })),
          );
          expect(got.amount).toBe(
            Number(parts.reduce((sum, part) => sum + part.gross, BigInt(0))),
          );
        }

        // The payment's VAT, once on its total per rate group.
        const vat = paymentVat({
          amount: BigInt(payment.amount),
          allocations: expected.map(({ parts }) => ({ rateGroups: parts })),
          unplacedRateBp: defaultRate,
        });
        expect(row.rate_groups, `the VAT of ${payment.key}`).toEqual(
          vat.map((group) => ({
            rate_bp: group.rateBp,
            gross: String(group.gross),
            net: String(group.net),
            vat: String(group.vat),
          })),
        );

        compared++;
        if (left > 0) unplaced++;
        if (expected.length > 1) acrossCharges++;
        for (const group of vat) {
          if (group.rateBp === null || group.rateBp === 0) continue;
          groups++;
          const divisor = BigInt(10_000 + group.rateBp);
          const remainder = (group.gross * BigInt(group.rateBp)) % divisor;
          if (remainder * BigInt(2) >= divisor) roundedUp++;
          if (remainder * BigInt(2) === divisor) ties++;
        }
      }
    }
    expect(compared).toBe(PAYMENTS);
    // The set is worth the name: it rounds up often, hits exact halves,
    // leaves money unplaced, pays across charges, in every shop and style.
    expect(groups).toBeGreaterThan(1_000);
    expect(roundedUp).toBeGreaterThan(300);
    expect(ties).toBeGreaterThan(10);
    expect(unplaced).toBeGreaterThan(50);
    expect(acrossCharges).toBeGreaterThan(100);
    expect([...styles].sort()).toEqual([
      "THB included",
      "THB on top",
      "USD included",
      "USD on top",
      "VND included",
      "VND on top",
    ]);
  });

  it("every charge of the set holds, rate group by rate group, exactly what core says it received", () => {
    // The other way round: what the database says each group holds now.
    const ids = shops.map(({ tenant }) => `'${tenant.id}'`).join(", ");
    const held = JSON.parse(
      sql(`
        select jsonb_object_agg(c.id, (
          select coalesce(jsonb_object_agg(coalesce(p.rate_bp::text, 'none'), p.placed), '{}')
          from platform_private.charge_parts(c.id) p))
        from platform.order_charges c
        where c.tenant_id in (${ids});`).out,
    ) as Record<string, Record<string, number>>;
    let charges = 0;
    for (const order of orders) {
      let money = order.payments.reduce((sum, p) => sum + p.amount, 0);
      for (const charge of order.charges) {
        const paid = Math.min(money, charge.total);
        money -= paid;
        const got = held[charge.id];
        expect(
          Object.values(got).reduce((sum, value) => sum + value, 0),
          charge.id,
        ).toBe(paid);
        for (const part of charge.parts) {
          const placed =
            got[part.rateBp === null ? "none" : String(part.rateBp)];
          expect(placed, charge.id).toBeGreaterThanOrEqual(0);
          expect(placed, charge.id).toBeLessThanOrEqual(part.gross);
          // A settled charge: each group holds exactly its gross.
          if (paid === charge.total) expect(placed, charge.id).toBe(part.gross);
        }
        charges++;
      }
    }
    expect(charges).toBeGreaterThan(300);
  });
});
