// The shop of the reports' browser tests (sales.spec.ts): the cash tests'
// shop and people, with a ledger whose every figure is worked out by hand
// here. Rows are written as the local stack's owner, dated to the moment
// they moved.
import { randomUUID } from "node:crypto";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { FIXED_PLACES } from "../tests/midday-zone";
import { CashShop, thb, type People, type Role } from "./cash-shop";

type Row = {
  order: string;
  kind: string;
  baht: number;
  method?: string | null;
  /** How many days ago it moved; it is entered now. */
  ago?: number;
  vat?: number;
  by?: Role | null;
  refunds?: string;
  source?: string;
  capture?: string;
};

/** UTC-11 to UTC+14: places whose clocks never change. */
const ZONES = [...FIXED_PLACES, "Pacific/Tongatapu", "Pacific/Kiritimati"];

/**
 * Two places on either side of midnight now: `before` is about two hours
 * short of it, `after` has just passed it. Changing a location's zone from
 * the one to the other is a page left open over midnight.
 */
export function aroundMidnight(now = new Date()) {
  const hour = now.getUTCHours();
  const after = hour >= 10 ? 24 - hour : -hour;
  const at = (offset: number) => ({
    zone: ZONES[offset + 11],
    day: new Date(now.getTime() + offset * 3_600_000).toISOString().slice(0, 10),
  });
  return { before: at(after - 2), after: at(after) };
}

export class SalesShop {
  private number = 1000;
  private constructor(readonly cash: CashShop) {}

  static async make(people: People) {
    return new SalesShop(await CashShop.make(people));
  }
  get id() {
    return this.cash.id;
  }
  get slug() {
    return this.cash.slug;
  }
  day = (ago = 0) => this.cash.day(ago);
  open = (...args: Parameters<CashShop["open"]>) => this.cash.open(...args);
  remove = () => this.cash.remove();

  /** SQL of the test's own shop, as the owner. */
  run(text: string, values: unknown[] = []) {
    return withLocalStackDb((c) => c.query(text, values));
  }

  async order(customer: string | null, status = "booked") {
    const id = randomUUID();
    const n = ++this.number;
    const code = Array.from({ length: 6 }, (_, k) => "ABCDEFGH"[(n >> (3 * k)) % 8]).join("");
    let person: string | null = null;
    if (customer) {
      person = randomUUID();
      await this.run(
        "insert into platform.customers (id, tenant_id, full_name) values ($1, $2, $3)",
        [person, this.id, customer],
      );
    }
    await this.run(
      `insert into platform.orders (id, tenant_id, number, code, status, channel, mode, currency, customer_id)
       values ($1, $2, $3, $4, $5, 'walk_in', 'staff', 'THB', $6)`,
      [id, this.id, n, code, status, person],
    );
    return { id, number: n };
  }

  /** The order's rental at another place: its money belongs there. */
  async rentedAt(order: string, place: string) {
    await withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query(
        `insert into platform.rentals (tenant_id, order_id, product_id, product_type, location_id,
           quantity, starts_at, ends_at, status, position)
         values ($1, $2, gen_random_uuid(), 'vehicle', $3, 1, now(), now() + interval '1 day', 'booked', 0)`,
        [this.id, order, place],
      );
      await c.query("commit");
    });
  }

  async row({ order, kind, baht, method = null, ago = 0, vat, by = "staff", refunds, source, capture }: Row) {
    const id = randomUUID();
    const groups =
      vat === undefined
        ? null
        : JSON.stringify([
            { rate_bp: 700, gross: String(thb(baht)), net: String(thb(baht) - thb(vat)), vat: String(thb(vat)) },
          ]);
    await withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query(
        `insert into platform.payments (id, tenant_id, order_id, kind, method, amount, currency, source, recorded_by,
           received_at, refunds_payment_id, deposit_source_id, capture_id, rate_groups, deposit_covers)
         values ($1, $2, $3, $4, $5, $6, 'THB', 'staff', $7, now() - $8 * interval '1 day', $9, $10, $11, $12::jsonb,
           case when $4 in ('deposit_in', 'deposit_hold') then $6::bigint end)`,
        [id, this.id, order, kind, method, thb(baht), by && this.cash.people[by].id, ago, refunds ?? null, source ?? null, capture ?? null, groups],
      );
      await c.query("commit");
    });
    return id;
  }

  /**
   * Today, worked out by hand:
   *   cash 1,070.00 (VAT 70.00) and 2,140.00 by transfer (140.00), a cash
   *   refund of 321.00 (21.00), and 1,284.00 (84.00) taken out of a deposit
   *   of 3,000.00 in cash:
   *   Sales 4,173.00, VAT 273.00, before VAT 3,900.00, 3 orders that paid;
   *   cash 749.00; deposits taken 3,000.00, kept 1,284.00, net 1,716.00.
   * Yesterday: 535.00 in cash (VAT 35.00), typed today.
   *   Change 3,638.00, which is 680%.
   */
  async today() {
    const anna = await this.order("Anna Smith");
    const ben = await this.order("Ben Meyer");
    const somchai = await this.order("สมชาย ใจดี");
    const late = await this.order(null);
    const paid = await this.row({ order: anna.id, kind: "payment", method: "cash", baht: 1070, vat: 70 });
    await this.row({ order: ben.id, kind: "payment", method: "transfer", baht: 2140, vat: 140, by: "manager" });
    await this.row({ order: anna.id, kind: "refund", method: "cash", baht: 321, vat: 21, refunds: paid });
    const held = await this.row({ order: somchai.id, kind: "deposit_in", method: "cash", baht: 3000 });
    const capture = await this.row({ order: somchai.id, kind: "deposit_capture", baht: 1284, source: held });
    await this.row({ order: somchai.id, kind: "payment", method: "deposit", baht: 1284, vat: 84, capture });
    await this.row({ order: late.id, kind: "payment", method: "cash", baht: 535, vat: 35, ago: 1 });
    return { anna, ben, somchai, late };
  }

  /** As many cash payments as asked for, so many hours ago, on one order. */
  async many(rows: number, hours = 0) {
    const { id } = await this.order("Many Payments");
    await withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query(
        `insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at, rate_groups)
         select $1, $2, 'payment', 'cash', 10700, 'THB', 'system', now() - $4 * interval '1 hour' - (g / 7) * interval '1 second',
           '[{"rate_bp": 700, "gross": "10700", "net": "10000", "vat": "700"}]'::jsonb
         from generate_series(1, $3::int) g`,
        [this.id, id, rows, hours],
      );
      await c.query("commit");
    });
  }

  /** The clock of a location: its wall is another one from now on. */
  zone(place: string, zone: string) {
    return this.run("update platform.locations set timezone = $2 where tenant_id = $3 and id = $1", [place, zone, this.id]);
  }

  /** Something the order's customer has to pay, due so many days from now. */
  charge(order: string, baht: number, inDays: number) {
    return this.run(
      `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit, rate_groups, snapshot)
       values ($1, $2, 'booking', 'THB', now(), now() + $3 * interval '1 day', $4, 0, 0, '[]'::jsonb, '{}'::jsonb)`,
      [this.id, order, inDays, thb(baht)],
    );
  }

  /** The close says it counted more than its rows come to. */
  async closeSaysMore(baht: number) {
    await withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query(
        `update platform.cash_closes set cash_in = cash_in + $2, expected_cash = expected_cash + $2,
           difference = difference - $2, note = 'Test' where tenant_id = $1`,
        [this.id, thb(baht)],
      );
      await c.query("commit");
    });
  }

  async expense(category: string, baht: number, ago = 0) {
    await withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query(
        `insert into platform.cash_expenses (tenant_id, location_id, business_date, amount, currency, category,
           description, paid_by, recorded_by, at, idempotency_key)
         values ($1, $2, $3, $4, 'THB', $5, 'Test', $6, $6, now() - $7 * interval '1 day', gen_random_uuid())`,
        [this.id, this.cash.place, this.day(ago), thb(baht), category, this.cash.people.staff.id, ago],
      );
      await c.query("commit");
    });
  }
}

/**
 * While it runs, the reads of one function fail for everyone, as when the
 * database doesn't answer. The local stack has only this test's browser.
 */
export async function failing(fn: string, during: (mend: () => Promise<void>) => Promise<void>) {
  const change = (text: string) => withLocalStackDb((c) => c.query(text));
  const mend = async () => {
    await change(`grant execute on function ${fn} to authenticated`);
  };
  await change(`revoke execute on function ${fn} from authenticated`);
  try {
    await during(mend);
  } finally {
    await mend();
  }
}


/**
 * While it runs, the sales summary answers so many seconds later. Its text
 * is put back exactly as it was.
 */
export async function slowSummary(seconds: number, during: () => Promise<void>) {
  const change = (text: string) => withLocalStackDb((c) => c.query(text));
  const { rows } = await change(
    "select pg_get_functiondef('platform.sales_summary(uuid,jsonb)'::regprocedure) as was",
  );
  const was = rows[0].was as string;
  const slow = was.replace(/\nbegin\n/i, `\nbegin\n  perform pg_sleep(${seconds});\n`);
  if (slow === was) throw new Error("sales_summary() has no begin of its own");
  await change(slow);
  try {
    await during();
  } finally {
    await change(was);
  }
}
