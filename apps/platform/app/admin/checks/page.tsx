import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { onBetterAuth } from "@mango/db/auth/switch";
import { signingKid } from "@mango/db/signer";
import { PageHeader } from "@/components/page";
import { requirePlatformAdmin } from "@/lib/platform-admin";
import { ChecksRunner } from "./checks-runner";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("AdminChecks");
  return { title: t("title") };
}

/** The kid this site signs with, or null; a signer error's text is never shown. */
function kidOrNull(): string | null {
  try {
    return signingKid();
  } catch {
    return null;
  }
}

function switchOn(): boolean {
  try {
    return onBetterAuth();
  } catch {
    return false;
  }
}

/**
 * The Data API checks, for platform admins (neon-move-plan.md, stage 5
 * build outline, row 5.6; §8b.6). The checks that are safe on live
 * (@mango/db/smoke) run inside this app when the button is pressed, so
 * live's key never leaves the site. The page also shows the kid the site
 * signs with (public; a key rotation reads it here, §8b.7), and nothing
 * else of the signer. With the sign-in switch off there is no Neon data
 * path to check: no button.
 */
export default async function ChecksPage() {
  await requirePlatformAdmin("/admin/checks");
  const t = await getTranslations("AdminChecks");
  const kid = kidOrNull();
  const on = switchOn();
  return (
    <NextIntlClientProvider>
      <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8">
        <PageHeader title={t("title")} intro={t("intro")} />
        <p className="text-sm">
          {kid ? t.rich("kid", { kid, code: (c) => <code>{c}</code> }) : t("noKey")}
        </p>
        {on ? (
          <ChecksRunner />
        ) : (
          <p className="rounded-lg border bg-card p-4 text-sm">{t("switchOff")}</p>
        )}
      </main>
    </NextIntlClientProvider>
  );
}
