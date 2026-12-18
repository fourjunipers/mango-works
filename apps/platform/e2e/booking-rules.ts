import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "@playwright/test";
import { acquireFileLock } from "./file-lock";
import { isShopSettingsProject, SHOP_SETTINGS } from "./shop-projects";
import { ownerClient } from "./shop-settings";
import { exactlyOne } from "@mango/db/rows";

/**
 * A shop's booking rules (Settings › Booking rules; Phase 2 stage 11) are
 * shared by every screen that judges a booking: the Price check
 * reads them too. Browser tests that change them, or that read an answer
 * that depends on them, run one at a time across every worker and both
 * widths, and put every rule back as it was, pass or fail.
 *
 * They also run only in the shop-settings projects (issue 305 b), after the
 * other tests: the shop-wide buffers ("Time free before/after"), overbooking,
 * hold length and minimum days are read by every test that books or returns
 * on BSR (a returned unit keeps its block for the buffer, so a retire in a
 * test's afterEach is refused unit_has_future_blocks). The file lock is kept
 * for a plain `npm run test:e2e`, where all four projects run together.
 *
 * The restore goes through save_booking_rules() as the shop's owner, the
 * function the screen uses: no service key, so it works on a deploy preview.
 */

type Read = {
  shop: {
    allow_overbooking: boolean;
    hold_minutes: number;
    buffer_before_minutes: number | null;
    buffer_after_minutes: number | null;
  };
  locations: {
    id: string;
    min_notice_hours: number | null;
    booking_cutoff_minutes: number | null;
    min_days_advance: number | null;
    min_days_walkin: number | null;
  }[];
  products: {
    id: string;
    min_days_advance: number | null;
    min_days_walkin: number | null;
  }[];
};

type Db = Awaited<ReturnType<typeof ownerClient>>["db"];

async function readRules(db: Db, tenantId: string): Promise<Read> {
  const [shop, locations, products] = await Promise.all([
    exactlyOne(
      db
        .from("tenants")
        .select(
          "allow_overbooking, hold_minutes, buffer_before_minutes, buffer_after_minutes",
        )
        .eq("id", tenantId),
    ),
    db
      .from("locations")
      .select(
        "id, min_notice_hours, booking_cutoff_minutes, min_days_advance, min_days_walkin",
      )
      .eq("tenant_id", tenantId),
    db
      .from("products")
      .select("id, min_days_advance, min_days_walkin")
      .eq("tenant_id", tenantId)
      .eq("type", "vehicle")
      // A retired vehicle is "not found" to save_booking_rules().
      .is("retired_at", null),
  ]);
  for (const answer of [shop, locations, products])
    if (answer.error) throw answer.error;
  return {
    shop: shop.data as Read["shop"],
    locations: (locations.data ?? []) as Read["locations"],
    products: (products.data ?? []) as Read["products"],
  };
}

const lock = (slug: string) =>
  acquireFileLock(join(tmpdir(), `mango-e2e-booking-rules-${slug}.lock`));

/** Runs `body` holding the shop's booking rules, then puts them all back. */
export async function withBookingRules<T>(
  email: string,
  slug: string,
  body: () => Promise<T>,
): Promise<T> {
  const project = test.info().project.name;
  if (!isShopSettingsProject(project))
    throw new Error(
      `withBookingRules() in project "${project}": a test that changes the shop's booking rules ` +
        `must be tagged { tag: "${SHOP_SETTINGS}" } so it runs after the others (e2e/shop-projects.ts).`,
    );
  test.setTimeout(6 * 60_000);
  const release = await lock(slug);
  try {
    const { db, tenantId } = await ownerClient(email, slug);
    const before = await readRules(db, tenantId);
    try {
      return await body();
    } finally {
      // Only what is still there: other tests delete their own vehicles
      // while this one runs, and a vehicle gone is product_not_found. One
      // can go between the read and the save, so it is tried again.
      let error: { message: string } | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        const now = await readRules(db, tenantId);
        const products = new Set(now.products.map((p) => p.id));
        const locations = new Set(now.locations.map((l) => l.id));
        ({ error } = await db.rpc("save_booking_rules", {
          p_tenant_id: tenantId,
          p_rules: {
            shop: before.shop,
            locations: before.locations.filter((l) => locations.has(l.id)),
            products: before.products.filter((p) => products.has(p.id)),
          },
        }));
        if (!error || !/not_found/.test(error.message)) break;
      }
      if (error) throw error;
    }
  } finally {
    release();
  }
}
