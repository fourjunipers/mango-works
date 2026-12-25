// Fleet care's browser tests: a shop of their own, made as the stack's owner
// (no seed in this job): a place, one motorbike product with one unit at
// 20,000 km and one road tax record, and its owner, signed up, verified and
// signed in through the app on a phone's screen. Every row is taken away
// after.
import { randomUUID } from "node:crypto";
import { expect as baseExpect, type Browser, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, ownClientAddress } from "./steps";

// Each step waits on the server.
export const expect = baseExpect.configure({ timeout: 15_000 });

const DAY = 86_400_000;
export const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

/** `kind` names the shop, so that two files never share one. */
export function careShop(kind: string) {
  const run = randomUUID().slice(0, 8);
  const SHOP = { id: randomUUID(), name: `Built ${kind} ${run}`, slug: `built-${kind}-${run}` };
  const BIKE = { id: randomUUID(), name: `Care bike ${run}` };
  const UNIT = randomUUID();
  const EMAIL = address(`care-${kind}`);
  const PASSWORD = `correct horse battery staple ${run}`;
  let page: Page | undefined;

  async function open(browser: Browser, baseURL: string | undefined): Promise<Page> {
    await withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query(
        `insert into platform.tenants (id, name, slug, country, currency, locale)
         values ($1, $2, $3, 'SG', 'SGD', 'en-SG')`,
        [SHOP.id, SHOP.name, SHOP.slug],
      );
      const place = await c.query<{ id: string }>(
        `insert into platform.locations (tenant_id, name, is_default, timezone)
         values ($1, 'Main', true, 'Asia/Singapore') returning id`,
        [SHOP.id],
      );
      await c.query(
        `insert into platform.products (id, tenant_id, name, type, vehicle_type)
         values ($1, $2, $3, 'vehicle', 'motorbike')`,
        [BIKE.id, SHOP.id, BIKE.name],
      );
      await c.query(
        `insert into platform.units (id, tenant_id, product_id, location_id, plate, current_odometer_km)
         values ($1, $2, $3, $4, $5, 20000)`,
        [UNIT, SHOP.id, BIKE.id, place.rows[0].id, `CARE-${run}`.toUpperCase()],
      );
      await c.query("commit");
    });

    // The owner: signed in through the app (its platform user is made then),
    // then given the membership.
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 375, height: 812 },
    });
    await ownClientAddress(context);
    page = await context.newPage();
    page.setDefaultTimeout(15_000);
    // Every confirmation is answered yes.
    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto("/login");
    await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Built Owner" });
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
    await withLocalStackDb(async (c) => {
      await c.query(
        `insert into platform.memberships (tenant_id, user_id, role)
         select $1, id, 'owner' from better_auth."user" where email = $2`,
        [SHOP.id, EMAIL],
      );
      // Recorded as the owner: the database takes the recorder from the session.
      await c.query("begin");
      await c.query(
        `select set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated')::text, true)
         from better_auth."user" where email = $1`,
        [EMAIL],
      );
      await c.query(
        `insert into platform.unit_renewals (tenant_id, unit_id, kind, provider, expires_at)
         values ($1, $2, 'road_tax', 'Wrong office', $3)`,
        [SHOP.id, UNIT, day(200)],
      );
      await c.query("commit");
    });
    return page;
  }

  async function close() {
    await page?.context().close();
    await withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query("set local lock_timeout = '5s'");
      // Audit rows refuse a delete (append-only); a test's own shop may go.
      await c.query("set local session_replication_role = replica");
      await c.query("delete from platform.audit_events where tenant_id = $1", [SHOP.id]);
      await c.query("set local session_replication_role = origin");
      await c.query("delete from platform.tenants where id = $1", [SHOP.id]);
      const users = (
        await c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL])
      ).rows.map((r) => r.id);
      await c.query(`delete from better_auth.verification where identifier like '%' || $1 || '%' or value like '%' || $1 || '%'`, [EMAIL]);
      await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
      await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
      await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
      await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
      await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
      await c.query("commit");
    });
  }

  /** The signed-in person's role in the shop, changed under them. */
  const role = (to: string) =>
    withLocalStackDb(async (c) => {
      await c.query("begin");
      // The shop's only owner: the rule that keeps one is set aside here.
      await c.query("set local session_replication_role = replica");
      await c.query("update platform.memberships set role = $2 where tenant_id = $1", [SHOP.id, to]);
      await c.query("commit");
    });
  /** The shop's switch for costs, which no screen has: off in a new shop. */
  const trackCosts = (on: boolean) =>
    withLocalStackDb(async (c) => {
      await c.query("update platform.tenants set track_maintenance_costs = $2 where id = $1", [SHOP.id, on]);
    });
  return { SHOP, BIKE, UNIT, open, close, role, trackCosts };
}

/** Nothing is wider than the phone: the page, nor an open sheet, which scrolls by itself. */
export const fitsThePhone = async (page: Page) =>
  expect(
    await page.evaluate(() =>
      Math.max(
        ...[document.documentElement, ...document.querySelectorAll("dialog[open]")].map(
          (box) => box.scrollWidth,
        ),
      ),
    ),
  ).toBeLessThanOrEqual(375);
