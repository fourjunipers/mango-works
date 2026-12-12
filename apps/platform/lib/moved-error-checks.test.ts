/**
 * The error-text reads that lived in "use server" files, moved into lib/ so
 * that they can be tested and their tables checked against the migrations
 * (neon-move-plan.md Q4 (a), step 5.5): pricingErrorKey and the returning
 * percent (products/pricing-actions.ts, settings/pricing/actions.ts), the
 * last owner (team/actions.ts) and product_has_stock (fleet/actions.ts).
 */
import { describe, expect, it } from "vitest";
import { isProductHasStock } from "./fleet";
import { isReturningPercentRequired, pricingErrorKey } from "./pricing-errors";
import { memberChangeErrorKey } from "./team-errors";

const err = (code: string, message: string) => ({ code, message });

describe("pricingErrorKey", () => {
  it.each([
    [err("P0001", "price_list_falls"), "priceListFalls"],
    [err("P0001", "price_list_incomplete"), "priceListIncomplete"],
    [err("P0001", "price_list_in_use"), "priceListInUse"],
    [err("P0001", "price_list_kind_fixed"), "priceListKindFixed"],
    [err("P0001", "price_list_required"), "priceListRequired"],
    [err("P0001", "base_price_required"), "basePriceRequired"],
    [err("P0001", "price_required"), "priceRequired"],
    [err("P0001", "price_zero"), "priceZero"],
    [err("P0001", "pricing_method_not_allowed"), "methodNotAllowed"],
    [err("P0001", "deposit_vehicles_only"), "depositVehiclesOnly"],
    [err("P0001", "invalid_tax_profile"), "invalidTaxProfile"],
    [err("22023", "invalid_tax_profile"), "invalidTaxProfile"],
    [err("P0001", "tax_profile_in_use"), "taxProfileInUse"],
    [err("P0001", "tax_profile_is_default"), "taxProfileIsDefault"],
    [err("P0001", "deposit_number_required"), "depositNumberRequired"],
    [err("22023", "invalid_season"), "invalidSeason"],
    [err("42501", "only_owner_or_manager"), "notAllowed"],
    [err("23505", 'duplicate key value violates unique constraint "tax_profiles_name_idx"'), "profileNameExists"],
    [err("23505", 'duplicate key value violates unique constraint "price_templates_name_idx"'), "listNameExists"],
    [err("23505", "duplicate key value"), "listNameExists"],
    [err("42501", "permission denied"), "notAllowed"],
  ])("%j → %s", (error, key) => {
    expect(pricingErrorKey(error)).toBe(key);
  });

  it.each([
    [err("22023", "price_list_falls"), "saveFailed"],
    [err("22023", "base_price_required"), "saveFailed"],
    [err("P0001", "invalid_season"), "saveFailed"],
    [err("P0001", "only_owner_or_manager"), "saveFailed"],
    [err("P0001", 'duplicate key value violates unique constraint "tax_profiles_name_idx"'), "saveFailed"],
    [err("PGRST202", "price_zero"), "saveFailed"],
    [err("P0001", "the price_zero rule"), "saveFailed"],
  ])("the same text under another code is not that reason: %j → %s", (error, key) => {
    expect(pricingErrorKey(error)).toBe(key);
  });

  it("no error, or one with no code, is saveFailed", () => {
    expect(pricingErrorKey(null)).toBe("saveFailed");
    expect(pricingErrorKey({ message: "price_zero" })).toBe("saveFailed");
  });
});

describe("isReturningPercentRequired", () => {
  it("returning_percent_required under P0001 only", () => {
    expect(isReturningPercentRequired(err("P0001", "returning_percent_required"))).toBe(true);
    expect(isReturningPercentRequired(err("22023", "returning_percent_required"))).toBe(false);
    expect(isReturningPercentRequired(err("P0001", "returning_percent_required!"))).toBe(false);
    expect(isReturningPercentRequired(null)).toBe(false);
  });
});

describe("memberChangeErrorKey", () => {
  it("the last owner under P0001; 42501 is not allowed; anything else generic", () => {
    expect(memberChangeErrorKey(err("P0001", "A shop needs at least one owner"))).toBe("errorLastOwner");
    expect(memberChangeErrorKey(err("42501", "A shop needs at least one owner"))).toBe("errorNotAllowed");
    expect(memberChangeErrorKey(err("22023", "A shop needs at least one owner"))).toBe("errorGeneric");
    expect(memberChangeErrorKey(err("42501", "permission denied"))).toBe("errorNotAllowed");
    expect(memberChangeErrorKey(err("invalid", ""))).toBe("errorGeneric");
  });
});

describe("isProductHasStock", () => {
  it("product_has_stock under P0001 only", () => {
    expect(isProductHasStock(err("P0001", "product_has_stock"))).toBe(true);
    expect(isProductHasStock(err("22023", "product_has_stock"))).toBe(false);
    expect(isProductHasStock(err("23503", "product_has_stock"))).toBe(false);
    expect(isProductHasStock(null)).toBe(false);
  });
});
