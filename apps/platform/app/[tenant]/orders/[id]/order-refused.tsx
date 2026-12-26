import { getTranslations } from "next-intl/server";
import { BackLink } from "@/components/back-link";

/** An order that isn't there, or isn't this person's to see. */
export async function OrderRefused({ slug, reason }: { slug: string; reason: string }) {
  const t = await getTranslations("OrderActions.page");
  return (
    <>
      <BackLink href={`/${slug}/orders`} label={t("back")} />
      <p
        role="alert"
        data-testid="order-refused"
        className="mt-4 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
      >
        {reason === "not_allowed" ? t("notAllowed") : t("notFound")}
      </p>
    </>
  );
}
