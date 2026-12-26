import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ShopMail } from "@/lib/order-mail";

/** At the top of the Dashboard, for owner and manager: the shop's own address sent an email back. */
export function ShopMailReturned({ slug, mail }: { slug: string; mail: ShopMail | null }) {
  const t = useTranslations("OrderMail");
  if (!mail) return null;
  return (
    <p role="alert" data-testid="shop-mail-returned" className="mb-4 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm wrap-anywhere text-destructive">
      {t(`shop.${mail.why}`, { email: mail.to.join(", ") })}{" "}
      <Link href={`/${slug}/locations`} className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">
        {t("shop.change")}
      </Link>
    </p>
  );
}
