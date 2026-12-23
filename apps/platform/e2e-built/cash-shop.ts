// A shop of its own for each cash test (e2e-built/cash.spec.ts): five
// members, one location where it is about midday now, and the rows no
// screen of these tests makes: cash taken on an order, and yesterday's
// close. Made and taken away as the local stack's owner.
import { randomUUID } from "node:crypto";
import type { Browser, Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, lastMail, ownClientAddress } from "./steps";

export type Role = "owner" | "manager" | "staff" | "mechanic" | "driver";
const ROLES: Role[] = ["owner", "manager", "staff", "mechanic", "driver"];
const NAMES: Record<Role, string> = {
  owner: "Mark",
  manager: "Ploy",
  staff: "Nok",
  mechanic: "Lek",
  driver: "Chai",
};
const PASSWORD = `correct horse battery staple ${randomUUID()}`;

export type People = Record<Role, { id: string; email: string }>;

/**
 * One of each role, signed up and verified through the app; every shop of
 * the file has the same five.
 */
export async function makePeople(
  browser: Browser,
  origin: string,
): Promise<People> {
  const made: [Role, { id: string; email: string }][] = [];
  for (const role of ROLES) {
    const email = address(`cash-${role}`);
    const context = await browser.newContext();
    await ownClientAddress(context);
    const up = await context.request.post(`${origin}/auth/api/sign-up/email`, {
      headers: { origin },
      data: { email, password: PASSWORD, name: NAMES[role] },
    });
    if (!up.ok()) throw new Error(`sign-up of ${role}: ${up.status()}`);
    const page = await context.newPage();
    await page.goto((await lastMail(email)).url);
    // The first session makes the platform's own user row.
    const signedIn = await context.request.post(
      `${origin}/auth/api/sign-in/email`,
      { headers: { origin }, data: { email, password: PASSWORD } },
    );
    if (!signedIn.ok())
      throw new Error(`sign-in of ${role}: ${signedIn.status()}`);
    await context.close();
    const id = await withLocalStackDb(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `select id from better_auth."user" where email = $1`,
        [email],
      );
      return rows[0].id;
    });
    made.push([role, { id, email }]);
  }
  return Object.fromEntries(made) as People;
}

export async function removePeople(people: People | undefined) {
  if (!people) return;
  const ids = Object.values(people).map((p) => p.id);
  const emails = Object.values(people).map((p) => p.email);
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      "delete from better_auth.verification v using unnest($1::text[]) e where v.identifier like '%' || e || '%' or v.value like '%' || e || '%'",
      [emails],
    );
    for (const table of ["session", "account"])
      await c.query(
        `delete from better_auth.${table} where "userId" = any($1::uuid[])`,
        [ids],
      );
    for (const table of [
      'better_auth."user"',
      "public.profiles",
      "platform.users",
    ])
      await c.query(`delete from ${table} where id = any($1::uuid[])`, [ids]);
    await c.query("commit");
  });
}

/** Baht to satang. */
export const thb = (baht: number) => Math.round(baht * 100);

/**
 * Places whose clocks never change, from UTC-11 to UTC+12: a location's zone
 * is a named place, never an offset such as Etc/GMT-7 (20270101001650).
 */
const PLACES = [
  "Pacific/Pago_Pago",
  "Pacific/Honolulu",
  "Pacific/Gambier",
  "Pacific/Pitcairn",
  "America/Phoenix",
  "America/Costa_Rica",
  "America/Panama",
  "America/Puerto_Rico",
  "America/Sao_Paulo",
  "America/Noronha",
  "Atlantic/Cape_Verde",
  "Africa/Abidjan",
  "Africa/Lagos",
  "Africa/Johannesburg",
  "Africa/Nairobi",
  "Asia/Dubai",
  "Asia/Karachi",
  "Asia/Dhaka",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Brisbane",
  "Pacific/Guadalcanal",
  "Pacific/Tarawa",
] as const;

/** A place where it is 12-something now: no test runs near midnight. */
function middayZone(now: Date): { zone: string; offset: number } {
  const offset = 12 - now.getUTCHours();
  return { zone: PLACES[offset + 11], offset };
}

export class CashShop {
  readonly id = randomUUID();
  readonly slug = `drawer-${this.id.slice(0, 8)}`;
  readonly place = randomUUID();
  // One reading of the clock: today and yesterday both come from it.
  private readonly now = new Date();
  private readonly local = middayZone(this.now);
  private orders = 100;

  private constructor(readonly people: People) {}

  static async make(people: People): Promise<CashShop> {
    const shop = new CashShop(people);
    await withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query(
        `insert into platform.tenants (id, name, slug, country, currency, locale)
         values ($1, 'Demo Scooters', $2, 'TH', 'THB', 'th-TH')`,
        [shop.id, shop.slug],
      );
      await c.query(
        `insert into platform.locations (id, tenant_id, name, is_default, timezone)
         values ($1, $2, 'Patong', true, $3)`,
        [shop.place, shop.id, shop.local.zone],
      );
      for (const role of ROLES)
        await c.query(
          "insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, $3)",
          [shop.id, people[role].id, role],
        );
      await c.query("commit");
    });
    return shop;
  }

  /** Another location beside Patong, the default. */
  async secondPlace(name: string) {
    await withLocalStackDb((c) =>
      c.query(
        `insert into platform.locations (tenant_id, name, is_default, timezone)
         values ($1, $2, false, $3)`,
        [this.id, name, this.local.zone],
      ),
    );
  }

  async remove() {
    await withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query("set local lock_timeout = '5s'");
      // Audit rows refuse a delete (append-only); a test's own shop may go.
      await c.query("set local session_replication_role = replica");
      await c.query("delete from platform.audit_events where tenant_id = $1", [
        this.id,
      ]);
      await c.query("set local session_replication_role = origin");
      await c.query("delete from platform.tenants where id = $1", [this.id]);
      await c.query("commit");
    });
  }

  /** The shop's calendar day, `ago` days before today: "YYYY-MM-DD". */
  day(ago = 0): string {
    return new Date(
      this.now.getTime() + this.local.offset * 3_600_000 - ago * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
  }

  /** Cash (or another method) taken by Nok just now, on an order of its own. */
  async paid(baht: number, method = "cash") {
    return withLocalStackDb(async (c) => {
      const order = randomUUID();
      const payment = randomUUID();
      const n = ++this.orders;
      await c.query(
        `insert into platform.orders (id, tenant_id, number, code, status, channel, mode, currency)
         values ($1, $2, $3, $4, 'booked', 'walk_in', 'staff', 'THB')`,
        [
          order,
          this.id,
          n,
          `${"ABCDEFGH"[n % 8]}${"ABCDEFGH"[(n >> 3) % 8]}CASH`,
        ],
      );
      await this.ledger(c, payment, order, "payment", method, baht);
      return { order, payment };
    });
  }
  async refunded(paid: { order: string; payment: string }, baht: number) {
    await withLocalStackDb((c) =>
      this.ledger(
        c,
        randomUUID(),
        paid.order,
        "refund",
        "cash",
        baht,
        paid.payment,
      ),
    );
  }
  private ledger(
    c: { query(text: string, values: unknown[]): Promise<unknown> },
    id: string,
    order: string,
    kind: string,
    method: string,
    baht: number,
    refunds: string | null = null,
  ) {
    return c.query(
      `insert into platform.payments (id, tenant_id, order_id, kind, method, amount, currency, source, recorded_by, received_at, refunds_payment_id)
       values ($1, $2, $3, $4, $5, $6, 'THB', 'staff', $7, now(), $8)`,
      [
        id,
        this.id,
        order,
        kind,
        method,
        thb(baht),
        this.people.staff.id,
        refunds,
      ],
    );
  }

  /** Yesterday closed with this much left in the drawer. */
  async closedYesterday(baht: number) {
    await withLocalStackDb((c) =>
      c.query(
        `insert into platform.cash_closes (tenant_id, location_id, business_date, timezone, currency,
           opening_float, cash_in, cash_refunds, cash_paid_out, cash_collected, deposit_cash_in, deposit_cash_out,
           expected_cash, counted_cash, difference, closed_by, at, idempotency_key)
         values ($1, $2, $3, $4, 'THB', $5, 0, 0, 0, 0, 0, 0, $5, $5, 0, $6, $7, $8)`,
        [
          this.id,
          this.place,
          this.day(1),
          this.local.zone,
          thb(baht),
          this.people.staff.id,
          new Date(this.now.getTime() - 86_400_000),
          randomUUID(),
        ],
      ),
    );
  }

  /** One figure read straight from the database, as a number or text. */
  async one<T>(sql: string): Promise<T> {
    return withLocalStackDb(async (c) => {
      const { rows } = await c.query<{ v: T }>(sql, [this.id]);
      return rows[0].v;
    });
  }

  /** A browser of its own, signed in as a member. */
  async open(
    browser: Browser,
    role: Role,
    width: number,
    options: { locale?: "en" | "th"; scale?: number } = {},
  ): Promise<{ page: Page; errors: string[] }> {
    const context = await browser.newContext({
      viewport: { width, height: width < 768 ? 812 : 800 },
      hasTouch: width < 768,
      deviceScaleFactor: options.scale ?? 1,
      locale: "en-US",
    });
    await ownClientAddress(context);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/login");
    await page.getByLabel("Email").fill(this.people[role].email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"));
    return { page, errors };
  }
}
