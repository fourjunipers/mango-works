import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { requireTab } from "@/lib/access";
import { readOrderPage } from "@/lib/order-page-data";
import { OrderPageClient } from "./order-page-client";
import { OrderRefused } from "./order-refused";

export async function generateMetadata({
  params,
}: PageProps<"/[tenant]/orders/[id]">): Promise<Metadata> {
  const t = await getTranslations("OrderActions.page");
  await params;
  return { title: t("title") };
}

/**
 * The order page (Phase 3 stage 9; docs/phase-3-plan.md §9, §9.1, §9.2):
 * stage 7's order_view through orderViewFrom(), laid out by PR 91's
 * components, with every action through the order functions. Owners,
 * managers and staff; the database answers anyone else not_allowed, which
 * the page says in words.
 */
export default async function OrderPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/orders/[id]">) {
  const { tenant: slug, id } = await params;
  const { membership } = await requireTab(slug, "orders");
  const page = await readOrderPage(slug, membership, id);
  if (!page.ok) return <OrderRefused slug={slug} reason={page.reason} />;
  return (
    <OrderPageClient {...page.props} justReserved={(await searchParams).reserved === "1"} />
  );
}
