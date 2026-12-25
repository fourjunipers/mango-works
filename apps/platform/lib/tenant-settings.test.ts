import { describe, expect, it } from "vitest";
import {
  canonicalLocale,
  CURRENCY_KEYS,
  isCountry,
  isCurrencyLocked,
  isTimeZone,
  settingsOptions,
  tenantSettingsSchema,
} from "./tenant-settings";

const valid = {
  name: "  BSR Bike Shop ",
  country: "th",
  currency: "thb",
  distance_unit: "km",
  locale: "th-th",
};

describe("tenantSettingsSchema", () => {
  it("accepts and normalises a valid shop", () => {
    expect(tenantSettingsSchema.parse(valid)).toEqual({
      name: "BSR Bike Shop",
      country: "TH",
      currency: "THB",
      distance_unit: "km",
      locale: "th-TH",
    });
  });

  it("works for shops outside Thailand", () => {
    const shops = [
      {
        country: "VN",
        currency: "VND",
        distance_unit: "km",
        locale: "vi-VN",
      },
      { country: "JP", currency: "JPY", distance_unit: "km", locale: "ja" },
      { country: "US", currency: "USD", distance_unit: "mi", locale: "en-US" },
      {
        country: "GB",
        currency: "GBP",
        distance_unit: "km",
        locale: "en-GB",
      },
    ];
    for (const shop of shops) {
      const result = tenantSettingsSchema.safeParse({ name: "Shop", ...shop });
      expect(result.success).toBe(true);
    }
  });

  it("rejects unknown values with a message key", () => {
    const errors = (input: Partial<typeof valid>) =>
      tenantSettingsSchema
        .safeParse({ ...valid, ...input })
        .error?.issues.map((i) => i.message);
    expect(errors({ name: "   " })).toEqual(["required"]);
    expect(errors({ country: "XX" })).toEqual(["invalidCountry"]);
    expect(errors({ country: "EU" })).toEqual(["invalidCountry"]);
    expect(errors({ currency: "BAHT" })).toEqual(["invalidCurrency"]);
    expect(errors({ currency: "ZZZ" })).toEqual(["invalidCurrency"]);
    expect(errors({ distance_unit: "furlongs" })).toEqual([
      "invalidDistanceUnit",
    ]);
    expect(errors({ locale: "not a locale" })).toEqual(["invalidLocale"]);
  });
});

describe("helpers", () => {
  it("knows countries", () => {
    expect(isCountry("TH")).toBe(true);
    expect(isCountry("th")).toBe(false);
    expect(isCountry("ZZ")).toBe(false);
  });

  it("knows time zones, including ones with daylight saving", () => {
    expect(isTimeZone("Europe/Berlin")).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("")).toBe(false);
  });

  it("takes every zone the form offers, and only named zones", () => {
    const { timeZones } = settingsOptions("en");
    expect(timeZones.filter((zone) => !isTimeZone(zone))).toEqual([]);
    for (const zone of [
      "+07:00", "-07:00", "+0700", "+07", "UTC+7", "GMT-7", "Etc/GMT-7",
      "EST5EDT", "ICT", "GMT", "utc", "asia/bangkok", "Asia/Atlantis",
    ])
      expect(isTimeZone(zone), zone).toBe(false);
  });

  it("canonicalises locale tags", () => {
    expect(canonicalLocale("EN-gb")).toBe("en-GB");
    expect(canonicalLocale("??")).toBeNull();
  });

  it("lists countries, currencies and zones for the form", () => {
    const options = settingsOptions("en");
    expect(options.countries.find((c) => c.code === "TH")?.name).toBe(
      "Thailand",
    );
    expect(options.countries.some((c) => c.code === "ZZ")).toBe(false);
    expect(options.currencies.some((c) => c.code === "VND")).toBe(true);
    expect(options.timeZones).toContain("Asia/Tokyo");
  });
});

describe('isCurrencyLocked: what the Settings action reads as "the currency is fixed"', () => {
  const refusal = (key: string, table: string) => ({
    code: "23503",
    message: `update or delete on table "tenants" violates foreign key constraint "${key}" on table "${table}"`,
  });

  it("the shop's own trigger, and each named currency key", () => {
    expect(
      isCurrencyLocked({ code: "P0001", message: "currency_locked" }),
    ).toBe(true);
    for (const key of CURRENCY_KEYS) {
      expect(isCurrencyLocked(refusal(key, "x")), key).toBe(true);
    }
    expect(CURRENCY_KEYS).toContain("payments_currency_fkey");
    expect(CURRENCY_KEYS).toContain("orders_currency_fkey");
    expect(CURRENCY_KEYS).toContain("cash_closes_currency_fkey");
    expect(CURRENCY_KEYS).toContain("cash_expenses_currency_fkey");
    expect(CURRENCY_KEYS).toContain("cash_collections_currency_fkey");
    expect(CURRENCY_KEYS).toContain("maintenance_job_costs_currency_fkey");
    expect(CURRENCY_KEYS).toContain("payment_pages_currency_fkey");
  });

  it("not any constraint that merely ends in _currency_fkey, and not another kind of error", () => {
    expect(
      isCurrencyLocked(
        refusal("exchange_rates_currency_fkey", "exchange_rates"),
      ),
    ).toBe(false);
    expect(
      isCurrencyLocked(refusal("xpayments_currency_fkey", "xpayments")),
    ).toBe(false);
    expect(
      isCurrencyLocked(refusal("locations_tenant_id_fkey", "locations")),
    ).toBe(false);
    // The right name with another error code, or only mentioned in passing.
    expect(
      isCurrencyLocked({
        code: "23505",
        message: refusal("payments_currency_fkey", "payments").message,
      }),
    ).toBe(false);
    expect(
      isCurrencyLocked({ code: "23503", message: "payments_currency_fkey" }),
    ).toBe(false);
    expect(isCurrencyLocked(null)).toBe(false);
    expect(isCurrencyLocked(undefined)).toBe(false);
    expect(isCurrencyLocked({})).toBe(false);
  });
});
