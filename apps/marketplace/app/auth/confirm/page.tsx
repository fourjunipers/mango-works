import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { emailLinkFields } from "@mango/db/auth/email-link";
import { Button } from "@/components/ui/button";
import { splitLocalePath } from "@/i18n/config";
import { safeNextPath } from "@/lib/auth/redirect";
import { finishEmailLink } from "./actions";

export const metadata: Metadata = { robots: { index: false, follow: false } };

// The whole page in one answer, never a shell that a script fills in later:
// the button must be there with scripts off.
export const instant = false;

/**
 * Emailed sign-in links land here, all of them. The page reads and writes
 * nothing: only its button uses the link, so a mail scanner or a preview that
 * opens it does no harm. A plain form, so it works with scripts off. Its
 * language is that of the page the person goes on to. Its headers:
 * lib/security-headers.ts.
 */
export default async function ConfirmPage({
  searchParams,
}: PageProps<"/auth/confirm">) {
  const query = await searchParams;
  const next = safeNextPath(typeof query.next === "string" ? query.next : null);
  const { locale } = splitLocalePath(next);
  const t = await getTranslations({ locale, namespace: "Login" });
  return (
    <main
      lang={locale}
      className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-4 py-10"
    >
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">{t("confirmTitle")}</h1>
        <p className="text-muted-foreground">{t("confirmIntro")}</p>
      </div>
      <form action={finishEmailLink}>
        {emailLinkFields(query, ["next"]).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <Button type="submit" className="h-11 w-full">
          {t("confirmButton")}
        </Button>
      </form>
    </main>
  );
}
