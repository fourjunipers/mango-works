import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page";
import { requireArea } from "@/lib/access";
import { getOrderSettings } from "@/lib/order-settings-data";
import { getCurrencyLocked } from "@/lib/pricing-data";
import { firstPricingSave } from "@/lib/pricing-settings";
import { OrderSettingsForm, StaffPermissionsForm } from "./order-settings-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Settings.orders");
  return { title: t("title") };
}

/**
 * Settings › Orders (Phase 3 stage 10; plan §9, §3.6, §3.10, §9.1): the
 * time step every date-and-time picker follows, the Moto Mangos no-show
 * wait (the late-return grace is on Settings › Pricing and tax's Charge
 * rules card from charge rules CR4), the overdue alert days for the shop and the customer, the end-of-rental
 * email, when settled orders are archived, the swap and leftover choices,
 * and the six staff permissions. Owners and managers: anyone else is
 * answered "Page not found" (requireArea), and the database refuses them
 * anyway (booking_roles('order_settings')).
 */
export default async function OrderSettingsPage({
  params,
}: PageProps<"/[tenant]/settings/orders">) {
  const { tenant: slug } = await params;
  const { membership } = await requireArea(slug, "settings");
  const { tenant } = membership;
  const [t, tPricing, read, locked] = await Promise.all([
    getTranslations("Settings.orders"),
    getTranslations("Settings.pricing"),
    getOrderSettings(tenant.id),
    getCurrencyLocked(tenant.id),
  ]);
  const firstSave = firstPricingSave(read.hasPricingRow, locked);
  return (
    <>
      <PageHeader title={t("title")} intro={t("intro")} />
      {firstSave && (
        <p
          role="note"
          className="mb-6 max-w-3xl rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
        >
          {tPricing("firstSaveNote", { currency: tenant.currency })}
        </p>
      )}
      <div className="max-w-3xl space-y-8">
        <OrderSettingsForm
          slug={slug}
          currency={tenant.currency}
          firstSave={firstSave}
          settings={read.settings}
        />
        <StaffPermissionsForm slug={slug} permissions={read.permissions} />
      </div>
    </>
  );
}
