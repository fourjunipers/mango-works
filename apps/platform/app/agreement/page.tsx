import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { LINK_PATH, READ_PATH } from "@/lib/agreement/link";
import { agreementLinkConfig, keptLink, showLink } from "@/lib/agreement/link-data";
import { LinkKeeper } from "./link-keeper";

/** Never made at build time: the setting and the cookie are asked on each visit. */
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  if (!agreementLinkConfig()) notFound();
  return { title: (await getTranslations("AgreementLink"))("title") };
}

/**
 * Where the link lies that staff share: /agreement#<secret>. The browser
 * keeps the secret in a cookie (./link-keeper.tsx) and the server reads it
 * from there. A chat's link preview never gets the part after the #, so it
 * sees a title and no shop. Looking ends nothing.
 */
export default async function OpenAgreementPage() {
  if (!agreementLinkConfig()) notFound();
  const t = await getTranslations("AgreementLink");
  const secret = await keptLink();
  return (
    <main className="mx-auto flex min-h-svh w-full max-w-sm flex-col justify-center gap-6 px-4 py-10">
      <noscript>
        <p className="rounded-md border border-destructive/40 p-3 text-sm">{t("turnOnJavaScript")}</p>
      </noscript>
      <LinkKeeper hasLink={secret !== null}>{secret && <Standing secret={secret} />}</LinkKeeper>
    </main>
  );
}

async function Standing({ secret }: { secret: string }) {
  const t = await getTranslations("AgreementLink");
  const link = await showLink(secret);
  if (link.state === "open")
    return (
      <div data-testid="agreement-link" data-state="open" className="space-y-6 text-center">
        <h1 className="text-2xl font-semibold wrap-anywhere">{link.offer.order.shop.name}</h1>
        {/* A full page load, so that leaving the filled page asks first. */}
        <a
          href={READ_PATH}
          className="flex min-h-14 items-center justify-center rounded-lg bg-primary px-4 text-lg font-medium text-primary-foreground"
        >
          {t("open")}
        </a>
      </div>
    );
  return (
    <div data-testid="agreement-link" data-state={link.state} role="status" className="space-y-3 text-center">
      <h1 className="text-2xl font-semibold text-balance">
        {t(link.state === "signed" ? "signed" : link.state === "over" ? "over" : link.state === "try_later" ? "tryLater" : "unread")}
      </h1>
      {link.state === "over" && <p>{t("askShop")}</p>}
      {link.state === "failed" && (
        <a href={LINK_PATH} className="inline-flex min-h-11 items-center font-medium underline">
          {t("tryAgain")}
        </a>
      )}
    </div>
  );
}
