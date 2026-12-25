"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { customerPhotos } from "@/app/[tenant]/customers/actions";
import { RecordFiles } from "@/components/files/record-files";
import { answered } from "@/lib/no-answer";

/**
 * A customer just added on an order: the photo field of their own page.
 * The list is asked for here, because the order's page has none; the order
 * itself is never read again for a photo.
 */
export function NewCustomerPhotos({ slug, customerId }: { slug: string; customerId: string }) {
  const t = useTranslations("Files.photos");
  const [shown, setShown] = useState<Awaited<ReturnType<typeof customerPhotos>>>(null);
  const read = useCallback(
    () =>
      void answered(() => customerPhotos(slug, customerId), "failed" as const).then((next) =>
        // A list on screen stays when it can't be read again.
        setShown((now) => (next === "failed" && now ? now : next)),
      ),
    [slug, customerId],
  );
  useEffect(read, [read]);
  if (!shown) return null;
  return (
    <section aria-label={t("title")} className="mt-3 space-y-3 border-t pt-3">
      <h3 className="text-sm font-semibold">{t("title")}</h3>
      {shown === "failed" ? (
        <p role="alert" className="text-sm text-destructive">
          {t("listFailed")}
        </p>
      ) : (
        <RecordFiles
          slug={slug}
          recordKind="customer"
          recordId={customerId}
          files={shown.files}
          connected={shown.connected}
          mayConnect={shown.mayConnect}
          onChanged={read}
        />
      )}
    </section>
  );
}
