import { constraintNamed, raisedReason, type DbError } from "./db-errors";

/**
 * The pricing functions' refusals (save_pricing_settings, the price lists,
 * the tax profiles, product pricing), each under the code it is raised
 * with, and the two names whose duplicate is a refusal of its own. Read
 * only after the code (lib/db-errors.ts). Moved here from
 * app/[tenant]/products/pricing-actions.ts in Neon step 5.5.
 */
export const PRICING_REASONS = {
  price_list_falls: ["P0001"],
  price_list_incomplete: ["P0001"],
  price_list_in_use: ["P0001"],
  price_list_kind_fixed: ["P0001"],
  price_list_required: ["P0001"],
  base_price_required: ["P0001"],
  price_required: ["P0001"],
  price_zero: ["P0001"],
  pricing_method_not_allowed: ["P0001"],
  deposit_vehicles_only: ["P0001"],
  // Raised by save_tax_profile itself (P0001) and by the JSON readers it
  // uses (json_whole, json_uuid: 22023).
  invalid_tax_profile: ["P0001", "22023"],
  tax_profile_in_use: ["P0001"],
  tax_profile_is_default: ["P0001"],
  deposit_number_required: ["P0001"],
  invalid_season: ["22023"],
  only_owner_or_manager: ["42501"],
} as const;

const PRICING_KEYS: Record<keyof typeof PRICING_REASONS, string> = {
  price_list_falls: "priceListFalls",
  price_list_incomplete: "priceListIncomplete",
  price_list_in_use: "priceListInUse",
  price_list_kind_fixed: "priceListKindFixed",
  price_list_required: "priceListRequired",
  base_price_required: "basePriceRequired",
  price_required: "priceRequired",
  price_zero: "priceZero",
  pricing_method_not_allowed: "methodNotAllowed",
  deposit_vehicles_only: "depositVehiclesOnly",
  invalid_tax_profile: "invalidTaxProfile",
  tax_profile_in_use: "taxProfileInUse",
  tax_profile_is_default: "taxProfileIsDefault",
  deposit_number_required: "depositNumberRequired",
  invalid_season: "invalidSeason",
  only_owner_or_manager: "notAllowed",
};

export const PRICING_CONSTRAINTS = {
  tax_profiles_name_idx: "23505",
  price_templates_name_idx: "23505",
} as const;

const PRICING_CONSTRAINT_KEYS: Record<keyof typeof PRICING_CONSTRAINTS, string> = {
  tax_profiles_name_idx: "profileNameExists",
  price_templates_name_idx: "listNameExists",
};

/** The database's refusal in words (FormErrors keys). */
export function pricingErrorKey(error: DbError): string {
  const reason = raisedReason(error, PRICING_REASONS);
  if (reason) return PRICING_KEYS[reason];
  const name = constraintNamed(error, PRICING_CONSTRAINTS);
  if (name) return PRICING_CONSTRAINT_KEYS[name];
  if (error?.code === "23505") return "listNameExists";
  if (error?.code === "42501") return "notAllowed";
  return "saveFailed";
}

/** save_pricing_settings(): returning customers on, with no percent. */
export const RETURNING_REASONS = {
  returning_percent_required: ["P0001"],
} as const;

export function isReturningPercentRequired(error: DbError): boolean {
  return raisedReason(error, RETURNING_REASONS) !== null;
}
