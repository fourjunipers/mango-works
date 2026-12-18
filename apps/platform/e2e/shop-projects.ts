/**
 * The tests that change BSR's shop-wide price settings (withShopSettings())
 * or booking rules (withBookingRules(): buffers, overbooking, hold length,
 * minimum days; issue 305 b) carry the SHOP_SETTINGS tag and run in projects of their own, one per
 * width, one at a time (issue 245 item 6). A test booking BSR beside them
 * would be refused total_changed on Save when a figure moved under it.
 *
 * CI runs those projects in a second run, after the others have finished
 * (.github/workflows/ci.yml): a project's `workers: 1` alone does not make
 * it wait, and project dependencies would run phone and desktop whole in
 * every shard. A plain `npm run test:e2e` runs all four projects together,
 * so there the two groups can still overlap.
 */
export const SHOP_SETTINGS = "@shop-settings";

const SUFFIX = "-shop-settings";

/** The project the tagged tests run in, for a width. */
export const shopSettingsProject = (device: "phone" | "desktop") =>
  `${device}${SUFFIX}`;

export const isShopSettingsProject = (project: string) =>
  project === shopSettingsProject("phone") ||
  project === shopSettingsProject("desktop");

/** The width a project runs at: "phone" or "desktop". */
export const deviceOf = (project: string) => project.replace(SUFFIX, "");
