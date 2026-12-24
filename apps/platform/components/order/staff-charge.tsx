"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { RefusalAnswer, RefusalContext } from "@/lib/order-refusals";
import type { ChargeView } from "@/lib/order-view";
import { stillListed, type ChargeBike, type TypedCharge } from "@/lib/staff-charges";
import { Plate } from "./bits";
import { ChargeFields, TextBox, useChargeFields } from "./charge-fields";
import { useChargeWords } from "./charge-words";
import { Footer } from "./dialog-bits";
import { useOrderFormat } from "./format";
import { RefusalMessage } from "./refusal";
import { OrderSheet } from "./sheet";

/** Does the sheet show this refusal itself, and stay open with what was typed? */
type Kept = (refusal: RefusalAnswer) => { stays: boolean };

type Common = {
  currency: string;
  timeZone: string;
  pending: boolean;
  onClose: () => void;
};

/**
 * A refusal the sheet shows itself, for as long as it is open. Closed while
 * it was sending: the page shows it instead.
 */
function useKeptRefusal() {
  const [refusal, setRefusal] = useState<RefusalAnswer | null>(null);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const kept: Kept = (answer) => {
    if (shown.current) setRefusal(answer);
    return { stays: shown.current };
  };
  return { refusal, clear: () => setRefusal(null), kept };
}

function Refused({
  refusal,
  action,
  currency,
  timeZone,
}: {
  refusal: RefusalAnswer | null;
  action: RefusalContext["action"];
} & Pick<Common, "currency" | "timeZone">) {
  return refusal ? (
    <RefusalMessage refusal={refusal} action={action} currency={currency} timeZone={timeZone} />
  ) : null;
}

/**
 * "Add a charge" (extra charges, 20270101002950): which vehicle, what for,
 * the amount and a note. The amount is typed, there is no price list. Only
 * the button saves; Enter in a box doesn't.
 */
export function AddChargeDialog({
  open,
  ...rest
}: Common & {
  open: boolean;
  bikes: ChargeBike[];
  /** One was sent from a sheet closed before its answer was lost. */
  lost: boolean;
  onConfirm: (typed: TypedCharge, kept: Kept) => void;
}) {
  const t = useTranslations("StaffCharges");
  return (
    <OrderSheet open={open} onClose={rest.onClose} title={t("add")}>
      {open && <AddChargeForm {...rest} />}
    </OrderSheet>
  );
}

const LOST: RefusalAnswer = { ok: false, reason: "no_answer" };

export function AddChargeForm({
  bikes,
  lost,
  currency,
  timeZone,
  pending,
  onClose,
  onConfirm,
}: Common & {
  bikes: ChargeBike[];
  lost: boolean;
  onConfirm: (typed: TypedCharge, kept: Kept) => void;
}) {
  const t = useTranslations("StaffCharges");
  const fields = useChargeFields(currency);
  const { refusal, clear, kept } = useKeptRefusal();
  // The page may read the order again behind the sheet: one vehicle chosen
  // stays chosen, and the only one is chosen from the start.
  const [picked, setPicked] = useState(bikes.length === 1 ? bikes[0].unitId : null);
  const typed = fields.typed(stillListed(bikes, picked));
  return (
    <form
      data-testid="add-charge"
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => e.preventDefault()}
    >
      {lost && !refusal && (
        <RefusalMessage
          refusal={LOST}
          action="add_charge"
          closed
          quiet
          currency={currency}
          timeZone={timeZone}
        />
      )}
      <fieldset>
        <legend className="mb-1 font-medium">{t("vehicle")}</legend>
        {bikes.map((b) => (
          <label key={b.unitId} className="flex min-h-11 items-center gap-2 py-1">
            <input
              type="radio"
              name="charge-vehicle"
              value={b.unitId}
              checked={picked === b.unitId}
              onChange={() => setPicked(b.unitId)}
            />
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-1.5">
                {b.name}
                {b.plate ? (
                  <Plate>{b.plate}</Plate>
                ) : (
                  b.line !== undefined && (
                    <span className="text-muted-foreground">{t("noPlate", { n: b.line })}</span>
                  )
                )}
              </span>
              <BikeDates bike={b} currency={currency} timeZone={timeZone} />
            </span>
          </label>
        ))}
      </fieldset>
      <ChargeFields fields={fields} currency={currency} />
      <p className="text-muted-foreground">{t("explain")}</p>
      <Refused refusal={refusal} action="add_charge" currency={currency} timeZone={timeZone} />
      <Footer
        confirm={t("confirm")}
        pending={pending}
        disabled={!typed}
        onClose={onClose}
        onConfirm={() => {
          if (!typed) return;
          clear();
          onConfirm(typed, kept);
        }}
      />
    </form>
  );
}

function BikeDates({
  bike: b,
  currency,
  timeZone,
}: { bike: ChargeBike } & Pick<Common, "currency" | "timeZone">) {
  const t = useTranslations("StaffCharges");
  const f = useOrderFormat(currency, timeZone);
  if (!b.from) return null;
  return (
    <span className="block text-xs text-muted-foreground tabular-nums">
      {b.to === null
        ? t("outSince", { from: f.short(b.from) })
        : t("wasOut", { from: f.short(b.from), to: f.short(b.to) })}
    </span>
  );
}

/** "Remove this charge", with a reason. It stays on the order, as removed. */
export function RemoveChargeDialog({
  charge,
  ...rest
}: Common & {
  charge: ChargeView | null;
  onConfirm: (chargeId: string, why: string, kept: Kept) => void;
}) {
  const t = useTranslations("StaffCharges");
  return (
    <OrderSheet open={charge !== null} onClose={rest.onClose} title={t("remove")}>
      {charge && <RemoveChargeForm key={charge.id} charge={charge} {...rest} />}
    </OrderSheet>
  );
}

export function RemoveChargeForm({
  charge,
  currency,
  timeZone,
  pending,
  onClose,
  onConfirm,
}: Common & {
  charge: ChargeView;
  onConfirm: (chargeId: string, why: string, kept: Kept) => void;
}) {
  const t = useTranslations("StaffCharges");
  const f = useOrderFormat(currency, timeZone);
  const words = useChargeWords(f);
  const [why, setWhy] = useState("");
  const { refusal, clear, kept } = useKeptRefusal();
  const typed = why.trim();
  return (
    <form
      data-testid="remove-charge"
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => e.preventDefault()}
    >
      <p className="font-medium">
        {words.name(charge)} · {f.money(charge.total)}
      </p>
      <p className="text-muted-foreground">{t("removeExplain")}</p>
      <TextBox id="remove-why" label={t("removeWhy")} value={why} onChange={setWhy} required />
      <Refused refusal={refusal} action="void_charge" currency={currency} timeZone={timeZone} />
      <Footer
        confirm={t("removeConfirm")}
        destructive
        pending={pending}
        disabled={!typed}
        onClose={onClose}
        onConfirm={() => {
          if (!typed) return;
          clear();
          onConfirm(charge.id, typed, kept);
        }}
      />
    </form>
  );
}
