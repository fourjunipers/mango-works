import type { Metadata } from "next";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { requireTab } from "@/lib/access";
import { readShopOrderSettings } from "@/lib/order-data";
import { readOrderPage } from "@/lib/order-page-data";
import { parseTabBar, tabBarCookie } from "@/lib/preferences";
import { OrderRefused } from "../order-refused";
import { OrderSheetClient } from "./order-sheet-client";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OrderActions.page");
  return { title: t("title") };
}

/**
 * The new order page (one-order-page.md, piece J5), at an address of its own
 * until it takes the place of today's (J6). Nothing links here. The same
 * people, the same read and the same windows as orders/[id].
 */
export default async function OrderSheetPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/orders/[id]/sheet">) {
  const { tenant: slug, id } = await params;
  const { membership } = await requireTab(slug, "orders");
  const [page, settings, cookieStore] = await Promise.all([
    readOrderPage(slug, membership, id),
    readShopOrderSettings(membership.tenant.id),
    cookies(),
  ]);
  if (!page.ok) return <OrderRefused slug={slug} reason={page.reason} />;
  return (
    <OrderSheetClient
      {...page.props}
      justReserved={(await searchParams).reserved === "1"}
      holdMinutes={settings.holdMinutes}
      tabBar={parseTabBar(cookieStore.get(tabBarCookie)?.value)}
    />
  );
}
