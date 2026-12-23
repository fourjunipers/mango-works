"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { archiveCustomer } from "@/app/[tenant]/customers/actions";
import { Button } from "@/components/ui/button";
import type { CustomerRefusal } from "@/lib/customers";
import { answered } from "@/lib/no-answer";
import { CustomerRefusalMessage } from "./refusal";

/**
 * Archives the customer, or brings one back. Nothing is deleted. The delete
 * page offers it too, in its own words, and goes to the profile afterwards.
 */
export function ArchiveButton({
  slug,
  customerId,
  updatedAt,
  archived,
  label,
  disabled = false,
  onDone,
}: {
  slug: string;
  customerId: string;
  updatedAt: string;
  archived: boolean;
  label?: string;
  disabled?: boolean;
  onDone?: () => void;
}) {
  const t = useTranslations("Customers");
  const router = useRouter();
  const [refusal, setRefusal] = useState<CustomerRefusal | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        className="h-11"
        disabled={disabled || pending}
        onClick={() => {
          setRefusal(null);
          start(async () => {
            const answer = await answered(
              () => archiveCustomer(slug, customerId, !archived, updatedAt),
              { ok: false, reason: "no_answer" } as CustomerRefusal,
            );
            if (!answer.ok) setRefusal(answer);
            else if (onDone) onDone();
            else router.refresh();
          });
        }}
      >
        {label ?? t(archived ? "profile.unarchive" : "profile.archive")}
      </Button>
      {refusal && (
        <CustomerRefusalMessage
          refusal={refusal}
          slug={slug}
          onReload={() => {
            setRefusal(null);
            start(() => router.refresh());
          }}
        />
      )}
    </div>
  );
}
