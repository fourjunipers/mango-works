import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { paymentEngine } from "@/lib/payments/engine";
import { backFromLink, LINK_PATH, readLink } from "@/lib/payments/link";
import { payingVisitor } from "@/lib/payments/visitor";
import { Face, problemIn } from "../face";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("PayLink");
  // No shop and no amount: a chat shows the title to whoever is in it.
  return { title: { absolute: t("title") }, description: null, manifest: null, robots: { index: false, follow: false } };
}

/**
 * A payment link, opened. It reads and opens nothing: a chat app opens every
 * address it is sent, before anybody pressed it. Only while the bank is at it
 * is the provider asked again.
 */
export default async function PayLinkPage({ params, searchParams }: PageProps<"/pay/link/[secret]">) {
  const engine = paymentEngine();
  if (!engine) notFound();
  const { secret } = await params;
  let face = await readLink(engine, secret, await payingVisitor(engine.config));
  if (face?.state === "checking") face = await backFromLink(engine, secret, null);
  return <Face face={face} secret={secret} problem={problemIn(await searchParams)} here={`${LINK_PATH}/${secret}`} />;
}
