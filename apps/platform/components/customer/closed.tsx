import { useTranslations } from "next-intl";
import type { CustomerReason } from "@/lib/customers";

/** Why a Customers page shows no customer, in plain words. */
export function CustomersClosed({ reason }: { reason: CustomerReason }) {
  const t = useTranslations("Customers");
  const words = {
    not_allowed: "notAllowed",
    not_available: "notAvailable",
    not_found: "notFound",
    anonymised: "anonymised",
  } as const;
  return (
    <p
      role="alert"
      data-testid="customers-closed"
      data-reason={reason}
      className="rounded-lg border bg-card p-4 text-sm"
    >
      {t(reason in words ? words[reason as keyof typeof words] : "readFailed")}
    </p>
  );
}
