import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { paymentEngine } from "@/lib/payments/engine";
import { backFromLink, isLinkSecret, LINK_BACK } from "@/lib/payments/link";
import { payingVisitor } from "@/lib/payments/visitor";
import { LINK_COOKIE } from "../cookie";
import { Face } from "../face";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("PayLink");
  return { title: { absolute: t("title") }, description: null, manifest: null, robots: { index: false, follow: false } };
}

/**
 * Back from the provider, paid or not: the provider is asked, never the
 * address. In another browser than the one that pressed "Pay" (a bank's app
 * may open one) nobody knows which link it was: one fixed sentence.
 */
export default async function PayLinkBackPage() {
  const engine = paymentEngine();
  if (!engine) notFound();
  const secret = (await cookies()).get(LINK_COOKIE)?.value;
  if (!isLinkSecret(secret)) {
    const t = await getTranslations("PayLink");
    return <p className="text-lg">{t("back")}</p>;
  }
  return <Face face={await backFromLink(engine, secret, await payingVisitor(engine.config))} secret={secret} here={LINK_BACK} />;
}
