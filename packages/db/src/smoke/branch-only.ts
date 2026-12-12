import "server-only";
import { createAdminClient } from "../admin";
import { runAs, type DirectClient, type DirectPool } from "../direct";
import { createPublicClient } from "../public";
import { atMostOne, exactlyOne } from "../rows";
import { runCheck } from "./live";
import {
  judgeHeldLock,
  judgeRows,
  type Answer,
  type CheckResult,
  type Verdict,
} from "./judge";

/**
 * The smoke checks for a Neon branch only, never live (neon-move-plan.md,
 * stage 5 build outline, row 5.6). They write: the held-lock check keeps a
 * throwaway shop on the branch. So this file is not in @mango/db's
 * exports, and only the runner (smoke/runner.neon.test.mts) and the stack
 * test import it; src/smoke/import-graph.test.ts fails if the platform's
 * checks page or the live list can reach it, or another file names it.
 *
 *   exactly_one_none, exactly_one_several,   exactlyOne() and atMostOne()
 *   at_most_one_none, at_most_one_several    on 0 and several rows, through
 *                                            createPublicClient()
 *   held_lock                                a row lock held: the call waits
 *                                            out its own 6-second lock
 *                                            timeout and answers 55P03
 *                                            (try_again to its callers)
 *                                            before the API's 8 seconds
 *
 * **The held lock.** platform.move_unit() (on lock-takers.test.ts's
 * reviewed list; lock_timeout 6s; service_role may call it; it writes no
 * money). A throwaway shop ("smoke-held-lock": its default place, one
 * vehicle product, one unit) is found or made through the direct entry
 * as service_role (@mango/db/direct) and kept, so a second run makes
 * nothing new. A second direct transaction takes the product's row
 * `for update` and stays open, its JS side waiting at a gate, while
 * move_unit() of that unit to the same product and place is called
 * through createAdminClient(): it takes the advisory locks (free), the
 * unit's lock (free), the unit's row nowait (free), then the product's
 * row `for no key update`, which waits for ours until its lock timeout.
 * The row lock is taken and held inside one transaction on one backend
 * (on Neon's pooled address a transaction pins its backend): no session
 * state is read across a commit (the lesson of PR 187).
 */

export const BRANCH_CHECK_IDS = [
  "exactly_one_none",
  "exactly_one_several",
  "at_most_one_none",
  "at_most_one_several",
  "held_lock",
] as const;

const TABLE = "vehicle_types";
const NO_SUCH_KEY = "no-such-vehicle-type";
const SHOP = {
  slug: "smoke-held-lock",
  name: "Smoke check: held lock",
  product: "Smoke check vehicle",
};

const rows = () => createPublicClient().from(TABLE).select("key");
const answerOf = (a: { data: unknown; error: { code?: string } | null }) =>
  ({ data: a.data, error: a.error }) as Answer;

type Shop = {
  tenantId: string;
  locationId: string;
  productId: string;
  unitId: string;
};

async function one<R>(db: DirectClient, text: string, params: unknown[]) {
  return (await db.query<R>(text, params)).rows[0];
}

/**
 * The Neon-branch checks' gate, made by the runner with checkBranchTarget()
 * (smoke/target.mts) from its own env file. Without it nothing here runs and
 * the pool is never touched.
 */
export type BranchGate =
  { ok: true; scope: "branch" } | { ok: false; reason: string };

function passGate(gate: BranchGate): void {
  if (!gate || gate.ok !== true || gate.scope !== "branch")
    throw new Error(
      `refused: ${gate && gate.ok === false ? gate.reason : "not the branch gate"}`,
    );
}

/** The throwaway shop, found or made once and kept (service_role, one transaction). */
export async function smokeShop(
  pool: DirectPool,
  gate: BranchGate,
): Promise<Shop> {
  passGate(gate);
  return runAs(pool, "service_role", async (db) => {
    let tenant = await one<{ id: string }>(
      db,
      "select id from platform.tenants where slug = $1",
      [SHOP.slug],
    );
    if (!tenant)
      tenant = await one<{ id: string }>(
        db,
        `select platform.create_tenant(
           p_name => $1, p_slug => $2, p_country => 'SG', p_currency => 'SGD',
           p_locale => 'en-SG', p_timezone => 'Asia/Singapore') as id`,
        [SHOP.name, SHOP.slug],
      );
    const location = await one<{ id: string }>(
      db,
      "select id from platform.locations where tenant_id = $1 and is_default",
      [tenant.id],
    );
    let product = await one<{ id: string }>(
      db,
      `select id from platform.products
       where tenant_id = $1 and name = $2 and type = 'vehicle' and retired_at is null`,
      [tenant.id, SHOP.product],
    );
    if (!product)
      product = await one<{ id: string }>(
        db,
        `insert into platform.products (tenant_id, name, type, vehicle_type)
         values ($1, $2, 'vehicle', 'car') returning id`,
        [tenant.id, SHOP.product],
      );
    let unit = await one<{ id: string }>(
      db,
      `select id from platform.units
       where product_id = $1 and location_id = $2 and status = 'active'
       order by id limit 1`,
      [product.id, location.id],
    );
    if (!unit)
      unit = await one<{ id: string }>(
        db,
        `insert into platform.units (tenant_id, product_id, location_id, plate_pending)
         values ($1, $2, $3, true) returning id`,
        [tenant.id, product.id, location.id],
      );
    return {
      tenantId: tenant.id,
      locationId: location.id,
      productId: product.id,
      unitId: unit.id,
    };
  });
}

async function heldLock(
  pool: DirectPool,
  branchGate: BranchGate,
): Promise<Verdict> {
  const shop = await smokeShop(pool, branchGate);
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let held!: () => void;
  const holding = new Promise<void>((r) => (held = r));
  const holder = runAs(pool, "service_role", async (db) => {
    await db.query("select 1 from platform.products where id = $1 for update", [
      shop.productId,
    ]);
    held();
    await gate;
  });
  try {
    // The holder failing before it holds ends the check, not a hang.
    await Promise.race([holding, holder.then(() => held())]);
    const started = performance.now();
    const { error } = await createAdminClient()
      .schema("platform")
      .rpc("move_unit", {
        p_tenant_id: shop.tenantId,
        p_unit_id: shop.unitId,
        p_product_id: shop.productId,
        p_location_id: shop.locationId,
      });
    const ms = performance.now() - started;
    return judgeHeldLock({
      code: error ? (error.code ?? "") : null,
      ms,
    });
  } finally {
    open();
    await holder.catch(() => undefined);
  }
}

const CHECKS = (pool: DirectPool, gate: BranchGate) =>
  [
    {
      id: "exactly_one_none",
      run: async () =>
        judgeRows(
          "refused",
          answerOf(await exactlyOne(rows().eq("key", NO_SUCH_KEY))),
        ),
    },
    {
      id: "exactly_one_several",
      run: async () => judgeRows("refused", answerOf(await exactlyOne(rows()))),
    },
    {
      id: "at_most_one_none",
      run: async () =>
        judgeRows(
          "none",
          answerOf(await atMostOne(rows().eq("key", NO_SUCH_KEY))),
        ),
    },
    {
      id: "at_most_one_several",
      run: async () => judgeRows("refused", answerOf(await atMostOne(rows()))),
    },
    { id: "held_lock", run: () => heldLock(pool, gate) },
  ] satisfies {
    id: (typeof BRANCH_CHECK_IDS)[number];
    run: () => Promise<Verdict>;
  }[];

/**
 * The Neon-branch checks, one after another, through `pool` (the direct
 * entry). Refused, before anything is sent, without the branch gate.
 */
export async function runBranchChecks(
  pool: DirectPool,
  gate: BranchGate,
): Promise<CheckResult[]> {
  passGate(gate);
  const results: CheckResult[] = [];
  for (const check of CHECKS(pool, gate)) results.push(await runCheck(check));
  return results;
}
