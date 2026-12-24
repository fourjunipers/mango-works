import { isPilotHidden } from "./pilot-hide";
import { canPapers } from "./papers-permissions";
import { adminAreas, canSeeArea, type AdminArea, type Role } from "./roles";

/**
 * Who opens which part of Settings.
 *
 * Settings is for owners and managers (SPEC › Who uses it), and every
 * Settings page checks it itself (requireArea(slug, "settings")), with one
 * exception: Settings › Extras, which staff read too, with no edit
 * controls (Phase 2 stage 6, the owner's brief). Mechanics and drivers see
 * a vehicle's extras on its Extras tab.
 *
 * tests/settings-access.test.ts holds every other Settings page to its own
 * check, since the Settings layout no longer turns staff away.
 */

export const settingsSections = [
  "shop",
  "pricing",
  "seasons",
  "priceLists",
  "coupons",
  "extras",
  "bookingRules",
  "orders",
  "papers",
  "fleetCare",
] as const;
export type SettingsSection = (typeof settingsSections)[number];

/** Settings › Extras: owners and managers edit, staff read. */
export function canSeeExtrasSettings(role: Role): boolean {
  return canSeeArea(role, "settings") || role === "staff";
}

/** Whether a role gets into Settings at all. */
export function canEnterSettings(role: Role): boolean {
  return canSeeArea(role, "settings") || canSeeExtrasSettings(role);
}

/**
 * The shop areas in a role's menu (the sidebar, and Me on a phone), each
 * with its path under the shop. Staff get "Shop settings" too, opening
 * Settings › Extras, the one section they read: the Extras tab of a
 * vehicle links there, so the menu leads there as well.
 */
export function menuAreasFor(
  role: Role,
): readonly { area: AdminArea; path: string }[] {
  return adminAreas.flatMap((area): { area: AdminArea; path: string }[] =>
    canSeeArea(role, area)
      ? [{ area, path: area }]
      : area === "settings" && canEnterSettings(role)
        ? [{ area, path: "settings/extras" }]
        : [],
  );
}

/** The sections a role sees in Settings' own menu. Papers is the owner's alone. */
export function settingsSectionsFor(role: Role): readonly SettingsSection[] {
  // The pilot switch hides Coupons and Booking rules (lib/pilot-hide.ts).
  if (canSeeArea(role, "settings"))
    return settingsSections.filter(
      (section) =>
        !(
          (section === "papers" && !canPapers(role, "settings")) ||
          (section === "coupons" && isPilotHidden("coupons")) ||
          (section === "bookingRules" && isPilotHidden("booking-rules"))
        ),
    );
  return canSeeExtrasSettings(role) ? ["extras"] : [];
}
