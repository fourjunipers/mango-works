import { isPilotHidden } from "./pilot-hide";

export const productTabs = [
  "details",
  "units",
  "pricing",
  "extras",
  "service",
  "moto-mangos",
  "history",
] as const;
export type ProductTab = (typeof productTabs)[number];

/**
 * The tabs an owner or manager sees on a product. Moto Mangos lists
 * motorbikes only, and the pilot switch ("moto-mangos") can hide it.
 */
export function manageTabsFor(motorbike: boolean): readonly ProductTab[] {
  return productTabs.filter(
    (name) =>
      name !== "moto-mangos" || (motorbike && !isPilotHidden("moto-mangos")),
  );
}
