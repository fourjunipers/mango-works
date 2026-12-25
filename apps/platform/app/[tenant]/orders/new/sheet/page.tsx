import type { Metadata } from "next";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { parseTabBar, tabBarCookie } from "@/lib/preferences";
import { NewOrderSheet } from "../../../new-order/new-order-sheet";
import { readNewOrder } from "../../../new-order/read-new-order";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("NewOrderForm");
  return { title: t("title") };
}

/**
 * New order on the order page's sheet (one-order-page.md, K1), for the same
 * people as New order. No menu leads here until it takes New order's place.
 */
export default async function NewOrderSheetPage({
  params,
}: PageProps<"/[tenant]/orders/new/sheet">) {
  const { tenant: slug } = await params;
  const [start, cookieStore] = await Promise.all([readNewOrder(slug), cookies()]);
  return <NewOrderSheet {...start} tabBar={parseTabBar(cookieStore.get(tabBarCookie)?.value)} />;
}
