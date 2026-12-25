import { useTranslations } from "next-intl";
import { RecordFiles } from "@/components/files/record-files";
import { OrderCard } from "@/components/order/bits";
import type { ShownNumber } from "@/lib/files/customer-number";
import type { CustomerPhotos } from "@/lib/files/customer-photos";

/**
 * The customer's documents, one block of their page: the passport number
 * and the photos. The page draws it only while file storage is on.
 */
export function DocumentsCard({
  slug,
  customerId,
  number,
  photos,
}: {
  slug: string;
  customerId: string;
  number: ShownNumber | "failed";
  photos: CustomerPhotos | "failed";
}) {
  const t = useTranslations("Customers");
  const tP = useTranslations("Files.photos");
  const wrong = "text-sm text-destructive";
  return (
    <OrderCard title={tP("title")}>
      <dl className="mb-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 border-b pb-3 text-sm">
        <dt className="text-muted-foreground">{t("field.passport_number")}</dt>
        <dd className="break-words" data-testid="passport-number">
          {number === "failed" ? (
            <span className={wrong}>{t("number.failed")}</span>
          ) : number.unreadable ? (
            <span className={wrong}>{t("number.unreadable")}</span>
          ) : (
            (number.number ?? <span className="text-muted-foreground">{t("form.notSet")}</span>)
          )}
        </dd>
      </dl>
      {photos === "failed" ? (
        <p role="alert" className={wrong}>
          {tP("listFailed")}
        </p>
      ) : (
        <RecordFiles
          slug={slug}
          recordKind="customer"
          recordId={customerId}
          files={photos.files}
          connected={photos.connected}
          mayConnect={photos.mayConnect}
        />
      )}
    </OrderCard>
  );
}
