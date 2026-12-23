import type { Role } from "./roles";

/**
 * Where a vehicle opens from Maintenance and from its sticker: a mechanic's
 * is the bike card, everyone else's the vehicle page (docs/phase-1b-plan.md
 * §4.2; Mark, 23 Dec 2026).
 */
export const unitPath = (slug: string, role: Role, unitId: string): string =>
  role === "mechanic"
    ? cardPath(slug, unitId)
    : `/${slug}/fleet/units/${unitId}`;

/** The bike card itself. */
export const cardPath = (slug: string, unitId: string): string =>
  `/${slug}/maintenance/units/${unitId}`;
