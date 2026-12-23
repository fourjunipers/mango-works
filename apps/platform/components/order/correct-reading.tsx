"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import {
  asksAboutReadings,
  changesTheRecord,
  checksReady,
  checksToSend,
  staysOpen,
  type HandoverSetup,
  type SentCheck,
} from "@/lib/handover-checks";
import type { RefusalAnswer } from "@/lib/order-refusals";
import { Footer } from "./dialog-bits";
import type { Correcting } from "./handover-block";
import { HandoverCheckFields, useHandoverChecks } from "./handover-check-fields";
import { RefusalMessage } from "./refusal";
import { OrderSheet } from "./sheet";

type Props = {
  open: Correcting | null;
  /** When the record was taken: a later reading of the vehicle asks nothing. */
  at: string | null;
  currency: string;
  timeZone: string;
  pending: boolean;
  load: (inspectionId: string) => Promise<HandoverSetup | null>;
  onClose: () => void;
  /** `kept`: does the dialog show this refusal itself, and stay open? */
  onConfirm: (
    inspectionId: string,
    check: SentCheck,
    kept: (refusal: RefusalAnswer) => { stays: boolean },
  ) => void;
};

/**
 * "Correct reading" (check-out PR 3): an owner or a manager puts right what
 * was typed at one hand-over. The fields are the pickup's and the return's
 * own, filled with what the record says; the wrong reading stays in the
 * vehicle's odometer log. No price is touched.
 */
export function CorrectReadingDialog(props: Props) {
  const t = useTranslations("HandoverChecks");
  const { open, onClose } = props;
  return (
    <OrderSheet open={open !== null} onClose={onClose} title={t("correct")}>
      {open && <Body key={open.inspectionId} {...props} open={open} />}
    </OrderSheet>
  );
}

function Body({
  open: { inspectionId, kind },
  at,
  currency,
  timeZone,
  pending,
  load,
  onClose,
  onConfirm,
}: Props & { open: Correcting }) {
  const t = useTranslations("HandoverChecks");
  const checks = useHandoverChecks(() => load(inspectionId));
  const [again, setAgain] = useState<RefusalAnswer | null>(null);
  // Closed while it was sending: the refusal shows on the page instead.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const { state } = checks;
  const takenAt = at === null ? null : new Date(at);
  const gone = state.phase === "ready" && state.setup?.vehicles.length === 0;
  const sent = checksToSend(state, takenAt)?.[0];
  return (
    <form
      data-testid="correct-dialog"
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (!sent) return;
        setAgain(null);
        onConfirm(inspectionId, sent, (refusal) => {
          const stays = shown.current && staysOpen(refusal.reason);
          if (stays) {
            checks.refused(refusal);
            if (!asksAboutReadings(refusal.reason)) setAgain(refusal);
          }
          return { stays };
        });
      }}
    >
      <p className="text-muted-foreground">{t("correctExplain")}</p>
      {gone ? (
        <p role="alert" data-testid="correct-gone" className="text-destructive">
          {t("recordGone")}
        </p>
      ) : (
        <HandoverCheckFields kind={kind} checks={checks} at={takenAt} named compared={false} />
      )}
      {again && (
        <RefusalMessage refusal={again} currency={currency} timeZone={timeZone} />
      )}
      <Footer
        confirm={t("correctSave")}
        pending={pending}
        disabled={!sent || !checksReady(state, takenAt) || !changesTheRecord(state)}
        onClose={onClose}
      />
    </form>
  );
}
