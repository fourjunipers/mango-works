import Link from "next/link";
import { Printer } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { buttonVariants } from "@/components/ui/button";
import { qrSvg, siteOrigin, stickerUrl } from "@/lib/qr";
import { cn } from "@/lib/utils";

/**
 * A vehicle's QR sticker on its page: the code, which is a link to the same
 * address a phone camera opens, and Print. With no address to print
 * (siteOrigin), the message alone.
 */
export async function UnitSticker({
  token,
  printHref,
}: {
  token: string;
  printHref: string;
}) {
  const [t, origin] = await Promise.all([
    getTranslations("Fleet.sticker"),
    siteOrigin(),
  ]);
  if (!origin)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("noAddress")}
      </p>
    );
  const url = stickerUrl(origin, token);
  const svg = await qrSvg(url);
  return (
    <>
      <a
        href={url}
        aria-label={t("title")}
        className="mx-auto block w-44 rounded-md border bg-white p-2"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      <Link
        href={printHref}
        className={cn(
          buttonVariants({ variant: "outline" }),
          "mt-4 h-11 w-full",
        )}
      >
        <Printer aria-hidden />
        {t("print")}
      </Link>
    </>
  );
}
