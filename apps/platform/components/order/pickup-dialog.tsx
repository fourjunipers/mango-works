"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { handoverSetup } from "@/app/[tenant]/orders/[id]/handover-actions";
import { asksAboutReadings, type SentCheck } from "@/lib/handover-checks";
import type { RefusalAnswer } from "@/lib/order-refusals";
import type { OrderView } from "@/lib/order-view";
import { pickupStays } from "@/lib/pickup-refusal";
import type { Renewal } from "@/lib/renewals";
import { takeSumOf, toPayNow } from "@/lib/take-money";
import { useHandoverChecks } from "./handover-check-fields";
import { PickUpForm } from "./pickup-form";
import { RefusalMessage } from "./refusal";
import { OrderSheet } from "./sheet";

/** Does the dialog show this refusal itself, and stay open? */
export type Kept = (refusal: RefusalAnswer) => { stays: boolean };

type PickUpDialogProps = {
  open: { rentalId: string | null } | null;
  order: OrderView;
  renewals: Renewal[];
  now: Date;
  pending: boolean;
  agreement: ReactNode;
  loadChecks: (rentalId: string | null) => ReturnType<typeof handoverSetup>;
  onClose: () => void;
  onConfirm: (
    rentalIds: string[] | null,
    checks: SentCheck[] | null,
    kept: Kept,
  ) => void;
  /** Opens the payment window over the form. */
  onTakePayment?: () => void;
};

export function PickUpDialog(props: PickUpDialogProps) {
  const t = useTranslations("OrderActions.pickUp");
  const { open, onClose } = props;
  return (
    <OrderSheet open={open !== null} onClose={onClose} title={t("title")}>
      {open && <PickUpBody {...props} rentalId={open.rentalId} />}
    </OrderSheet>
  );
}

/** Drawn only while the sheet is open: the readings start fresh each time. */
function PickUpBody({
  rentalId,
  order,
  loadChecks,
  onConfirm,
  ...form
}: PickUpDialogProps & { rentalId: string | null }) {
  const checks = useHandoverChecks(() => loadChecks(rentalId));
  const [again, setAgain] = useState<RefusalAnswer | null>(null);
  // Closed while it was sending: the refusal shows on the page instead.
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return (
    <>
      <PickUpForm
        {...form}
        rentalId={rentalId}
        order={order}
        checks={checks}
        toPay={toPayNow(takeSumOf(order, form.now, true))}
        onConfirm={(rentalIds, sent) => {
          setAgain(null);
          onConfirm(rentalIds, sent, (refusal) => {
            const stays = pickupStays(refusal.reason, open.current);
            if (stays) {
              checks.refused(refusal);
              if (!asksAboutReadings(refusal.reason)) setAgain(refusal);
            }
            return { stays };
          });
        }}
      />
      {again && (
        <RefusalMessage
          className="mt-3 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
          refusal={again}
          currency={order.currency}
          timeZone={order.timeZone}
        />
      )}
    </>
  );
}
