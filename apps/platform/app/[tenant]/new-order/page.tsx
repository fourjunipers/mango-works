import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { NewOrderForm } from "./new-order-form";
import { readNewOrder } from "./read-new-order";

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
  return <NewOrderForm {...await readNewOrder(slug)} />;
}
