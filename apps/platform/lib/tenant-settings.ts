import { z } from "zod";
import { constraintNamed, raisedReason } from "./db-errors";

/**
 * Shop settings an owner or manager can edit (SPEC › Built for any country).
 * The time zone belongs to a location (lib/locations.ts). Nothing defaults to Thailand: each value is checked against what
 * the runtime's Intl data knows, and the database checks again.
 */

/** Codes Intl still names that aren't countries or territories. */
const notCountries = new Set(["EU", "EZ", "UN", "QO", "XA", "XB", "ZZ"]);

function regionNames(locale: string) {
  return new Intl.DisplayNames([locale], { type: "region", fallback: "none" });
}

export function isCountry(code: string): boolean {
  return (
    /^[A-Z]{2}$/.test(code) &&
    !notCountries.has(code) &&
    regionNames("en").of(code) !== undefined
  );
}

export function isCurrency(code: string): boolean {
  return (
    /^[A-Z]{3}$/.test(code) && Intl.supportedValuesOf("currency").includes(code)
  );
}

/**
 * A named zone: UTC, or Area/Place. An offset or an abbreviation is not one.
 * The database's check_timezone() has the same pattern (20270101001650), and
 * tests/db/guards-ids-shops-zones.test.ts holds the two together.
 */
const NAMED_ZONE = /^(UTC|[A-Z][A-Za-z]+(\/[A-Z][A-Za-z_-]+)+)$/;

/** A named time zone the runtime knows. */
export function isTimeZone(zone: string): boolean {
  if (!NAMED_ZONE.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A BCP 47 tag in canonical form ("en-gb" → "en-GB"), or null. */
export function canonicalLocale(tag: string): string | null {
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    return canonical && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(canonical)
      ? canonical
      : null;
  } catch {
    return null;
  }
}

export const tenantSettingsSchema = z.object({
  name: z.string().trim().min(1, "required").max(120, "tooLong"),
  country: z.string().trim().toUpperCase().refine(isCountry, "invalidCountry"),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .refine(isCurrency, "invalidCurrency"),
  distance_unit: z.enum(["km", "mi"], "invalidDistanceUnit"),
  locale: z
    .string()
    .trim()
    .transform((tag, ctx) => {
      const canonical = canonicalLocale(tag);
      if (!canonical) {
        ctx.addIssue({ code: "custom", message: "invalidLocale" });
        return z.NEVER;
      }
      return canonical;
    }),
});

export type TenantSettings = z.infer<typeof tenantSettingsSchema>;

/** Options for the settings form, named in the viewer's language. */
export function settingsOptions(displayLocale: string) {
  const regions = regionNames(displayLocale);
  const currencies = new Intl.DisplayNames([displayLocale], {
    type: "currency",
  });
  const countries: { code: string; name: string }[] = [];
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      if (isCountry(code)) {
        countries.push({ code, name: regions.of(code) ?? code });
      }
    }
  }
  return {
    countries: countries.sort((x, y) =>
      x.name.localeCompare(y.name, displayLocale),
    ),
    currencies: Intl.supportedValuesOf("currency").map((code) => ({
      code,
      name: currencies.of(code) ?? code,
    })),
    timeZones: Intl.supportedValuesOf("timeZone"),
  };
}

/**
 * The keys that hold a row's currency to its shop's (a foreign key on
 * `(tenant_id, currency)` to `tenants (id, currency)`, no cascade on update
 * except the coupons' key, which follows the shop's currency): a shop with
 * such a row can't change its currency. On delete all fourteen go with the shop
 * (ten since 20261219000100, the cash close's two since 20270101001500, cash
 * collected's since 20270101001900, the job costs' since 20270101002100,
 * the payment pages' since 20270101003760).
 * Named one by one, not matched
 * by a suffix: another key that merely ends in `_currency_fkey` is not
 * "the currency is fixed". tests/db/payments.test.ts holds this list equal
 * to the keys the database has, so a new one is added here on purpose.
 */
export const CURRENCY_KEYS: readonly string[] = [
  "cash_closes_currency_fkey",
  "cash_collections_currency_fkey",
  "cash_expenses_currency_fkey",
  "coupons_currency_fkey",
  "maintenance_job_costs_currency_fkey",
  "order_charges_currency_fkey",
  "order_lines_currency_fkey",
  "orders_currency_fkey",
  "payment_links_currency_fkey",
  "payment_pages_currency_fkey",
  "payments_currency_fkey",
  "price_templates_tenant_id_currency_fkey",
  "pricing_settings_tenant_id_currency_fkey",
  "product_pricing_tenant_id_currency_fkey",
  "unit_financials_tenant_id_currency_fkey",
  "unit_renewal_costs_tenant_id_currency_fkey",
];

/** The shop's own trigger: `raise exception 'currency_locked'` (P0001). */
export const CURRENCY_LOCKED_REASONS = { currency_locked: ["P0001"] } as const;

const CURRENCY_KEY_CODES = Object.fromEntries(
  CURRENCY_KEYS.map((key) => [key, "23503"]),
);

/**
 * Whether saving the shop's settings was refused because its currency is
 * fixed: the shop's own trigger said so (currency_locked, P0001), or one of
 * the currency keys did (23503, the key's name in quotes). Read only after
 * the code (lib/db-errors.ts); the words around the key's name are not read.
 */
export function isCurrencyLocked(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  return (
    raisedReason(error, CURRENCY_LOCKED_REASONS) !== null ||
    constraintNamed(error, CURRENCY_KEY_CODES) !== null
  );
}
