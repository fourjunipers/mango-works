import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("PayBack");
  return { title: t("title"), robots: { index: false } };
}

/**
 * Where a card page sends the customer: `?held` when the card was given,
 * anything else when they left it. Two fixed sentences. It is open to
 * everybody, so it reads nothing, and shows nothing of what stands in the
 * address: whoever types one learns nothing here, and it proves nothing.
 */
export default async function PayBackPage({ searchParams }: PageProps<"/pay/back">) {
  const t = await getTranslations("PayBack");
  const how = "held" in (await searchParams) ? "held" : "stopped";
  return (
    <main className="mx-auto flex min-h-[60svh] w-full max-w-md flex-col justify-center gap-4 px-4 py-10">
      <h1 className="text-2xl font-semibold">{t(`${how}.title`)}</h1>
      <p className="text-lg">{t(`${how}.body`)}</p>
    </main>
  );
}
