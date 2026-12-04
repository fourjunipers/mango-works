import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { requireTab } from "@/lib/access";
import {
  getPriceCheckLocations,
  getPriceCheckProducts,
} from "@/lib/new-order-data";
import { mayChangePrice } from "@/lib/new-order-draft";
import { readShopOrderSettings } from "@/lib/order-data";
import { NewOrderForm, type NewOrderProduct, type NewOrderUnit } from "./new-order-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("NewOrderForm");
  return { title: t("title") };
}

/**
 * New order (Phase 3 stage 9; docs/phase-3-plan.md §9, §9.1, §9.2): one
 * invoice-style order, not a step-by-step form. The customer top left,
 * products added by searching, line by line, each vehicle line with its own
 * pickup and return (the first line's dates are the default for each new
 * line, with "apply to all") and every picker stepped by the shop's time
 * step; the totals with VAT once at the bottom and the deposit apart; Hold,
 * Save as draft and Reserve through create_order(). Owners, managers and
 * staff: mechanics and drivers keep the Price check (/price-check).
 */
export default async function NewOrderPage({
  params,
}: PageProps<"/[tenant]/new-order">) {
  const { tenant: slug } = await params;
  const { membership } = await requireTab(slug, "new-order");
  const { tenant } = membership;
  const supabase = await createClient();
  const [locations, products, settings, units] = await Promise.all([
    getPriceCheckLocations(tenant.id),
    getPriceCheckProducts(tenant.id),
    readShopOrderSettings(tenant.id),
    supabase
      .from("units")
      .select("id, plate, label, product_id, location_id")
      .eq("tenant_id", tenant.id)
      .eq("status", "active")
      .order("plate"),
  ]);
  if (units.error) throw units.error;
  return (
    <NewOrderForm
      slug={slug}
      currency={tenant.currency}
      locations={locations}
      products={products.map(
        (p): NewOrderProduct => ({ id: p.id, name: p.name, type: p.type }),
      )}
      units={units.data.map(
        (u): NewOrderUnit => ({
          id: u.id,
          name: u.plate ?? u.label ?? u.id.slice(0, 8),
          productId: u.product_id,
          locationId: u.location_id,
        }),
      )}
      timeStepMinutes={settings.timeStepMinutes}
      holdMinutes={settings.holdMinutes}
      nowIso={new Date().toISOString()}
      mayChangePrice={mayChangePrice(membership.role, settings.staffCanChangePrice)}
    />
  );
}
