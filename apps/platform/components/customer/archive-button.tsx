"use client";

import { useState, useTransition, type TransitionStartFunction } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { archiveCustomer } from "@/app/[tenant]/customers/actions";
import { Button } from "@/components/ui/button";
import type { CustomerRefusal } from "@/lib/customers";
import { answered } from "@/lib/no-answer";
import { CustomerRefusalMessage } from "./refusal";

/**
 * Archives the customer, or brings one back. Nothing is deleted. The delete
 * page offers it too, in its own words: it waits while this runs
 * (`transition`), goes to the profile afterwards and has a Reload of its own.
 */
export function ArchiveButton({
  slug,
  customerId,
  updatedAt,
  archived,
  label,
  disabled = false,
  onDone,
  onReload,
  transition,
}: {
  slug: string;
  customerId: string;
  updatedAt: string;
  archived: boolean;
  label?: string;
  disabled?: boolean;
  onDone?: () => void;
  onReload?: () => void;
  /** The page's own useTransition(), when it must know that this is running. */
  transition?: readonly [boolean, TransitionStartFunction];
}) {
  const t = useTranslations("Customers");
  const router = useRouter();
  const [refusal, setRefusal] = useState<CustomerRefusal | null>(null);
  const own = useTransition();
  const [pending, start] = transition ?? own;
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
            if (onReload) onReload();
            else start(() => router.refresh());
          }}
        />
      )}
    </div>
  );
}
