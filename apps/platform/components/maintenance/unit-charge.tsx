"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ChargeFields, useChargeFields } from "@/components/order/charge-fields";
import { Footer } from "@/components/order/dialog-bits";
import { useOrderFormat } from "@/components/order/format";
import { RefusalMessage } from "@/components/order/refusal";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import { oneAtATime } from "@/lib/one-at-a-time";
import type { ActionResult } from "@/lib/order-calls";
import type { RefusalAnswer } from "@/lib/order-refusals";
import { saveUnitCharge, type TypedCharge, type UnitChargeTarget } from "@/lib/staff-charges";

type Props = {
  currency: string;
  timeZone: string;
  unitId: string;
  /** readUnitChargeTarget() for this vehicle. */
  load: () => Promise<UnitChargeTarget>;
  /** addUnitCharge(), with the hand-over the sheet showed. */
  save: (typed: TypedCharge, handoverId: string) => Promise<ActionResult>;
  onClose: () => void;
};

/**
 * The mechanic's sheet for an extra charge, opened from a vehicle's card in
 * Maintenance: whether the vehicle is out or came back, and since when; what
 * for, how much and a note; then only "Saved". No order, no customer and no
 * sum is shown. When the vehicle changed hands meanwhile nothing is saved:
 * the sheet shows the new hand-over, keeps what was typed, and waits for
 * another press.
 */
export function UnitChargeDialog({
  open,
  ...rest
}: Omit<Props, "unitId"> & { open: { unitId: string } | null }) {
  const t = useTranslations("StaffCharges");
  return (
    <OrderSheet open={open !== null} onClose={rest.onClose} title={t("add")}>
      {open && <UnitChargeSheet key={open.unitId} unitId={open.unitId} {...rest} />}
    </OrderSheet>
  );
}

/** The read's answer when none came: told from a lost save by the sheet itself. */
const NOT_READ: UnitChargeTarget = { ok: false, reason: "no_answer" };

function UnitChargeSheet({ currency, timeZone, unitId, load, save, onClose }: Props) {
  const fields = useChargeFields(currency);
  const [target, setTarget] = useState<UnitChargeTarget | null>(null);
  const [refusal, setRefusal] = useState<RefusalAnswer | null>(null);
  const [sending, setSending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [gate] = useState(oneAtATime);
  // The newest `load`, so that a parent drawn again never starts another read.
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  const read = useCallback(() => answered(() => latest.current(), NOT_READ, 15_000), []);
  useEffect(() => {
    let here = true;
    void read().then((got) => here && setTarget(got));
    return () => {
      here = false;
    };
  }, [read]);
  const typed = target?.ok ? fields.typed(unitId) : null;
  return (
    <UnitChargeView
      currency={currency}
      timeZone={timeZone}
      target={target}
      refusal={refusal}
      saved={saved}
      sending={sending}
      ready={typed !== null}
      fields={fields}
      onAgain={() => {
        setTarget(null);
        void read().then(setTarget);
      }}
      onClose={onClose}
      onSave={() => {
        if (!typed || !target?.ok || !gate.take()) return;
        const { handover_id } = target;
        setRefusal(null);
        setSending(true);
        void saveUnitCharge<ActionResult>(
          () => answered(() => save(typed, handover_id), NO_ANSWER),
          read,
        ).then(({ answer, target: now }) => {
          gate.release();
          setSending(false);
          if (now) setTarget(now);
          if (answer.ok) setSaved(true);
          else setRefusal(answer.refusal);
        });
      }}
    />
  );
}

/** The sheet as it stands: drawn from what it is given, for its tests too. */
export function UnitChargeView({
  currency,
  timeZone,
  target,
  refusal,
  saved,
  sending,
  ready,
  fields,
  onAgain,
  onClose,
  onSave,
}: {
  currency: string;
  timeZone: string;
  /** Null: still being read. */
  target: UnitChargeTarget | null;
  refusal: RefusalAnswer | null;
  saved: boolean;
  sending: boolean;
  /** Everything needed is typed. */
  ready: boolean;
  fields: ReturnType<typeof useChargeFields>;
  onAgain: () => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const t = useTranslations("StaffCharges");
  const tCommon = useTranslations("Common");
  const f = useOrderFormat(currency, timeZone);
  if (saved)
    return (
      <div className="flex flex-col gap-4">
        <p role="status" data-testid="unit-charge-saved" className="text-lg font-semibold text-leaf">
          {t("unit.saved")}
        </p>
        <Button type="button" className="h-11" onClick={onClose}>
          {tCommon("close")}
        </Button>
      </div>
    );
  // Said in its own words: nothing was sent, so nothing "may have been saved".
  const notRead =
    target?.ok === false && ["no_answer", "server_error", "try_again"].includes(target.reason);
  // Changed hands, and nobody can be charged now: the line under it says all.
  const said =
    refusal?.reason === "handover_changed" && target?.ok === false && !notRead ? null : refusal;
  return (
    <form
      data-testid="unit-charge"
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => e.preventDefault()}
    >
      {said && (
        <RefusalMessage
          refusal={said}
          action="unit_charge"
          currency={currency}
          timeZone={timeZone}
        />
      )}
      {target === null ? (
        <p role="status" className="text-muted-foreground">
          {t("unit.reading")}
        </p>
      ) : target.ok ? (
        <p data-testid="unit-charge-target" data-state={target.state} className="text-base font-semibold">
          {t(target.state === "out" ? "unit.out" : "unit.returned", { time: f.short(target.since) })}
        </p>
      ) : notRead ? (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="text-destructive">{t("unit.notRead")}</p>
          <Button type="button" variant="outline" className="h-11" onClick={onAgain}>
            {t("unit.again")}
          </Button>
        </div>
      ) : (
        <RefusalMessage
          refusal={target}
          action="unit_charge"
          currency={currency}
          timeZone={timeZone}
          quiet={said !== null}
        />
      )}
      {/* What was typed stays on screen whatever the hand-over became. */}
      <ChargeFields fields={fields} currency={currency} />
      <Footer
        confirm={t("confirm")}
        pending={sending}
        disabled={!ready}
        onClose={onClose}
        onConfirm={onSave}
      />
    </form>
  );
}
