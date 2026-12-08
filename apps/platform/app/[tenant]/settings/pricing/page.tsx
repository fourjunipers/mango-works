import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page";
import { requireArea } from "@/lib/access";
import { canBooking } from "@/lib/booking-permissions";
import {
  getChargeRulesHistory,
  getProductsWithoutHourly,
} from "@/lib/charge-rules-data";
import { getMemberNames } from "@/lib/fleet-data";
import {
  getCurrencyLocked,
  getPricingInputs,
  getShopChargeRules,
} from "@/lib/pricing-data";
import { suggestedStep } from "@/lib/pricing-form";
import { canPricing } from "@/lib/pricing-permissions";
import {
  firstPricingSave,
  settingsDraft,
  usualTaxProfile,
} from "@/lib/pricing-settings";
import { minorDecimal } from "@/lib/money";
import { getTaxProfileUses } from "@/lib/settings-data";
import { PricingSettingsForm } from "./pricing-settings-form";
import { ChargeRulesCard } from "./charge-rules-card";
import { TaxProfiles } from "./tax-profiles";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Settings.pricing");
  return { title: t("title") };
}

/**
 * Settings › Pricing and tax (docs/products-redesign.md §9.12, stage D6).
 * Owners and managers. Opening the page writes nothing: the shop's settings
 * row is made by its first Save, which fixes the shop's currency, so the
 * page says so first.
 *
 * The Charge rules card (charge rules CR4, plan §3.3) has its own Save
 * through save_order_settings(): day counting, the grace on returns and
 * hourly late charging. A change applies to new orders only.
 */
export default async function PricingSettingsPage({
  params,
}: PageProps<"/[tenant]/settings/pricing">) {
  const { tenant: slug } = await params;
  const { membership } = await requireArea(slug, "settings");
  const { tenant, role } = membership;
  const [t, inputs, profiles, locked, rules, withoutHourly, history, names] =
    await Promise.all([
      getTranslations("Settings.pricing"),
      getPricingInputs(tenant.id, []),
      getTaxProfileUses(tenant.id),
      getCurrencyLocked(tenant.id),
      getShopChargeRules(tenant.id),
      getProductsWithoutHourly(tenant.id),
      getChargeRulesHistory(tenant.id),
      getMemberNames(tenant.id),
    ]);
  const settings = inputs.settings;
  const firstSave = firstPricingSave(settings !== null, locked);
  const defaultStep = minorDecimal(
    suggestedStep(tenant.currency),
    tenant.currency,
  ).replace(/\.0+$/, "");
  const active = profiles
    .filter((p) => !p.archived)
    .map(({ id, name, rate_bp }) => ({ id, name, rate_bp }));
  const edit = canPricing(role, "write");

  return (
    <>
      <PageHeader title={t("title")} intro={t("intro")} />
      {firstSave && (
        <p
          role="note"
          className="mb-6 max-w-3xl rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
        >
          {t("firstSaveNote", { currency: tenant.currency })}
        </p>
      )}
      <PricingSettingsForm
        slug={slug}
        currency={tenant.currency}
        initial={settingsDraft(settings, tenant.currency)}
        defaultStep={defaultStep}
        profiles={active}
        firstSave={firstSave}
        disabled={!edit}
      />
      <ChargeRulesCard
        slug={slug}
        currency={tenant.currency}
        rules={rules}
        withoutHourly={withoutHourly}
        history={history}
        firstSave={firstSave}
        names={Object.fromEntries(names)}
        disabled={!canBooking(role, "order_settings")}
      />
      <TaxProfiles
        slug={slug}
        profiles={profiles}
        defaultId={settings?.default_tax_profile_id ?? null}
        usual={usualTaxProfile(tenant.country)}
        firstSave={firstSave}
        currency={tenant.currency}
      />
    </>
  );
}
