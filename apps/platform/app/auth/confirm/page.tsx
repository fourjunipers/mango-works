import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { emailLinkFields } from "@mango/db/auth/email-link";
import { Button } from "@/components/ui/button";
import { finishEmailLink } from "./actions";

export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * Emailed sign-in links land here, all of them. The page reads and writes
 * nothing: only its button uses the link, so a mail scanner or a preview that
 * opens it does no harm. A plain form, so it works with scripts off. Its
 * headers: lib/security-headers.ts.
 */
export default async function ConfirmPage({
  searchParams,
}: PageProps<"/auth/confirm">) {
  const [query, t] = await Promise.all([
    searchParams,
    getTranslations("Login"),
  ]);
  return (
    <main className="mx-auto flex min-h-svh w-full max-w-sm flex-col justify-center gap-6 px-4 py-10">
      <div className="space-y-2">
        {/* eslint-disable-next-line @next/next/no-img-element -- static PWA icon */}
        <img src="/icons/icon-192.png" alt="" width={48} height={48} />
        <h1 className="text-2xl font-semibold">{t("confirmTitle")}</h1>
        <p className="text-muted-foreground">{t("confirmIntro")}</p>
      </div>
      <form action={finishEmailLink}>
        {emailLinkFields(query, ["next", "again"]).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <Button type="submit" className="h-11 w-full">
          {t("confirmButton")}
        </Button>
      </form>
    </main>
  );
}
