import "server-only";
import { requireTab } from "@/lib/access";
import {
  getPriceCheckLocations,
  getPriceCheckProducts,
} from "@/lib/new-order-data";
import { mayChangePrice } from "@/lib/new-order-draft";
import { readShopOrderSettings } from "@/lib/order-data";
import type { NewOrderProps } from "./use-new-order";

/**
 * What New order starts with, on its form and on the sheet, for the people
 * who may open it: anyone else goes to their own first page.
 */
export async function readNewOrder(slug: string): Promise<NewOrderProps> {
  const { membership } = await requireTab(slug, "new-order");
  const { tenant } = membership;
  const [locations, products, settings] = await Promise.all([
    getPriceCheckLocations(tenant.id),
    getPriceCheckProducts(tenant.id),
    readShopOrderSettings(tenant.id),
  ]);
  return {
    slug,
    currency: tenant.currency,
    locations,
    products: products.map((p) => ({ id: p.id, name: p.name, type: p.type })),
    timeStepMinutes: settings.timeStepMinutes,
    holdMinutes: settings.holdMinutes,
    nowIso: new Date().toISOString(),
    mayChangePrice: mayChangePrice(membership.role, settings.staffCanChangePrice),
    overbooks: settings.overbooks,
  };
}
