/**
 * Our own error text is read only after the error's code (neon-move-plan.md
 * Q4 (a), step 5.5): a reason our SQL raised, or a constraint name we
 * chose, counts only under the code it is raised with (taken from the
 * migrations; lib/db-errors.test.ts checks the tables against them). The
 * same text under another code is not read as that reason: it may be text
 * PostgREST, Neon or Storage wrote, which is never read.
 */
import { describe, expect, it } from "vitest";
import { bookingRulesErrorKey } from "./booking-rules";
import { saveCoupon } from "./coupon-save";
import { extrasErrorKey } from "./extras";
import { dbErrorKey } from "./fleet";
import { isCurrencyLocked } from "./tenant-settings";

const err = (code: string, message: string) => ({ code, message });

describe("isCurrencyLocked (lib/tenant-settings.ts)", () => {
  it("currency_locked counts under P0001 only", () => {
    expect(isCurrencyLocked(err("P0001", "currency_locked"))).toBe(true);
    expect(isCurrencyLocked(err("22023", "currency_locked"))).toBe(false);
    expect(isCurrencyLocked(err("PGRST202", "currency_locked"))).toBe(false);
  });

  it("a currency key is read by its quoted name under 23503, whatever the words around it", () => {
    expect(
      isCurrencyLocked(
        err("23503", 'insert or update on table "pricing_settings" violates foreign key constraint "pricing_settings_tenant_id_currency_fkey"'),
      ),
    ).toBe(true);
    expect(
      isCurrencyLocked(err("23503", 'fk "product_pricing_tenant_id_currency_fkey" refused the row')),
    ).toBe(true);
    expect(
      isCurrencyLocked(err("23505", 'violates foreign key constraint "pricing_settings_tenant_id_currency_fkey"')),
    ).toBe(false);
    expect(
      isCurrencyLocked(err("23503", 'violates foreign key constraint "pricing_settings_tenant_id_currency_fkey_old"')),
    ).toBe(false);
  });
});

describe("dbErrorKey (lib/fleet.ts)", () => {
  it.each([
    [err("23P01", 'conflicting key value violates exclusion constraint "product_year_bands_no_overlap"'), "bandOverlap"],
    [err("23505", 'duplicate key value violates unique constraint "units_plate_idx"'), "plateExists"],
    [err("23505", 'duplicate key value violates unique constraint "products_name_idx"'), "nameExists"],
    [err("23505", 'duplicate key value violates unique constraint "units_label_idx"'), "labelExists"],
    [err("23505", 'duplicate key value violates unique constraint "products_own_make_model_idx"'), "ownModelExists"],
    [err("23505", 'duplicate key value violates unique constraint "locations_name_idx"'), "nameExists"],
    [err("23514", 'new row for relation "products" violates check constraint "products_cc_check"'), "ccRange"],
    [err("23514", 'new row for relation "bike_catalog" violates check constraint "bike_catalog_cc_check"'), "ccRange"],
    [err("P0001", "unit_has_future_blocks"), "unit_has_future_blocks"],
    [err("P0001", "product_has_stock"), "product_has_stock"],
    [err("22023", "invalid_hours"), "invalid_hours"],
    [err("22023", "invalid_renewal"), "invalid_renewal"],
    [err("55P03", "unit_busy"), "unit_busy"],
    [err("42501", "only_owner_or_manager"), "only_owner_or_manager"],
    [err("42501", "Only an owner can change a location's time zone"), "timezoneOwnerOnly"],
    [err("P0001", "A shop keeps its default location"), "keepDefaultLocation"],
    [err("23514", "A shop needs a default location; create it with platform.create_tenant"), "keepDefaultLocation"],
    [err("23P01", 'conflicting key value violates exclusion constraint "unit_blocks_no_overlap"'), "blockOverlap"],
    [err("23503", "anything"), "inUse"],
  ])("%j → %s", (error, key) => {
    expect(dbErrorKey(error)).toBe(key);
  });

  it.each([
    [err("P0001", 'conflicting key value violates exclusion constraint "product_year_bands_no_overlap"'), "saveFailed"],
    [err("23514", 'duplicate key value violates unique constraint "units_plate_idx"'), "saveFailed"],
    [err("23505", 'new row violates check constraint "products_cc_check"'), "saveFailed"],
    [err("22023", "unit_has_future_blocks"), "saveFailed"],
    [err("P0001", "invalid_hours"), "saveFailed"],
    [err("P0001", "unit_busy"), "saveFailed"],
    [err("P0001", "only_owner_or_manager"), "saveFailed"],
    [err("P0001", "Only an owner can change a location's time zone"), "saveFailed"],
    [err("42501", "A shop keeps its default location"), "notAllowed"],
    [err("22023", "A shop needs a default location; create it with platform.create_tenant"), "saveFailed"],
    [err("PGRST202", "Could not find the function platform.unit_not_found"), "saveFailed"],
    [err("P0001", "unit_busy, said someone else"), "saveFailed"],
    [err("XX000", "default location"), "saveFailed"],
  ])("the same text under another code is not that reason: %j → %s", (error, key) => {
    expect(dbErrorKey(error)).toBe(key);
  });
});

describe("extrasErrorKey (lib/extras.ts)", () => {
  it("each reason under its own code", () => {
    expect(extrasErrorKey(err("22023", "invalid_extras"))).toBe("extrasInvalid");
    expect(extrasErrorKey(err("22023", "not_an_extra"))).toBe("extrasExtraNotFound");
    expect(extrasErrorKey(err("P0001", "extra_not_found"))).toBe("extrasExtraNotFound");
    expect(extrasErrorKey(err("P0001", "product_not_found"))).toBe("extrasProductNotFound");
    expect(extrasErrorKey(err("P0001", "not_a_vehicle"))).toBe("extrasProductNotFound");
    expect(extrasErrorKey(err("22023", "not_a_vehicle"))).toBe("extrasProductNotFound");
    expect(extrasErrorKey(err("42501", "only_owner_or_manager"))).toBe("extrasOnlyOwnerOrManager");
  });

  it("the same text under another code is not that reason", () => {
    expect(extrasErrorKey(err("P0001", "invalid_extras"))).toBe("saveFailed");
    expect(extrasErrorKey(err("22023", "extra_not_found"))).toBe("saveFailed");
    expect(extrasErrorKey(err("22023", "product_not_found"))).toBe("saveFailed");
    expect(extrasErrorKey(err("P0001", "only_owner_or_manager"))).toBe("saveFailed");
    expect(extrasErrorKey(err("P0001", "the product_not_found here"))).toBe("saveFailed");
  });
});

describe("bookingRulesErrorKey (lib/booking-rules.ts)", () => {
  it("each reason under its own code", () => {
    expect(bookingRulesErrorKey(err("42501", "only_owner_or_manager"))).toBe("bookingRulesOwnerOrManager");
    expect(bookingRulesErrorKey(err("22023", "invalid_rules"))).toBe("bookingRulesInvalid");
    expect(bookingRulesErrorKey(err("P0001", "location_not_found"))).toBe("location_not_found");
    expect(bookingRulesErrorKey(err("P0001", "product_not_found"))).toBe("bookingRulesVehicleGone");
    expect(bookingRulesErrorKey(err("22023", "not_a_vehicle"))).toBe("bookingRulesVehicleGone");
  });

  it("the same text under another code is not that reason", () => {
    expect(bookingRulesErrorKey(err("P0001", "only_owner_or_manager"))).toBe("saveFailed");
    expect(bookingRulesErrorKey(err("P0001", "invalid_rules"))).toBe("saveFailed");
    expect(bookingRulesErrorKey(err("22023", "location_not_found"))).toBe("saveFailed");
    expect(bookingRulesErrorKey(err("PGRST116", "product_not_found"))).toBe("saveFailed");
  });
});

describe("saveCoupon (lib/coupon-save.ts)", () => {
  const db = (error: { code: string; message: string }) =>
    ({ rpc: async () => ({ data: null, error }) }) as never;
  const save = (error: { code: string; message: string }) =>
    saveCoupon(db(error), "t", {} as never);

  it("each reason under its own code", async () => {
    expect(await save(err("42501", "only_owner_or_manager"))).toEqual({ ok: false, reason: "only_owner_or_manager" });
    expect(await save(err("22023", "invalid_coupon"))).toEqual({ ok: false, reason: "invalid_coupon" });
    expect(await save(err("22023", "invalid_code"))).toEqual({ ok: false, reason: "invalid_code" });
    expect(await save(err("P0001", "code_taken"))).toEqual({ ok: false, reason: "code_taken" });
    expect(await save(err("P0001", "coupon_not_found"))).toEqual({ ok: false, reason: "coupon_not_found" });
    expect(await save(err("P0001", "product_not_found"))).toEqual({ ok: false, reason: "product_not_found" });
  });

  it("the same text under another code is thrown, not answered as that reason", async () => {
    for (const e of [
      err("22023", "code_taken"),
      err("P0001", "invalid_code"),
      err("P0001", "only_owner_or_manager"),
      err("PGRST202", "coupon_not_found"),
    ])
      await expect(save(e), e.code + e.message).rejects.toMatchObject({ code: e.code });
  });
});
