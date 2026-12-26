"use client";

import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import type { LeftoverChoice } from "@mango/core/rental-period";
import {
  addOptions,
  addProducts,
  assignOptions,
  assignUnit,
  cancelRental,
  changeDates,
  changeLateCharge,
  editReturnTime,
  extendRental,
  previewAdd,
  previewCancelRental,
  previewChangeDates,
  previewCoupon,
  previewChangeLate,
  previewEditReturn,
  previewExtend,
  previewReturn,
  previewReserve,
  previewReturnEarly,
  previewSwap,
  reserveOrHold,
  returnEarly,
  returnRental,
  swapCoupon,
  swapOptions,
  swapRental,
  type AddOption,
  type SentPriceChoice,
} from "@/app/[tenant]/orders/[id]/change-actions";
import { handoverSetup, swapOutSetup } from "@/app/[tenant]/orders/[id]/handover-actions";
import { FocusedAlert } from "@/components/focused-alert";
import { inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  asksAboutReadings,
  checksReady,
  checksToSend,
  swapRefusalFor,
} from "@/lib/handover-checks";
import { oneAtATime } from "@/lib/one-at-a-time";
import type { ShownDraft } from "@/lib/reserve-at-once";
import { seenChanges, type ReserveSeen } from "@/lib/reserve-seen";
import type { ActionResult } from "@/lib/order-calls";
import { isPilotHidden } from "@/lib/pilot-hide";
import type {
  EarlyPreview,
  EditReturnPreview,
  LateChangePreview,
  ExtensionPreview,
  LatePreview,
  PricedAs,
  SpecialPrice,
  SwapPreview,
  SwapUnit,
} from "@/lib/order-changes";
import {
  BACK_DATED_AFTER_MS,
  lateNothingToPay,
  lateOverrideOf,
  noLateChange,
  lateDiscountWordsShown,
  returnLateOverride,
  returnWaiver,
  swapChoicesFor,
  offersPlainPriceAgain,
  offersTaxPriceAgain,
  waitsForTax,
  type LateChange,
  type SwapOption,
} from "@/lib/order-change-rules";
import { datesEditable, type OrderView, type RemoveTarget, type RentalView } from "@/lib/order-view";
import { swapLaterKey, type OrderViewRead } from "@/lib/order-view-read";
import { bikeRows, type OrderBikes } from "@/lib/bike-list";
import {
  confirmOnce,
  isOnlineChannel,
  offersPriceAgain,
  type Overlap,
  type RefusalAnswer,
  type RefusalContext,
} from "@/lib/order-refusals";
import { parseMoney } from "@/lib/money";
import { searchKeys } from "@/lib/list-keys";
import { pressAfter, pressOf, type AddPress } from "@/lib/add-press";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import type { RemovalPreview } from "@/lib/remove-line";
import { cn } from "@/lib/utils";
import { BikeList } from "./bike-list";
import { Plate } from "./bits";
import { CancelRentalView } from "./cancel-rental";
import { DateTimePicker } from "./date-time-picker";
import { useOrderFormat, type OrderFormat } from "./format";
import { DepositSentence } from "./deposit-sentence";
import type { DepositAfter } from "@/lib/deposit-rule";
import { HandoverCheckFields, useHandoverChecks } from "./handover-check-fields";
import { LateDiscountWords } from "./late-discount-words";
import { NextPickup } from "./next-pickup";
import { RefusalMessage } from "./refusal";
import { OrderSheet } from "./sheet";

/**
 * The order page's priced changes (Phase 3 stage 9): Return (with the late
 * charge), Extend, Swap, Return early, Edit return time, Change dates, Add
 * products and the coupon. Each is priced on the server
 * (lib/order-changes.ts, through app/[tenant]/orders/[id]/change-actions.ts)
 * and sent through the order functions; the dialog shows the server's
 * figures and the database's refusal in words. "reserve" and "hold" are a draft's Reserve and Hold, priced
 * again (issue 119); the page opens "reserve" only (no Hold button, Mark
 * 17 Dec 2026).
 */
export type ChangeKind =
  | "return"
  | "extend"
  | "swap"
  | "return_early"
  | "edit_return_time"
  | "change_late_charge"
  | "change_dates"
  | "cancel_rental"
  | "add_products"
  | "coupon"
  | "assign_unit"
  | "reserve"
  | "hold";

export type ChangeOpen = {
  kind: ChangeKind;
  rentalId: string | null;
  /**
   * What a drag on the calendar (stage 11) already chose: the new end
   * (Extend, Change dates) or the vehicle (Change bike, Swap). The dialog
   * starts from it and is otherwise the order page's own.
   */
  initial?: {
    endsAt?: string;
    unitId?: string;
    /** Reserve: what staff saw on the page when they pressed it. */
    shown?: ShownDraft;
    /** Remove: the line as it was pressed. An extra is no rental of the page's, and what was removed leaves it. */
    line?: RemoveTarget;
  };
};

export type ChangeDialogsProps = {
  open: ChangeOpen | null;
  onClose: () => void;
  /** After a change the database took: the page reads the order again. */
  onDone: (sentFrom: ChangeOpen) => void;
  /** A Confirm is on its way, from this dialog. */
  onSent?: (sentFrom: ChangeOpen) => void;
  /** A refusal, or no answer: the page may be old. It reads itself again once the dialog is closed. */
  onRefused?: () => void;
  /** A refusal, or no answer, that came after its dialog was closed. */
  onRefusedClosed?: (
    refused: Refusal & Pick<RefusalContext, "action">,
    sentFrom: ChangeOpen,
  ) => void;
  slug: string;
  order: OrderView;
  read: OrderViewRead;
  timeStepMinutes: number;
  now: Date;
  /** Another call of the page is on its way: Cancel rental waits for it. */
  pending?: boolean;
};

export type Refusal = { refusal: RefusalAnswer; overlap?: Overlap | null };

type Inner = ChangeDialogsProps & {
  rental: RentalView | null;
  f: OrderFormat;
  refusal: Refusal | null;
  setRefusal: (r: Refusal | null) => void;
  /** Runs an action: done → onDone; refused → shown. */
  submit: (run: () => Promise<ActionResult<object>>, after?: (r: Record<string, unknown>) => void) => void;
  busy: boolean;
  /** Add products: a press with no sure answer yet, kept while the window is closed. */
  addPress: AddPress<Chosen> | null;
  setAddPress: (press: AddPress<Chosen> | null) => void;
};

const titleKey: Record<ChangeKind, string> = {
  return: "return.title",
  extend: "extend.title",
  swap: "swap.title",
  return_early: "early.title",
  edit_return_time: "editReturn.title",
  change_late_charge: "changeLate.title",
  change_dates: "dates.title",
  cancel_rental: "cancelRental.title",
  add_products: "add.title",
  coupon: "coupon.title",
  assign_unit: "assign.title",
  reserve: "reserve.title",
  hold: "reserve.holdTitle",
};

/** The dialogs with an odometer in them: they put its refusals in words themselves. */
const asksForReadings: ReadonlySet<ChangeKind> = new Set(["return", "return_early", "swap"]);

export function ChangeDialogs(props: ChangeDialogsProps) {
  const t = useTranslations("OrderChanges");
  const f = useOrderFormat(props.order.currency, props.order.timeZone);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [busy, start] = useTransition();
  const [addPress, setAddPress] = useState<AddPress<Chosen> | null>(null);
  // Two quick taps on a Confirm send it once.
  const [gate] = useState(oneAtATime);
  const kind = props.open?.kind;
  const rental =
    props.order.rentals.find((r) => r.id === props.open?.rentalId) ?? null;
  // A fresh dialog starts with no refusal.
  const key = `${kind}:${props.open?.rentalId ?? ""}`;
  const [shown, setShown] = useState(key);
  if (shown !== key) {
    setShown(key);
    setRefusal(null);
  }
  // The dialog open now, for an answer that comes after its own was closed:
  // none once this is gone too (the calendar draws it only while one is open).
  const openNow = useRef(props.open);
  useEffect(() => {
    openNow.current = props.open;
    return () => {
      openNow.current = null;
    };
  });
  if (!props.open || !kind) return null;
  const sentFrom = props.open;
  const action: RefusalContext["action"] =
    kind === "coupon"
      ? "swap_coupon"
      : kind === "change_dates" || kind === "cancel_rental" || kind === "add_products"
        ? kind
        : undefined;

  const submit: Inner["submit"] = (run, after) => {
    if (!gate.take()) return;
    props.onSent?.(sentFrom);
    start(async () => {
      setRefusal(null);
      const result = await answered(run, NO_ANSWER);
      gate.release();
      if (result.ok) {
        after?.(result as Record<string, unknown>);
        props.onDone(sentFrom);
      } else {
        const refused = { refusal: result.refusal, overlap: result.overlap };
        props.onRefused?.();
        if (openNow.current === sentFrom || !props.onRefusedClosed) setRefusal(refused);
        else props.onRefusedClosed({ ...refused, action }, sentFrom);
      }
    });
  };
  const inner: Inner = { ...props, rental, f, refusal, setRefusal, submit, busy, addPress, setAddPress };
  const title = t(titleKey[kind] as "return.title", {
    name: rental?.productName ?? props.open.initial?.line?.name ?? "",
  });

  return (
    <OrderSheet open onClose={props.onClose} title={title} tall={kind === "assign_unit"}>
      <div data-testid={`change-${kind}`} className="flex flex-col gap-3">
        {rental && (
          <p className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
            <span>{rental.productName}</span>
            {rental.plate && <Plate>{rental.plate}</Plate>}
            {t("rentalDates", {
              from: f.short(rental.pickupAt),
              to: f.short(rental.returnAt),
            })}
          </p>
        )}
        {kind === "return" && rental && <ReturnBody {...inner} rental={rental} />}
        {kind === "extend" && rental && <ExtendBody {...inner} rental={rental} />}
        {kind === "swap" && rental && <SwapBody {...inner} rental={rental} />}
        {kind === "return_early" && rental && <EarlyBody {...inner} rental={rental} />}
        {kind === "edit_return_time" && rental && (
          <EditReturnBody {...inner} rental={rental} />
        )}
        {kind === "change_late_charge" && rental && (
          <ChangeLateBody {...inner} rental={rental} />
        )}
        {kind === "change_dates" && <DatesBody {...inner} />}
        {kind === "cancel_rental" && props.open.rentalId && (
          <CancelRentalBody {...inner} rentalId={props.open.rentalId} />
        )}
        {kind === "add_products" && <AddBody {...inner} />}
        {kind === "coupon" && !isPilotHidden("coupons") && <CouponBody {...inner} />}
        {kind === "assign_unit" && rental && <AssignBody {...inner} rental={rental} />}
        {(kind === "reserve" || kind === "hold") && <ReserveBody {...inner} how={kind} />}
        {refusal && kind !== "assign_unit" && !(asksForReadings.has(kind) && asksAboutReadings(refusal.refusal.reason)) && (
          <RefusalMessage
            refusal={refusal.refusal}
            overlap={refusal.overlap}
            currency={props.order.currency}
            timeZone={props.order.timeZone}
            action={action}
            online={isOnlineChannel(props.order.channel)}
            status={props.order.status}
          />
        )}
      </div>
    </OrderSheet>
  );
}

// ------------------------------------------------------------ shared bits

function Footer({
  label,
  busy,
  disabled,
  onConfirm,
  onBack,
  testId,
}: {
  label: string;
  busy: boolean;
  disabled?: boolean;
  onConfirm: () => void;
  onBack: () => void;
  testId: string;
}) {
  const t = useTranslations("OrderChanges");
  return (
    <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button type="button" variant="outline" className="h-11 sm:h-9" onClick={onBack}>
        {t("back")}
      </Button>
      <Button
        type="button"
        className="h-11 sm:h-9"
        disabled={busy || disabled}
        onClick={onConfirm}
        data-testid={testId}
      >
        {busy ? t("working") : label}
      </Button>
    </div>
  );
}

function Row({
  label,
  value,
  strong,
  testId,
}: {
  label: string;
  value: string;
  strong?: boolean;
  testId?: string;
}) {
  return (
    <div className={cn("flex justify-between gap-3 text-sm", strong && "font-semibold")} data-testid={testId}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function Field({
  label,
  children,
  htmlFor,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={htmlFor} className="text-sm font-medium">
        {label}
      </label>
      {children}
    </div>
  );
}

/**
 * Calls a preview whenever its inputs change. An answer counts only for
 * the inputs it was asked with, so a stale figure is never shown (nor
 * lets a dialog confirm) once something changed.
 */
function usePreview<T>(
  run: (() => Promise<ActionResult<T & object>>) | null,
  deps: unknown[],
): { value: (T & { ok: true }) | null; refusal: Refusal | null } {
  const key = JSON.stringify(deps);
  const [state, setState] = useState<{
    key: string;
    value: (T & { ok: true }) | null;
    refusal: Refusal | null;
  } | null>(null);
  useEffect(() => {
    if (!run) return;
    let live = true;
    answered(run, NO_ANSWER as unknown as ActionResult<T & object>).then((result) => {
      if (!live) return;
      if (result.ok)
        setState({ key, value: result as T & { ok: true }, refusal: null });
      else
        setState({
          key,
          value: null,
          refusal: { refusal: result.refusal, overlap: result.overlap },
        });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, run === null]);
  return run && state?.key === key
    ? { value: state.value, refusal: state.refusal }
    : { value: null, refusal: null };
}

/**
 * Issue 234 R-B: a Swap, Return or Return early confirmed more than 30
 * minutes after its preview was priced is refused stale_price, nothing
 * saved; this button prices it again for now (a new preview, a new P), and
 * staff confirm the new figures themselves. `lost`: offered for a preview
 * of the dialog's own that got no answer (issue 270 item 2, and the plain
 * preview), the same next round.
 */
function PriceAgain({
  p,
  onPriceAgain,
  lost = false,
}: {
  p: Inner;
  onPriceAgain: () => void;
  lost?: boolean;
}) {
  const t = useTranslations("NewOrderForm");
  if (!lost && (!p.refusal || !offersPriceAgain(p.refusal.refusal.reason))) return null;
  return (
    <Button
      type="button"
      variant="outline"
      className="h-11 self-start sm:h-9"
      data-testid="price-again"
      onClick={() => {
        p.setRefusal(null);
        onPriceAgain();
      }}
    >
      {t("priceAgain")}
    </Button>
  );
}

function PreviewRefusal({
  p,
  order,
  action,
}: {
  p: { refusal: Refusal | null };
  order: OrderView;
  /** The action previewed, where its refusals have words of their own (issue 267). */
  action?: RefusalContext["action"];
}) {
  return p.refusal ? (
    <RefusalMessage
      refusal={p.refusal.refusal}
      overlap={p.refusal.overlap}
      currency={order.currency}
      timeZone={order.timeZone}
      action={action}
      status={order.status}
    />
  ) : null;
}

const leftovers: LeftoverChoice[] = ["credit", "refund", "no_charge"];

/** The leftover choices the shop allows and the caller may make (a refund needs staff_can_refund). */
function leftoverChoices(options: LeftoverChoice[], may: { refund: boolean }) {
  return leftovers.filter((l) => options.includes(l) && (l !== "refund" || may.refund));
}

const mayOf = (read: OrderViewRead) =>
  read.ok
    ? read.may
    : {
        change_price: false,
        waive_late_charge: false,
        edit_return_time: false,
        revert: false,
        refund: false,
        write_off_credit: false,
        archive: false,
      };

// ------------------------------------------------------------ return

/**
 * How the vehicle's last part-day was charged, when the order's rules
 * charge late hours by the hour (charge rules CR4): "Late 3 hours at
 * ฿50/hour", or "Late 9 hours, charged as one day (฿300)".
 */
function LateHoursWords({
  hours,
  money,
}: {
  hours: LatePreview["hours"] | undefined;
  money: (minor: number) => string;
}) {
  const t = useTranslations("OrderChanges");
  if (!hours) return null;
  return (
    <p className="text-xs text-muted-foreground" data-testid="late-hours">
      {hours.capped
        ? t("return.lateHoursCapped", { hours: hours.hours, amount: money(hours.dayPrice) })
        : t("return.lateHours", { hours: hours.hours, hourly: money(hours.hourly) })}
    </p>
  );
}

function LateChangeFields({
  id,
  change,
  onChange,
  currency,
  money,
  beforeTax,
  withTax,
}: {
  id: string;
  change: LateChange;
  onChange: (next: LateChange) => void;
  currency: string;
  money: (minor: number) => string;
  /**
   * The shop adds VAT on top (review of PR 150, B1): the late charge before
   * VAT, which the amount is typed against, as on New order. Null: VAT is
   * in the price (or none), and the amount is the charge itself.
   */
  beforeTax: number | null;
  /** With VAT on top: what the typed amount comes to with VAT, once priced. */
  withTax: number | null;
}) {
  const t = useTranslations("OrderChanges");
  const minor = change.on ? parseMoney(change.amount, currency) : null;
  return (
    <>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-5"
          checked={change.on}
          onChange={(e) => onChange({ ...change, on: e.target.checked })}
        />
        {t("return.change")}
      </label>
      {change.on && (
        <>
          {beforeTax !== null && (
            <Row label={t("return.lateBeforeTax")} value={money(beforeTax)} />
          )}
          <Field
            label={beforeTax !== null ? t("return.changeAmountBeforeTax") : t("return.changeAmount")}
            htmlFor={`${id}-late-amount`}
          >
            <input
              id={`${id}-late-amount`}
              className={inputClass}
              inputMode="decimal"
              value={change.amount}
              onChange={(e) => onChange({ ...change, amount: e.target.value })}
            />
          </Field>
          {minor === 0 && (
            <p className="text-sm" data-testid="late-zero-is-waiver">
              {t("return.zeroIsWaiver", { zero: money(0) })}
            </p>
          )}
          {beforeTax !== null && minor !== null && minor > 0 && withTax !== null && (
            <p className="text-sm" data-testid="late-with-tax">
              {t("return.withTax", { amount: money(minor), total: money(withTax) })}
            </p>
          )}
          <Field label={t("return.changeReason")} htmlFor={`${id}-late-why`}>
            <input
              id={`${id}-late-why`}
              className={inputClass}
              maxLength={500}
              value={change.reason}
              onChange={(e) => onChange({ ...change, reason: e.target.value })}
            />
          </Field>
        </>
      )}
    </>
  );
}

function ReturnBody(p: Inner & { rental: RentalView }) {
  const t = useTranslations("OrderChanges");
  const ids = useId();
  const may = mayOf(p.read);
  // Shown as now; sent as "now" until staff pick a time: the server prices
  // it at its own clock less the margin (P, never before a pickup made
  // minutes ago) and says P; Confirm sends P back and the return is
  // recorded at P (issue 234 R-B).
  const [picked, setAt] = useState<string | null>(null);
  const at = picked ?? "now";
  const shownAt = picked ?? p.now.toISOString();
  // A Confirm refused total_changed, status_changed or stale_price prices again.
  const [round, setRound] = useState(0);
  const [waive, setWaive] = useState(false);
  const [why, setWhy] = useState("");
  // A time before now is a correction (migration 20261207000100): only a
  // member who may edit a return time picks one, with a reason.
  const [because, setBecause] = useState("");
  const backDated = picked !== null && Date.parse(picked) < p.now.getTime() - BACK_DATED_AFTER_MS;
  // The odometer and fuel of the vehicle coming back (check-out PR 2).
  const checks = useHandoverChecks(() =>
    handoverSetup({ slug: p.slug, orderId: p.order.id }, "out", [p.rental.id]),
  );
  const readAt = picked === null ? null : new Date(picked);
  const preview = usePreview<{ preview: LatePreview; pricedAt: string; pricedAs: PricedAs }>(
    () => previewReturn(p.slug, p.order.id, p.rental.id, at),
    [at, round],
  );
  const late = preview.value?.preview;
  const pricedAt = preview.value?.pricedAt;
  // Late with the late time priced at 0 (a few hours booked are billed a
  // whole day): nothing to pay and nothing to waive (Mark, 3 Dec 2026).
  const nothingToPay = lateNothingToPay(late);
  const waiver = returnWaiver({ late, waive, why });
  const waiving = waiver.waiving;
  // A waiver from the waive or the change-price permission (decision E).
  const mayWaive = may.waive_late_charge || may.change_price;
  const [change, setChange] = useState<LateChange>(noLateChange);
  const override = returnLateOverride({ late, waiving, change, currency: p.order.currency });
  const changing = override !== null;
  // With VAT on top, the amount typed is before VAT: priced to show what it
  // comes to with VAT before staff save (review of PR 150, B1). Priced
  // again with every round (issue 258 item 3): after a refused Confirm or
  // Price again its old figure is neither shown nor sent, and Confirm waits
  // for the new one (waitsForTax()).
  const typed = override && override !== "bad" && override.amount > 0 ? override.amount : null;
  const withTaxPreview = usePreview<{ preview: LatePreview }>(
    late?.taxAdded && typed !== null
      ? () => previewReturn(p.slug, p.order.id, p.rental.id, at, typed)
      : null,
    [at, typed, late?.taxAdded, round],
  );
  // Its answer lost (issue 270 item 2): Price again asks it in the next
  // round, as after a refused Confirm; Confirm waits meanwhile.
  const taxPriceAgain =
    changing &&
    offersTaxPriceAgain({
      taxAdded: late?.taxAdded,
      typed,
      priced: withTaxPreview.value !== null,
      refusal: withTaxPreview.refusal?.refusal.reason ?? null,
    });
  // The plain preview's answer lost (issue 270): Price again asks it in the
  // next round; Confirm waits for it meanwhile (`!late`).
  const plainPriceAgain = offersPlainPriceAgain(preview.refusal?.refusal.reason ?? null);
  return (
    <>
      {may.edit_return_time ? (
        <>
          <DateTimePicker
            id={`${ids}-at`}
            label={t("return.at")}
            value={shownAt}
            timeZone={p.order.timeZone}
            stepMinutes={p.timeStepMinutes}
            onChange={setAt}
          />
          {backDated && (
            <Field label={t("return.reason")} htmlFor={`${ids}-because`}>
              <input
                id={`${ids}-because`}
                className={inputClass}
                value={because}
                maxLength={500}
                onChange={(e) => setBecause(e.target.value)}
              />
            </Field>
          )}
        </>
      ) : (
        <p className="text-sm" data-testid="return-now">
          {t("return.now", { time: p.f.when(pricedAt ?? p.now.toISOString()) })}
        </p>
      )}
      <HandoverCheckFields kind="in" checks={checks} at={readAt} />
      <div
        data-testid="late-preview"
        data-priced-at={pricedAt}
        className="rounded-lg border p-3 text-sm"
      >
        {!late ? (
          <span className="text-muted-foreground">{t("pricing")}</span>
        ) : late.late ? (
          <>
            <p className="font-medium text-destructive">
              {t("return.late", { time: p.f.when(late.lateFrom) })}
            </p>
            {nothingToPay ? (
              late.freeBooking ? (
                <p data-testid="late-free-booking">{t("return.freeBookingCarried")}</p>
              ) : (
                <p data-testid="late-nothing-to-pay">{t("return.nothingToPay")}</p>
              )
            ) : (
              !waive &&
              late.amount !== null && (
                <>
                  <Row label={t("return.lateCharge")} value={p.f.money(late.amount)} strong />
                  <LateHoursWords hours={late.hours} money={p.f.money} />
                  <LateDiscountWords
                    percentBp={
                      lateDiscountWordsShown({
                        change,
                        currency: p.order.currency,
                        computed: (late.taxAdded ? late.beforeTax : late.amount) ?? late.amount,
                      })
                        ? late.discountBp
                        : undefined
                    }
                  />
                </>
              )
            )}
          </>
        ) : (
          <>
            {Date.parse(shownAt) > Date.parse(p.rental.returnAt) && (
              <p data-testid="late-within-grace">{t("return.withinGrace")}</p>
            )}
            <p>{t("return.onTime", { time: p.f.when(late.lateFrom) })}</p>
          </>
        )}
      </div>
      {late?.late && !nothingToPay && may.change_price && !waive && (
        <LateChangeFields
          id={ids}
          change={change}
          onChange={setChange}
          currency={p.order.currency}
          money={p.f.money}
          beforeTax={late.taxAdded ? (late.beforeTax ?? null) : null}
          withTax={withTaxPreview.value?.preview.amount ?? null}
        />
      )}
      {changing && <PreviewRefusal p={withTaxPreview} order={p.order} />}
      {late?.late && !nothingToPay && mayWaive && !changing && (
        <>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-5"
              checked={waive}
              onChange={(e) => setWaive(e.target.checked)}
            />
            {t("return.waive")}
          </label>
          {waive && (
            <Field label={t("return.waiveReason")} htmlFor={`${ids}-why`}>
              <input
                id={`${ids}-why`}
                className={inputClass}
                value={why}
                maxLength={500}
                onChange={(e) => setWhy(e.target.value)}
              />
            </Field>
          )}
        </>
      )}
      <PreviewRefusal p={preview} order={p.order} />
      <PriceAgain p={p} lost={taxPriceAgain || plainPriceAgain} onPriceAgain={() => setRound((n) => n + 1)} />
      <Footer
        label={t("return.confirm")}
        busy={p.busy}
        disabled={
          !late ||
          !checksReady(checks.state, readAt) ||
          waiver.needsReason ||
          (backDated && because.trim() === "") ||
          override === "bad" ||
          waitsForTax({
            taxAdded: late?.taxAdded,
            typed,
            priced: withTaxPreview.value !== null,
          })
        }
        testId="return-confirm"
        onBack={p.onClose}
        onConfirm={() =>
          late &&
          preview.value &&
          p.submit(async () => {
            // Issue 234 R-B: P and the figures shown go back with Confirm.
            const result = await confirmOnce(
              () =>
                returnRental(
                  p.slug,
                  p.order.id,
                  p.rental.id,
                  at,
                  waiver.reason,
                  backDated ? because : null,
                  override === "bad" ? null : override,
                  preview.value!.pricedAt,
                  {
                    pricedAs: preview.value!.pricedAs,
                    late: late.late,
                    // The late charge computed (the "was" beside an amount typed).
                    amount: late.amount,
                    freeBooking: late.freeBooking === true,
                    // Staff's own amount as shown: with VAT when VAT is added.
                    typed:
                      override === null || override === "bad"
                        ? null
                        : typed !== null && late.taxAdded
                          ? (withTaxPreview.value?.preview.amount ?? null)
                          : override.amount,
                  },
                  checksToSend(checks.state, readAt)?.[0] ?? null,
                ),
              () => setRound((n) => n + 1),
            );
            // A lower reading is asked about; Confirm then sends the same P
            // and the same figures again, with the yes.
            if (!result.ok) checks.refused(result.refusal);
            return result;
          })
        }
      />
    </>
  );
}

// ------------------------------------------------------------ extend

function ExtendBody(p: Inner & { rental: RentalView }) {
  const t = useTranslations("OrderChanges");
  const ids = useId();
  const [end, setEnd] = useState(
    () =>
      p.open?.initial?.endsAt ??
      new Date(Date.parse(p.rental.returnAt) + 86_400_000).toISOString(),
  );
  const later = Date.parse(end) > Date.parse(p.rental.returnAt);
  // Issue 234: a Confirm refused total_changed (a price, season or setting
  // changed since the preview) previews again.
  const [round, setRound] = useState(0);
  const preview = usePreview<{ preview: ExtensionPreview; nextPickup: string | null }>(
    later ? () => previewExtend(p.slug, p.order.id, p.rental.id, end) : null,
    [end, round],
  );
  const ext = preview.value?.preview;
  return (
    <>
      <DateTimePicker
        id={`${ids}-end`}
        label={t("extend.newEnd")}
        value={end}
        timeZone={p.order.timeZone}
        stepMinutes={p.timeStepMinutes}
        onChange={setEnd}
      />
      {!later && <p className="text-sm text-destructive">{t("extend.notLater")}</p>}
      {later && (
        <div data-testid="extend-preview" className="flex flex-col gap-1 rounded-lg border p-3">
          {!ext ? (
            <span className="text-sm text-muted-foreground">{t("pricing")}</span>
          ) : (
            <>
              {ext.periods.length > 1 &&
                ext.periods.map((x) => (
                  <Row
                    key={x.start}
                    label={t("extend.period", { from: p.f.date(x.start), to: p.f.date(x.end) })}
                    value={p.f.money(x.total)}
                  />
                ))}
              <Row label={t("extend.total")} value={p.f.money(ext.total)} strong />
              <p className="text-xs text-muted-foreground">{t("extend.due")}</p>
            </>
          )}
        </div>
      )}
      <NextPickup at={preview.value?.nextPickup} timeZone={p.order.timeZone} />
      <PreviewRefusal p={preview} order={p.order} />
      <Footer
        label={t("extend.confirm")}
        busy={p.busy}
        disabled={!ext || !later}
        testId="extend-confirm"
        onBack={p.onClose}
        onConfirm={() =>
          ext &&
          p.submit(() =>
            // Issue 234: the figures shown go back with Confirm; refused
            // total_changed, it previews again and waits for staff.
            confirmOnce(
              () =>
                extendRental(p.slug, p.order.id, p.rental.id, end, {
                  periods: ext.periods.map((x) => x.total),
                  total: ext.total,
                }),
              () => setRound((n) => n + 1),
            ),
          )
        }
      />
    </>
  );
}

// ------------------------------------------------------------ swap

function SwapBody(p: Inner & { rental: RentalView }) {
  const t = useTranslations("OrderChanges");
  const ids = useId();
  const may = mayOf(p.read);
  const setup = usePreview<{
    units: SwapUnit[];
    options: SwapOption[];
    option: SwapOption;
    leftoverOptions: LeftoverChoice[];
    leftover: LeftoverChoice;
  }>(() => swapOptions(p.slug, p.order.id, p.rental.id), []);
  // The server already leaves "manual" out without the permission; the
  // dialog holds to the same rule with the page's own `may`.
  const s = setup.value && {
    ...setup.value,
    ...swapChoicesFor(setup.value.options, setup.value.option, may),
  };
  const [unitId, setUnitId] = useState<string | null>(p.open?.initial?.unitId ?? null);
  const [option, setOption] = useState<SwapOption | null>(null);
  const [leftover, setLeftover] = useState<LeftoverChoice | null>(null);
  const [manual, setManual] = useState("");
  const [manualReason, setManualReason] = useState("");
  const [repair, setRepair] = useState(false);
  const chosenOption = option ?? s?.option ?? "remainder";
  const allowedLeftovers = s ? leftoverChoices(s.leftoverOptions, may) : [];
  const chosenLeftover =
    leftover ??
    (s && allowedLeftovers.includes(s.leftover) ? s.leftover : allowedLeftovers[0]) ??
    "credit";
  const manualMinor = chosenOption === "manual" ? parseMoney(manual, p.order.currency) : 0;
  const choice = unitId
    ? {
        unitId,
        option: chosenOption,
        manualExtra: manualMinor ?? 0,
        manualReason,
        leftover: chosenLeftover,
        repair,
      }
    : null;
  // Issue 234 R-B: priced at P (the preview says it), confirmed with P and
  // the figures shown; a Confirm refused total_changed, status_changed or
  // stale_price prices again.
  const [round, setRound] = useState(0);
  const preview = usePreview<{ preview: SwapPreview; pricedAt: string; pricedAs: PricedAs }>(
    choice ? () => previewSwap(p.slug, p.order.id, p.rental.id, choice) : null,
    [unitId, chosenOption, manual, chosenLeftover, repair, round],
  );
  // The odometer and fuel of the vehicle coming back and of the one going
  // out (check-out PR 3): two sets of fields, each with its vehicle's name,
  // so neither reading can be the other's. Another vehicle chosen starts the
  // second set again; a refusal starts neither.
  const back = useHandoverChecks(() =>
    handoverSetup({ slug: p.slug, orderId: p.order.id }, "out", [p.rental.id]),
  );
  const going = useHandoverChecks(
    async () => (unitId ? swapOutSetup(p.slug, p.rental.id, unitId) : null),
    unitId,
  );
  const x = preview.value?.preview;
  // The last charged day (issue 174): the server's options (no "manual")
  // and the option it priced ("remainder" for a "manual" default). The
  // preview stays keyed on what staff picked, so it never loops.
  const lastDay = x?.lastChargedDay ? x : null;
  const shownOptions = lastDay ? lastDay.options : (s?.options ?? []);
  const sentOption = lastDay ? lastDay.option : chosenOption;
  const sent = choice && { ...choice, option: sentOption };
  return (
    <>
      {!s ? (
        <p className="text-sm text-muted-foreground">{t("pricing")}</p>
      ) : s.units.length === 0 ? (
        <p className="text-sm">{t("swap.noUnits")}</p>
      ) : (
        // Not while one is sent: its answer is about the vehicle chosen then.
        <fieldset className="flex flex-col gap-1" disabled={p.busy}>
          <legend className="mb-1 text-sm font-medium">{t("swap.to")}</legend>
          {s.units.map((u) => (
            <label
              key={u.unitId}
              className="flex min-h-11 items-center gap-2 rounded-md border px-2 text-sm"
            >
              <input
                type="radio"
                name={`${ids}-unit`}
                checked={unitId === u.unitId}
                onChange={() => setUnitId(u.unitId)}
              />
              <span className="flex-1">{u.productName}</span>
              {u.plate && <Plate>{u.plate}</Plate>}
            </label>
          ))}
        </fieldset>
      )}
      {unitId && (
        <>
          <div data-testid="swap-coming-back">
            <HandoverCheckFields kind="in" checks={back} title={t("swap.comingBack")} named />
          </div>
          <div data-testid="swap-going-out">
            <HandoverCheckFields kind="out" checks={going} title={t("swap.goingOut")} />
          </div>
        </>
      )}
      {s && shownOptions.length > 1 && (
        <Field label={t("swap.option")} htmlFor={`${ids}-option`}>
          <select
            id={`${ids}-option`}
            className={inputClass}
            value={sentOption}
            onChange={(e) => setOption(e.target.value as SwapOption)}
          >
            {shownOptions.map((o) => (
              <option key={o} value={o}>
                {t(`swap.options.${o}`)}
              </option>
            ))}
          </select>
        </Field>
      )}
      {sentOption === "manual" && (
        <>
          <Field label={t("swap.manualAmount")} htmlFor={`${ids}-manual`}>
            <input
              id={`${ids}-manual`}
              className={inputClass}
              inputMode="decimal"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
            />
          </Field>
          <Field label={t("swap.manualReason")} htmlFor={`${ids}-manual-why`}>
            <input
              id={`${ids}-manual-why`}
              className={inputClass}
              maxLength={500}
              value={manualReason}
              onChange={(e) => setManualReason(e.target.value)}
            />
          </Field>
        </>
      )}
      {allowedLeftovers.length > 1 && (
        <Field label={t("swap.leftover")} htmlFor={`${ids}-leftover`}>
          <select
            id={`${ids}-leftover`}
            className={inputClass}
            value={chosenLeftover}
            onChange={(e) => setLeftover(e.target.value as LeftoverChoice)}
          >
            {allowedLeftovers.map((l) => (
              <option key={l} value={l}>
                {t(`leftover.${l}`)}
              </option>
            ))}
          </select>
        </Field>
      )}
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-5"
          checked={repair}
          onChange={(e) => setRepair(e.target.checked)}
        />
        {t("swap.repair")}
      </label>
      {x && (
        <div
          data-testid="swap-preview"
          data-priced-at={preview.value?.pricedAt}
          className="flex flex-col gap-1 rounded-lg border p-3"
        >
          {x.samePrice && (
            // Decision 3: a bike of the same price only changes the vehicle.
            <p className="text-sm" data-testid="swap-same-price">
              {t("swap.samePrice")}
            </p>
          )}
          {x.lastChargedDay && (
            <p className="text-sm" data-testid="swap-last-day">
              {t("swap.lastChargedDay")}
            </p>
          )}
          <Row label={t("swap.newPeriod")} value={p.f.money(x.newCharged)} />
          <Row label={t("swap.unused")} value={p.f.money(-x.unusedCredit)} />
          <Row testId="swap-charge" label={t("swap.total")} value={p.f.money(x.total)} strong={x.laterMonths === 0} />
          {x.laterMonths > 0 && (
            // Issue 301 (Mark, 17 Dec 2026, Q2): what the later months add
            // or take off, signed, and the Total with the swap charge.
            <>
              <Row
                testId="swap-later-total"
                label={t(
                  swapLaterKey(
                    p.read.rentals.find((r) => r.id === p.rental.id),
                    p.read.order,
                  ),
                  { count: x.laterMonths },
                )}
                value={`${x.laterTotal > 0 ? "+" : ""}${p.f.money(x.laterTotal)}`}
              />
              <Row
                testId="swap-grand-total"
                label={t("swap.grandTotal")}
                value={p.f.money(x.total + x.laterTotal)}
                strong
              />
            </>
          )}
          {x.laterDays && x.laterDays.length > 0 && (
            <div className="text-xs text-muted-foreground" data-testid="swap-later-days">
              <p>{t("swap.laterDays")}</p>
              <ul className="list-inside list-disc">
                {x.laterDays.map((d) => (
                  <li key={d.option} data-testid={`swap-later-day-${d.option}`}>
                    {t("swap.laterDay", {
                      option: t(`swap.options.${d.option}`),
                      amount: p.f.money(d.day),
                    })}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {x.deposit ? (
            // The deposit rule: what is taken stays taken; only the extra
            // is said, and it is the number the swap stores.
            <DepositSentence after={x.deposit} f={p.f} testId="swap-deposit" />
          ) : x.depositDifference !== 0 && (
            <p className="text-xs text-muted-foreground">
              {t(x.depositDifference > 0 ? "swap.depositHigher" : "swap.depositLower", {
                amount: p.f.money(Math.abs(x.depositDifference)),
              })}
            </p>
          )}
        </div>
      )}
      <PreviewRefusal p={preview} order={p.order} />
      <PriceAgain p={p} onPriceAgain={() => setRound((n) => n + 1)} />
      <Footer
        label={t("swap.confirm")}
        busy={p.busy}
        disabled={
          !x ||
          !checksReady(back.state) ||
          !checksReady(going.state) ||
          (sentOption === "manual" && (manualMinor === null || manualReason.trim() === ""))
        }
        testId="swap-confirm"
        onBack={p.onClose}
        onConfirm={() =>
          sent &&
          x &&
          preview.value &&
          p.submit(async () => {
            const result = await confirmOnce(
              () =>
                swapRental(
                  p.slug,
                  p.order.id,
                  p.rental.id,
                  sent,
                  preview.value!.pricedAt,
                  {
                    pricedAs: preview.value!.pricedAs,
                    newCharged: x.newCharged,
                    unusedCredit: x.unusedCredit,
                    total: x.total,
                    laterMonths: x.laterMonths,
                    laterTotal: x.laterTotal,
                    depositMore: x.deposit ? x.deposit.more : null,
                  },
                  {
                    in: checksToSend(back.state)?.[0] ?? null,
                    out: checksToSend(going.state)?.[0] ?? null,
                  },
                ),
              () => setRound((n) => n + 1),
            );
            if (!result.ok)
              for (const side of swapRefusalFor(result.refusal))
                (side === "in" ? back : going).refused(result.refusal);
            return result;
          })
        }
      />
    </>
  );
}

// ------------------------------------------------------------ return early

/** The rental's special price a Return early refusal carries (credit_exceeds_base, issue 259 item 2). */
function specialOfRefusal(refused: Refusal | null): SpecialPrice | null {
  const special = refused?.refusal.reason === "credit_exceeds_base" ? refused.refusal.special : null;
  return special && typeof special === "object" ? (special as SpecialPrice) : null;
}

function EarlyBody(p: Inner & { rental: RentalView }) {
  const t = useTranslations("OrderChanges");
  const ids = useId();
  const may = mayOf(p.read);
  // Shown as now; sent as "now" until staff pick a time, so the server
  // takes its own clock (never before a pickup made minutes ago, never
  // ahead of the database's clock).
  const [picked, setAt] = useState<string | null>(null);
  const at = picked ?? "now";
  const shownAt = picked ?? p.now.toISOString();
  const [leftover, setLeftover] = useState<LeftoverChoice | null>(null);
  const [special, setSpecial] = useState<SpecialChoice>({ kind: "recalculate" });
  const sentSpecial = sentChoiceOf(special, p.order.currency);
  // Issue 234 R-B: priced at P (the preview says it), confirmed with P and
  // the figures shown; a Confirm refused total_changed, status_changed or
  // stale_price prices again.
  const [round, setRound] = useState(0);
  const preview = usePreview<{ preview: EarlyPreview; pricedAt: string; pricedAs: PricedAs }>(
    sentSpecial === null
      ? null
      : () => previewReturnEarly(p.slug, p.order.id, p.rental.id, at, leftover, sentSpecial),
    [at, leftover, JSON.stringify(sentSpecial), round],
  );
  // The odometer and fuel of the vehicle coming back (check-out PR 3).
  const checks = useHandoverChecks(() =>
    handoverSetup({ slug: p.slug, orderId: p.order.id }, "out", [p.rental.id]),
  );
  const readAt = picked === null ? null : new Date(picked);
  const x = preview.value?.preview;
  const allowed = x ? leftoverChoices(x.options, may) : [];
  const chosen = leftover ?? (x && allowed.includes(x.leftover) ? x.leftover : allowed[0]);
  // Issue 259 item 2: recalculated across two VAT rates, the preview is
  // refused credit_exceeds_base with the rental's special price, so the
  // choice still shows and staff can keep the special price. The last
  // special price seen stays while the next preview is asked for.
  const seen = x?.special ?? specialOfRefusal(preview.refusal);
  const [lastSpecial, setLastSpecial] = useState<SpecialPrice | null>(null);
  if (seen && JSON.stringify(seen) !== JSON.stringify(lastSpecial)) setLastSpecial(seen);
  const shownSpecial = seen ?? lastSpecial;
  return (
    <>
      <DateTimePicker
        id={`${ids}-at`}
        label={t("early.at")}
        value={shownAt}
        timeZone={p.order.timeZone}
        stepMinutes={p.timeStepMinutes}
        onChange={setAt}
      />
      <HandoverCheckFields kind="in" checks={checks} at={readAt} />
      {allowed.length > 1 && (
        <Field label={t("early.leftover")} htmlFor={`${ids}-leftover`}>
          <select
            id={`${ids}-leftover`}
            className={inputClass}
            value={chosen}
            onChange={(e) => setLeftover(e.target.value as LeftoverChoice)}
          >
            {allowed.map((l) => (
              <option key={l} value={l}>
                {l === "no_charge" ? t("early.noCharge") : t(`leftover.${l}`)}
              </option>
            ))}
          </select>
        </Field>
      )}
      {shownSpecial && (
        <SpecialPriceChoice
          special={shownSpecial}
          value={special}
          onChange={setSpecial}
          mayChangePrice={may.change_price}
          f={p.f}
          currency={p.order.currency}
        />
      )}
      <div
        data-testid="early-preview"
        data-priced-at={preview.value?.pricedAt}
        className="rounded-lg border p-3"
        hidden={!x && preview.refusal !== null}
      >
        {!x ? (
          preview.refusal ? null : (
            <span className="text-sm text-muted-foreground">{t("pricing")}</span>
          )
        ) : (
          <>
            <Row label={t("early.unused")} value={p.f.money(x.credit)} strong />
            {x.difference !== undefined && x.difference !== 0 && (
              <Row label={t("special.difference")} value={p.f.money(x.difference)} />
            )}
            <p className="mt-1 text-xs text-muted-foreground">
              {chosen === "no_charge" && x.noCharge && x.noCharge.dropped > 0
                ? t("early.dropped", {
                    amount: p.f.money(x.noCharge.dropped),
                    paid: p.f.money(x.noCharge.paid),
                  })
                : t(`early.then.${chosen ?? "credit"}`)}
            </p>
            {chosen === "no_charge" && x.noCharge && x.noCharge.stays > 0 && (
              <p className="mt-1 text-xs" data-testid="early-stays">
                {t("early.stays", { amount: p.f.money(x.noCharge.stays) })}
              </p>
            )}
          </>
        )}
      </div>
      <PreviewRefusal p={preview} order={p.order} />
      <PriceAgain p={p} onPriceAgain={() => setRound((n) => n + 1)} />
      <Footer
        label={t("early.confirm")}
        busy={p.busy}
        disabled={!x || !chosen || sentSpecial === null || !checksReady(checks.state, readAt)}
        testId="early-confirm"
        onBack={p.onClose}
        onConfirm={() =>
          chosen &&
          sentSpecial !== null &&
          x &&
          preview.value &&
          p.submit(async () => {
            const result = await confirmOnce(
              () =>
                returnEarly(
                  p.slug,
                  p.order.id,
                  p.rental.id,
                  at,
                  chosen,
                  sentSpecial,
                  preview.value!.pricedAt,
                  {
                    pricedAs: preview.value!.pricedAs,
                    credit: x.credit,
                    difference: x.difference ?? null,
                    noCharge: x.noCharge
                      ? { dropped: x.noCharge.dropped, stays: x.noCharge.stays }
                      : null,
                  },
                  checksToSend(checks.state, readAt)?.[0] ?? null,
                ),
              () => setRound((n) => n + 1),
            );
            // A lower reading is asked about; Confirm then sends the same P
            // and the same figures again, with the yes.
            if (!result.ok) checks.refused(result.refusal);
            return result;
          })
        }
      />
    </>
  );
}

// ------------------------------------------------------------ assign a bike

/** The bike pressed went to somebody else since the list was read. */
const TAKEN: readonly string[] = ["unit_taken", "unit_twice", "unavailable"];

/**
 * Choose the bike before pickup (one-order-page.md, section 20): every bike
 * of the model at this place, and one press sets one (assign_order_units();
 * no money moves). Refused, or with no answer, the list is read again: it
 * shows what took the bike, or the tick on the one that was set after all.
 * The same bike pressed twice is set once.
 */
function AssignBody(p: Inner & { rental: RentalView }) {
  const t = useTranslations("BikeList");
  const [round, setRound] = useState(0);
  const setup = usePreview<OrderBikes>(
    () => assignOptions(p.slug, p.order.id, p.rental.id),
    [round],
  );
  // While it is read again the last list stays.
  const [last, setLast] = useState<OrderBikes | null>(null);
  if (setup.value && setup.value !== last) setLast(setup.value);
  const list = setup.value ?? last;
  const rows = useMemo(() => (list ? bikeRows(list.bikes) : null), [list]);
  const [pressed, setPressed] = useState<string | null>(null);
  const refused = p.refusal?.refusal.reason;
  return (
    <BikeList
      rows={rows}
      first={
        list?.noBike && list.bikes.some((b) => b.free)
          ? { label: t("any"), ticked: false }
          : null
      }
      gone={list?.gone}
      inWorkshop={list?.inWorkshop}
      timeZone={p.order.timeZone}
      orderHref={(id) => `/${p.slug}/orders/${id}`}
      startAt={p.open?.initial?.unitId}
      sending={p.busy ? pressed : null}
      message={(refused || setup.refusal) && (
        <>
          {refused && (TAKEN.includes(refused) || refused === "no_answer") ? (
            <FocusedAlert
              answer={p.refusal}
              className="rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
            >
              {t(refused === "no_answer" ? "lost" : "faster")}
            </FocusedAlert>
          ) : (
            <PreviewRefusal p={p} order={p.order} />
          )}
          {setup.refusal && (
            <>
              {!refused && <PreviewRefusal p={setup} order={p.order} />}
              <Button
                type="button"
                variant="outline"
                className="h-11 self-start sm:h-9"
                onClick={() => setRound((n) => n + 1)}
              >
                {t("readAgain")}
              </Button>
            </>
          )}
        </>
      )}
      onPick={(unitId, ticked) => {
        if (ticked) return p.onClose();
        setPressed(unitId ?? "first");
        p.submit(async () => {
          const answer = await answered<ActionResult<object>>(
            () => assignUnit(p.slug, p.order.id, p.rental.id, unitId),
            NO_ANSWER,
          );
          if (!answer.ok) setRound((n) => n + 1);
          return answer;
        });
      }}
    />
  );
}

// ------------------------------------------------------------ edit return time

function EditReturnBody(p: Inner & { rental: RentalView }) {
  const t = useTranslations("OrderChanges");
  const ids = useId();
  const may = mayOf(p.read);
  const [at, setAt] = useState(() => p.rental.returnedAt ?? p.now.toISOString());
  const [why, setWhy] = useState("");
  const [waive, setWaive] = useState(false);
  const [waiveWhy, setWaiveWhy] = useState("");
  // Issue 234: a Confirm refused total_changed previews again.
  const [round, setRound] = useState(0);
  const preview = usePreview<{ preview: EditReturnPreview }>(
    may.edit_return_time
      ? () => previewEditReturn(p.slug, p.order.id, p.rental.id, at, waive)
      : null,
    [at, waive, round],
  );
  const x = preview.value?.preview;
  // Late with the late time priced at 0: no charge and no waiver to offer
  // (no_late_charge, Mark, 4 Dec 2026), as in the Return dialog. A preview
  // asked with the waiver ticked prices nothing either, so that one says
  // nothing about the time's price.
  const nothingToPay = x?.late === true && x.amount === 0 && !waive;
  const waiving = waive;
  // A waiver from the waive or the change-price permission (decision E).
  const mayWaive = may.waive_late_charge || may.change_price;
  const [change, setChange] = useState<LateChange>(noLateChange);
  const changing = change.on && !waiving && !nothingToPay;
  const override = changing ? lateOverrideOf(change, p.order.currency) : null;
  // An amount typed (฿0, a waiver, included): the dialog previews it and
  // shows ITS late charge and difference, which go back with Confirm
  // (Mark, 15 Dec 2026, issue 234, D1). With VAT on top the amount typed is
  // before VAT (review of PR 150, B1), and this preview says what it comes to.
  const typedAmount = override && override !== "bad" ? override.amount : null;
  const typed = typedAmount !== null && typedAmount > 0 ? typedAmount : null;
  const typedPreview = usePreview<{ preview: EditReturnPreview }>(
    may.edit_return_time && typedAmount !== null
      ? () => previewEditReturn(p.slug, p.order.id, p.rental.id, at, false, typedAmount)
      : null,
    [at, typedAmount, round],
  );
  /** The figures shown in the box: with an amount typed, its own preview's. */
  const shown = changing
    ? typedAmount !== null
      ? typedPreview.value?.preview
      : undefined
    : x;
  if (!may.edit_return_time)
    return <p className="text-sm text-destructive">{t("editReturn.notAllowed")}</p>;
  return (
    <>
      <DateTimePicker
        id={`${ids}-at`}
        label={t("editReturn.at")}
        value={at}
        timeZone={p.order.timeZone}
        stepMinutes={p.timeStepMinutes}
        onChange={setAt}
      />
      <Field label={t("editReturn.reason")} htmlFor={`${ids}-why`}>
        <input
          id={`${ids}-why`}
          className={inputClass}
          maxLength={500}
          value={why}
          onChange={(e) => setWhy(e.target.value)}
        />
      </Field>
      {x?.late && !nothingToPay && may.change_price && !waive && (
        <LateChangeFields
          id={ids}
          change={change}
          onChange={setChange}
          currency={p.order.currency}
          money={p.f.money}
          beforeTax={x.taxAdded ? (x.beforeTax ?? null) : null}
          withTax={typedPreview.value?.preview.amount ?? null}
        />
      )}
      {changing && <PreviewRefusal p={typedPreview} order={p.order} />}
      {x?.late && !nothingToPay && mayWaive && !changing && (
        <>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-5"
              checked={waive}
              onChange={(e) => setWaive(e.target.checked)}
            />
            {t("return.waive")}
          </label>
          {waive && (
            <Field label={t("return.waiveReason")} htmlFor={`${ids}-waive`}>
              <input
                id={`${ids}-waive`}
                className={inputClass}
                maxLength={500}
                value={waiveWhy}
                onChange={(e) => setWaiveWhy(e.target.value)}
              />
            </Field>
          )}
        </>
      )}
      <div data-testid="edit-return-preview" className="flex flex-col gap-1 rounded-lg border p-3">
        {!x ? (
          <span className="text-sm text-muted-foreground">{t("pricing")}</span>
        ) : (
          <>
            <p className="text-sm">
              {x.late
                ? t("return.late", { time: p.f.when(x.lateFrom) })
                : t("return.onTime", { time: p.f.when(x.lateFrom) })}
            </p>
            {nothingToPay ? (
              <p className="text-sm" data-testid="edit-late-nothing-to-pay">
                {x.freeBooking ? t("return.freeBookingCarried") : t("return.nothingToPay")}
              </p>
            ) : (
              x.late &&
              !waive &&
              (!shown ? (
                changing && (
                  <span className="text-sm text-muted-foreground">{t("pricing")}</span>
                )
              ) : (
                shown.amount !== null && (
                  <>
                    <Row label={t("return.lateCharge")} value={p.f.money(shown.amount)} />
                    <LateHoursWords hours={shown.hours} money={p.f.money} />
                  </>
                )
              ))
            )}
            {shown && shown.difference !== null && (
              <Row label={t("editReturn.difference")} value={p.f.money(shown.difference)} strong />
            )}
          </>
        )}
      </div>
      <PreviewRefusal p={preview} order={p.order} />
      <Footer
        label={t("editReturn.confirm")}
        busy={p.busy}
        disabled={
          !x ||
          !shown ||
          why.trim() === "" ||
          (waiving && waiveWhy.trim() === "") ||
          override === "bad" ||
          waitsForTax({
            taxAdded: x?.taxAdded,
            typed,
            priced: typedPreview.value !== null,
          })
        }
        testId="edit-return-confirm"
        onBack={p.onClose}
        onConfirm={() =>
          shown &&
          p.submit(() =>
            // Issue 234: the figures shown go back with Confirm; refused
            // total_changed, it previews again and waits for staff.
            confirmOnce(
              () =>
                editReturnTime(
                  p.slug,
                  p.order.id,
                  p.rental.id,
                  at,
                  why,
                  waiving ? waiveWhy : null,
                  { amount: shown.amount, difference: shown.difference },
                  override === "bad" ? null : override,
                ),
              () => setRound((n) => n + 1),
            ),
          )
        }
      />
    </>
  );
}

// ------------------------------------------------------------ change late charge

/**
 * Change late charge (CR3b, issue 151): the price of a returned rental's
 * late charge, at the same return time. A member who may change a price
 * types the new amount (before VAT where the shop adds it) with a reason
 * if they like; 0 is a waiver and needs the reason. A member who may only
 * waive can only take it to 0. The server prices and checks everything;
 * this shows its figures.
 */
function ChangeLateBody(p: Inner & { rental: RentalView }) {
  const t = useTranslations("OrderChanges");
  const ids = useId();
  const may = mayOf(p.read);
  const allowed = may.change_price || may.waive_late_charge;
  const waiveOnly = !may.change_price;
  const [amount, setAmount] = useState("");
  const [why, setWhy] = useState("");
  // Issue 234: a Confirm refused total_changed previews both again.
  const [round, setRound] = useState(0);
  const start = usePreview<{ preview: LateChangePreview }>(
    allowed ? () => previewChangeLate(p.slug, p.order.id, p.rental.id, null) : null,
    [p.rental.id, round],
  );
  const x = start.value?.preview;
  const parsed = waiveOnly ? 0 : parseMoney(amount, p.order.currency);
  const minor = parsed !== null && parsed >= 0 ? parsed : null;
  const bad = !waiveOnly && amount.trim() !== "" && minor === null;
  const typed = usePreview<{ preview: LateChangePreview }>(
    allowed && x && minor !== null && (waiveOnly || amount.trim() !== "")
      ? () => previewChangeLate(p.slug, p.order.id, p.rental.id, minor)
      : null,
    [p.rental.id, minor, x !== undefined, round],
  );
  const y = typed.value?.preview;
  if (!allowed) return <p className="text-sm text-destructive">{t("changeLate.notAllowed")}</p>;
  return (
    <>
      <p className="text-sm text-muted-foreground">{t("changeLate.timeStays")}</p>
      <div data-testid="change-late-now" className="flex flex-col gap-1 rounded-lg border p-3">
        {!x ? (
          !start.refusal && <span className="text-sm text-muted-foreground">{t("pricing")}</span>
        ) : (
          <>
            <Row label={t("changeLate.current")} value={p.f.money(x.current)} />
            {!waiveOnly && (
              <Row
                label={x.taxAdded ? t("changeLate.maxBeforeTax") : t("changeLate.max")}
                value={p.f.money(x.max)}
              />
            )}
          </>
        )}
      </div>
      <PreviewRefusal p={start} order={p.order} />
      {x && (
        <>
          {waiveOnly ? (
            <p className="text-sm" data-testid="change-late-waive-only">
              {t("changeLate.waiveOnly")}
            </p>
          ) : (
            <Field
              label={x.taxAdded ? t("return.changeAmountBeforeTax") : t("return.changeAmount")}
              htmlFor={`${ids}-amount`}
            >
              <input
                id={`${ids}-amount`}
                className={inputClass}
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
          )}
          {minor === 0 && (waiveOnly || amount.trim() !== "") && (
            <p className="text-sm" data-testid="late-zero-is-waiver">
              {t("return.zeroIsWaiver", { zero: p.f.money(0) })}
            </p>
          )}
          <Field
            label={minor === 0 ? t("return.waiveReason") : t("changeLate.reason")}
            htmlFor={`${ids}-why`}
          >
            <input
              id={`${ids}-why`}
              className={inputClass}
              maxLength={500}
              value={why}
              onChange={(e) => setWhy(e.target.value)}
            />
          </Field>
          {y && y.amount !== null && (
            <div
              data-testid="change-late-preview"
              className="flex flex-col gap-1 rounded-lg border p-3"
            >
              {x.taxAdded && minor !== null && minor > 0 && (
                <p className="text-sm" data-testid="late-with-tax">
                  {t("return.withTax", { amount: p.f.money(minor), total: p.f.money(y.amount) })}
                </p>
              )}
              <Row label={t("return.changeAmount")} value={p.f.money(y.amount)} strong />
              {y.difference !== null && (
                <Row label={t("editReturn.difference")} value={p.f.money(y.difference)} />
              )}
            </div>
          )}
          <PreviewRefusal p={typed} order={p.order} />
        </>
      )}
      <Footer
        label={t("changeLate.confirm")}
        busy={p.busy}
        disabled={
          !x ||
          !y ||
          bad ||
          minor === null ||
          (minor === 0 && why.trim() === "") ||
          // The typed amount's preview (its with-VAT line) is y itself: it
          // is null while being priced, so Confirm waits for it (N9).
          waitsForTax({ taxAdded: x?.taxAdded, typed: minor, priced: y !== undefined })
        }
        testId="change-late-confirm"
        onBack={p.onClose}
        onConfirm={() => {
          const amount = y?.amount;
          if (!x || !y || amount === null || amount === undefined) return;
          p.submit(() =>
            // Issue 234: the figures shown go back with Confirm, the late
            // charge now as the first box shows it (D2); refused
            // total_changed, both preview again and wait for staff.
            confirmOnce(
              () =>
                changeLateCharge(p.slug, p.order.id, p.rental.id, minor ?? 0, why, {
                  current: x.current,
                  amount,
                  difference: y.difference,
                }),
              () => setRound((n) => n + 1),
            ),
          );
        }}
      />
    </>
  );
}

// ------------------------------------------------------------ change dates

function DatesBody(p: Inner) {
  const t = useTranslations("OrderChanges");
  const ids = useId();
  const editable = p.order.rentals.filter(
    (r) => datesEditable(r.stage) && (p.rental === null || r.id === p.rental.id),
  );
  const [dates, setDates] = useState(() =>
    Object.fromEntries(
      editable.map((r) => [
        r.id,
        {
          startsAt: r.pickupAt,
          endsAt:
            r.id === p.open?.rentalId && p.open?.initial?.endsAt
              ? p.open.initial.endsAt
              : r.returnAt,
        },
      ]),
    ),
  );
  const asked = editable
    .map((r) => ({ rentalId: r.id, ...dates[r.id] }))
    .filter((d) => {
      const r = editable.find((x) => x.id === d.rentalId)!;
      return d.startsAt !== r.pickupAt || d.endsAt !== r.returnAt;
    });
  const valid = asked.every((d) => Date.parse(d.endsAt) > Date.parse(d.startsAt));
  // A shorter rental with a special price: what to do with it (decision 2),
  // one choice per rental the preview names.
  const [specials, setSpecials] = useState<Record<string, SpecialChoice>>({});
  const sentSpecials: Record<string, SentPriceChoice> = {};
  let specialsValid = true;
  for (const [rentalId, choice] of Object.entries(specials)) {
    const sent = sentChoiceOf(choice, p.order.currency);
    if (sent === null) specialsValid = false;
    else sentSpecials[rentalId] = sent;
  }
  // Issues 133 and 230: a Confirm refused status_changed (the order was
  // reserved, held or put back to a draft since the preview) or
  // total_changed (a price, season, coupon or setting changed) previews
  // again.
  const [round, setRound] = useState(0);
  const preview = usePreview<{
    total: number;
    was: number;
    couponOff: boolean;
    couponDropped: boolean;
    special: SpecialPrice[];
    pricedAs: PricedAs;
    nextPickups: Record<string, string | null>;
  }>(
    asked.length > 0 && valid && specialsValid
      ? () => previewChangeDates(p.slug, p.order.id, asked, sentSpecials)
      : null,
    [JSON.stringify(asked), JSON.stringify(sentSpecials), round],
  );
  const x = preview.value;
  return (
    <>
      {editable.map((r, i) => (
        <div key={r.id} className="flex flex-col gap-2 border-b pb-3 last:border-b-0">
          {editable.length > 1 && <p className="text-sm font-medium">{r.productName}</p>}
          <div className="flex flex-wrap gap-3">
            <DateTimePicker
              id={`${ids}-${r.id}-start`}
              label={t("dates.pickup")}
              value={dates[r.id].startsAt}
              timeZone={p.order.timeZone}
              stepMinutes={p.timeStepMinutes}
              onChange={(startsAt) =>
                setDates((d) => ({ ...d, [r.id]: { ...d[r.id], startsAt } }))
              }
            />
            <DateTimePicker
              id={`${ids}-${r.id}-end`}
              label={t("dates.return")}
              value={dates[r.id].endsAt}
              timeZone={p.order.timeZone}
              stepMinutes={p.timeStepMinutes}
              onChange={(endsAt) =>
                setDates((d) => ({ ...d, [r.id]: { ...d[r.id], endsAt } }))
              }
            />
          </div>
          <NextPickup at={x?.nextPickups[r.id]} timeZone={p.order.timeZone} />
          {i === 0 && editable.length > 1 && (
            <Button
              type="button"
              variant="link"
              className="h-11 self-start px-0 sm:h-8"
              onClick={() =>
                setDates((d) =>
                  Object.fromEntries(editable.map((x) => [x.id, { ...d[r.id] }])),
                )
              }
            >
              {t("dates.applyToAll")}
            </Button>
          )}
        </div>
      ))}
      {!valid && <p className="text-sm text-destructive">{t("dates.endAfterStart")}</p>}
      {x?.special.map((sp) => (
        <SpecialPriceChoice
          key={sp.rentalId}
          special={sp}
          value={specials[sp.rentalId] ?? { kind: "recalculate" }}
          onChange={(v) => setSpecials((now) => ({ ...now, [sp.rentalId]: v }))}
          mayChangePrice={mayOf(p.read).change_price}
          f={p.f}
          currency={p.order.currency}
        />
      ))}
      {x && (
        <div data-testid="dates-preview" className="flex flex-col gap-1 rounded-lg border p-3">
          <Row label={t("dates.was")} value={p.f.money(x.was)} />
          <Row label={t("dates.now")} value={p.f.money(x.total)} strong />
          {x.couponOff && (
            <p className="text-xs text-muted-foreground">{t("dates.couponOff")}</p>
          )}
          {x.couponDropped && (
            <p data-testid="dates-coupon-dropped" className="text-xs text-muted-foreground">
              {t("dates.couponDropped")}
            </p>
          )}
        </div>
      )}
      <PreviewRefusal p={preview} order={p.order} action="change_dates" />
      <Footer
        label={t("dates.confirm")}
        busy={p.busy}
        disabled={asked.length === 0 || !valid || !x || !specialsValid}
        testId="dates-confirm"
        onBack={p.onClose}
        onConfirm={() =>
          x &&
          p.submit(() =>
            // Issues 133 and 230: the figures shown go back with Confirm;
            // refused status_changed or total_changed, it previews again
            // and waits for staff's next Confirm.
            confirmOnce(
              () =>
                changeDates(p.slug, p.order.id, asked, sentSpecials, x.pricedAs, {
                  total: x.total,
                  was: x.was,
                  couponOff: x.couponOff,
                  couponDropped: x.couponDropped,
                }),
              () => setRound((n) => n + 1),
            ),
          )
        }
      />
    </>
  );
}

// ------------------------------------------------------------ cancel rental

/** Cancel rental: its figures (components/order/cancel-rental.tsx), sent back with Confirm. */
function CancelRentalBody(p: Inner & { rentalId: string }) {
  // A Confirm refused status_changed or total_changed prices again, and so
  // does Price again.
  const [round, setRound] = useState(0);
  const preview = usePreview<RemovalPreview>(
    () => previewCancelRental(p.slug, p.order.id, p.rentalId),
    [round],
  );
  const shown = preview.value?.shown ?? null;
  return (
    <CancelRentalView
      order={p.order}
      shown={shown}
      extras={preview.value?.extras ?? []}
      staffCharge={preview.value?.staffCharge ?? null}
      depositBack={preview.value?.depositBack ?? 0}
      refused={preview.refusal?.refusal ?? null}
      said={p.refusal?.refusal ?? null}
      // Several deposits are one entry, on the first bike: then what is asked says it.
      holdOpen={p.order.deposits.some(
        (d) =>
          d.events.at(-1)?.type === "held" &&
          (d.rentalId === p.rentalId || (shown !== null && shown.deposit.before !== shown.deposit.after)),
      )}
      busy={p.busy}
      pending={p.pending ?? false}
      onPriceAgain={() => {
        p.setRefusal(null);
        setRound((n) => n + 1);
      }}
      onBack={p.onClose}
      onConfirm={() =>
        shown &&
        p.submit(() =>
          confirmOnce(
            () => cancelRental(p.slug, p.order.id, p.rentalId, shown),
            () => setRound((n) => n + 1),
          ),
        )
      }
    />
  );
}

// ------------------------------------------------------------ special price

type SpecialChoice =
  | { kind: "recalculate" }
  | { kind: "keep" }
  | { kind: "new"; amount: string; reason: string };

/** The choice as the action takes it; null while a new price is not a number yet. */
function sentChoiceOf(choice: SpecialChoice, currency: string): SentPriceChoice | null {
  if (choice.kind !== "new") return choice.kind;
  const minor = parseMoney(choice.amount, currency);
  return minor === null ? null : { amount: minor, reason: choice.reason };
}

/**
 * A rental with a staff price change made shorter (Mark, 4 Dec 2026,
 * decision 2): "This rental has a special price (฿X for N days, P% off)."
 * Recalculate at the standard price for the days used (the default), keep
 * the same percentage off, or set a new price (members who may change a
 * price only; a reason optional, as on New order).
 */
function SpecialPriceChoice({
  special,
  value,
  onChange,
  mayChangePrice,
  f,
  currency,
}: {
  special: SpecialPrice;
  value: SpecialChoice;
  onChange: (v: SpecialChoice) => void;
  mayChangePrice: boolean;
  f: OrderFormat;
  currency: string;
}) {
  const t = useTranslations("OrderChanges.special");
  const ids = useId();
  const options: SpecialChoice["kind"][] = mayChangePrice
    ? ["recalculate", "keep", "new"]
    : ["recalculate", "keep"];
  return (
    <fieldset className="flex flex-col gap-1 rounded-lg border p-3" data-testid="special-price">
      <legend className="px-1 text-sm font-medium">
        {t("intro", {
          amount: f.money(special.amount),
          days: special.days,
          percent: f.percent(special.percentBp),
        })}
      </legend>
      {options.map((kind) => (
        <label key={kind} className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="radio"
            name={`${ids}-special`}
            checked={value.kind === kind}
            onChange={() =>
              onChange(kind === "new" ? { kind, amount: "", reason: "" } : { kind })
            }
          />
          {t(kind)}
        </label>
      ))}
      {value.kind === "new" && (
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={t("amount")} htmlFor={`${ids}-amount`}>
            <input
              id={`${ids}-amount`}
              inputMode="decimal"
              className={inputClass}
              value={value.amount}
              onChange={(e) => onChange({ ...value, amount: e.target.value })}
            />
          </Field>
          <Field label={t("reason")} htmlFor={`${ids}-reason`}>
            <input
              id={`${ids}-reason`}
              className={inputClass}
              maxLength={500}
              value={value.reason}
              onChange={(e) => onChange({ ...value, reason: e.target.value })}
            />
          </Field>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {value.kind === "recalculate" ? t("recalculateNote") : value.kind === "keep" ? t("keepNote") : t("newNote")}
      </p>
      <span className="sr-only">{currency}</span>
    </fieldset>
  );
}

// ------------------------------------------------------------ add products

type Chosen = { productId: string; name: string; type: AddOption["type"]; quantity: number };

function AddBody(p: Inner) {
  const t = useTranslations("OrderChanges");
  const ids = useId();
  const addKeys = searchKeys(`${ids}-results`);
  const first = p.order.rentals.find((r) => r.stage !== "canceled") ?? p.order.rentals[0];
  // A press that may have been saved: opened again, the window shows it as it
  // was sent, and it can only be sent again or left for a new one.
  const press = p.addPress?.orderId === p.order.id ? p.addPress : null;
  const locked = press?.locked === true;
  const [startsAt, setStart] = useState(
    (locked ? press.startsAt : first?.pickupAt) ?? p.now.toISOString(),
  );
  const [endsAt, setEnd] = useState(
    (locked ? press.endsAt : first?.returnAt) ??
      new Date(p.now.getTime() + 86_400_000).toISOString(),
  );
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<Chosen[]>(locked ? press.chosen : []);
  const valid = Date.parse(endsAt) > Date.parse(startsAt);
  const options = usePreview<{ products: AddOption[] }>(
    valid ? () => addOptions(p.slug, p.order.id, startsAt, endsAt) : null,
    [startsAt, endsAt],
  );
  const asked = chosen.map((c) => ({
    productId: c.productId,
    quantity: c.quantity,
    startsAt,
    endsAt,
  }));
  // Issue 234: a Confirm refused total_changed previews again.
  const [round, setRound] = useState(0);
  const preview = usePreview<{
    total: number;
    deposit: number;
    depositAfter: DepositAfter | null;
  }>(
    asked.length > 0 && valid ? () => previewAdd(p.slug, p.order.id, asked) : null,
    [JSON.stringify(asked), round],
  );
  const added = preview.value ?? (locked ? press.figures : null);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (options.value?.products ?? []).filter(
      (o) => q === "" || o.name.toLowerCase().includes(q),
    );
  }, [options.value, search]);
  const add = (o: AddOption) =>
    setChosen((c) =>
      c.some((x) => x.productId === o.productId)
        ? c.map((x) => (x.productId === o.productId ? { ...x, quantity: x.quantity + 1 } : x))
        : [...c, { productId: o.productId, name: o.name, type: o.type, quantity: 1 }],
    );
  return (
    <>
      {locked && (
        <div data-testid="add-locked" className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
          <p>{t("add.locked")}</p>
          <Button
            type="button"
            variant="outline"
            className="h-11 self-start sm:h-8"
            disabled={p.busy}
            onClick={() => {
              p.setAddPress(null);
              p.setRefusal(null);
              setChosen([]);
            }}
          >
            {t("add.startNew")}
          </Button>
        </div>
      )}
      <fieldset disabled={locked} className="contents">
      <div className="flex flex-wrap gap-3">
        <DateTimePicker
          id={`${ids}-start`}
          label={t("dates.pickup")}
          value={startsAt}
          timeZone={p.order.timeZone}
          stepMinutes={p.timeStepMinutes}
          onChange={setStart}
        />
        <DateTimePicker
          id={`${ids}-end`}
          label={t("dates.return")}
          value={endsAt}
          timeZone={p.order.timeZone}
          stepMinutes={p.timeStepMinutes}
          onChange={setEnd}
        />
      </div>
      {!valid && <p className="text-sm text-destructive">{t("dates.endAfterStart")}</p>}
      <Field label={t("add.search")} htmlFor={`${ids}-search`}>
        <input
          id={`${ids}-search`}
          type="search"
          className={inputClass}
          value={search}
          placeholder={t("add.searchPlaceholder")}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={addKeys.onInputKeyDown}
        />
      </Field>
      <ul
        id={`${ids}-results`}
        className="flex max-h-56 flex-col gap-1 overflow-y-auto"
        aria-label={t("add.results")}
        onKeyDown={(e) =>
          addKeys.onListKeyDown(
            e,
            document.getElementById(`${ids}-search`) as HTMLInputElement | null,
          )
        }
      >
        {shown.map((o) => (
          <li key={o.productId}>
            <button
              type="button"
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md border px-2 text-left text-sm hover:bg-muted disabled:opacity-50"
              disabled={o.free !== null && o.free < 1}
              onClick={() => add(o)}
            >
              <span>{o.name}</span>
              <span className="text-xs text-muted-foreground">
                {o.free === null ? t("add.service") : t("add.free", { count: o.free })}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {chosen.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label={t("add.chosen")}>
          {chosen.map((c) => (
            <li key={c.productId} className="flex items-center gap-2 text-sm">
              <span className="flex-1">{c.name}</span>
              <label className="sr-only" htmlFor={`${ids}-q-${c.productId}`}>
                {t("add.quantity", { name: c.name })}
              </label>
              <input
                id={`${ids}-q-${c.productId}`}
                type="number"
                min={1}
                max={200}
                className={cn(inputClass, "w-20")}
                value={c.quantity}
                onChange={(e) => {
                  const n = Math.max(1, Math.min(200, Math.trunc(Number(e.target.value)) || 1));
                  setChosen((all) =>
                    all.map((x) => (x.productId === c.productId ? { ...x, quantity: n } : x)),
                  );
                }}
              />
              <Button
                type="button"
                variant="ghost"
                className="h-11 sm:h-8"
                onClick={() => setChosen((all) => all.filter((x) => x.productId !== c.productId))}
              >
                {t("add.remove")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      </fieldset>
      {preview.value && (
        <div data-testid="add-preview" className="flex flex-col gap-1 rounded-lg border p-3">
          <Row label={t("add.total")} value={p.f.money(preview.value.total)} strong />
          {preview.value.depositAfter ? (
            // The deposit rule: the order's deposit once this is added, and
            // what of it is still to pay.
            <DepositSentence
              after={preview.value.depositAfter}
              f={p.f}
              testId="add-deposit"
            />
          ) : (
            preview.value.deposit > 0 && (
              <Row label={t("add.deposit")} value={p.f.money(preview.value.deposit)} />
            )
          )}
        </div>
      )}
      {/* Of a press that may have been saved, a new look at the stock says nothing. */}
      {!locked && <PreviewRefusal p={preview} order={p.order} />}
      <PreviewRefusal p={options} order={p.order} />
      <Footer
        label={t("add.confirm")}
        busy={p.busy}
        disabled={!added || !valid}
        testId="add-confirm"
        onBack={p.onClose}
        onConfirm={() =>
          added &&
          p.submit(async () => {
            const sent = pressOf(
              press,
              {
                orderId: p.order.id,
                asked,
                chosen,
                startsAt,
                endsAt,
                figures: { total: added.total, deposit: added.deposit },
              },
              () => crypto.randomUUID(),
            );
            p.setAddPress(sent);
            // An answer that is lost is an answer here: the press must know.
            const result = await answered(
              () =>
                confirmOnce(
                  () =>
                    addProducts(
                      p.slug,
                      p.order.id,
                      sent.asked,
                      { total: added.total, deposit: added.deposit },
                      sent.key,
                    ),
                  () => setRound((n) => n + 1),
                ),
              NO_ANSWER as unknown as ActionResult,
            );
            p.setAddPress(pressAfter(sent, result));
            return result;
          })
        }
      />
    </>
  );
}

// ------------------------------------------------------------ coupon

function CouponBody(p: Inner) {
  const t = useTranslations("OrderChanges");
  const ids = useId();
  const [code, setCode] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  // Issues 133 and 230: previewed again after a Confirm refused
  // status_changed or total_changed.
  const [round, setRound] = useState(0);
  const preview = usePreview<{ total: number; was: number; applied: boolean; pricedAs: PricedAs }>(
    asked !== null ? () => previewCoupon(p.slug, p.order.id, asked) : null,
    [asked, round],
  );
  const x = preview.value;
  return (
    <>
      <p className="text-sm text-muted-foreground">{t("coupon.help")}</p>
      <Field label={t("coupon.code")} htmlFor={`${ids}-code`}>
        <div className="flex gap-2">
          <input
            id={`${ids}-code`}
            className={cn(inputClass, "flex-1 uppercase")}
            value={code}
            autoComplete="off"
            onChange={(e) => {
              setCode(e.target.value);
              setAsked(null);
            }}
          />
          <Button
            type="button"
            variant="outline"
            className="h-11 sm:h-9"
            onClick={() => setAsked(code)}
          >
            {t("coupon.check")}
          </Button>
        </div>
      </Field>
      {x && (
        <div data-testid="coupon-preview" className="flex flex-col gap-1 rounded-lg border p-3">
          <Row label={t("dates.was")} value={p.f.money(x.was)} />
          <Row label={t("dates.now")} value={p.f.money(x.total)} strong />
          {!x.applied && code.trim() !== "" && (
            <p className="text-xs text-muted-foreground">{t("coupon.notApplied")}</p>
          )}
        </div>
      )}
      <PreviewRefusal p={preview} order={p.order} />
      <Footer
        label={code.trim() === "" ? t("coupon.remove") : t("coupon.confirm")}
        busy={p.busy}
        disabled={asked === null || asked !== code || !x}
        testId="coupon-confirm"
        onBack={p.onClose}
        onConfirm={() =>
          x &&
          p.submit(() =>
            confirmOnce(
              () =>
                swapCoupon(p.slug, p.order.id, code, x.pricedAs, {
                  total: x.total,
                  was: x.was,
                  applied: x.applied,
                }),
              () => setRound((n) => n + 1),
            ),
          )
        }
      />
    </>
  );
}

// ------------------------------------------------------------ reserve or hold

/**
 * Reserve or Hold of a draft (issue 119): the draft priced again, its
 * discounts decided again. The page opens this only when that changed
 * something (lib/reserve-at-once.ts; Mark, 25 Dec 2026). Confirm sends the
 * figures shown; refused status_changed or total_changed, it previews again
 * and waits for staff's next Confirm.
 */
function ReserveBody(p: Inner & { how: "hold" | "reserve" }) {
  const t = useTranslations("OrderChanges");
  const [round, setRound] = useState(0);
  const preview = usePreview<{
    total: number;
    was: number;
    couponOff: boolean;
    pricedAs: PricedAs;
    seenWas: ReserveSeen;
    seen: ReserveSeen;
  }>(
    () => previewReserve(p.slug, p.order.id),
    [p.how, round],
  );
  const x = preview.value;
  return (
    <>
      {x && (
        <PriceNow
          f={p.f}
          now={x.total}
          was={p.open?.initial?.shown?.total ?? x.was}
          couponOff={x.couponOff}
          seen={{ was: p.open?.initial?.shown?.seen ?? x.seenWas, now: x.seen }}
        />
      )}
      <PreviewRefusal p={preview} order={p.order} />
      <Footer
        label={
          x
            ? t(p.how === "hold" ? "reserve.holdConfirm" : "reserve.confirm", {
                amount: p.f.money(x.total),
              })
            : t(p.how === "hold" ? "reserve.holdTitle" : "reserve.title")
        }
        busy={p.busy}
        disabled={!x}
        testId="reserve-confirm"
        onBack={p.onClose}
        onConfirm={() =>
          x &&
          p.submit(() =>
            confirmOnce(
              () =>
                reserveOrHold(p.slug, p.order.id, p.how, x.pricedAs, {
                  total: x.total,
                  was: x.was,
                  couponOff: x.couponOff,
                  seen: x.seen,
                }),
              () => setRound((n) => n + 1),
            ),
          )
        }
      />
    </>
  );
}

/** What changed since the draft was saved: the price, a bike's part of it, the deposit, the VAT, the coupon. */
export function PriceNow({
  f,
  now,
  was,
  couponOff,
  seen,
}: {
  f: OrderFormat;
  now: number;
  was: number;
  couponOff: boolean;
  seen: { was: ReserveSeen; now: ReserveSeen };
}) {
  const t = useTranslations("OrderChanges");
  const { deposit, lines, vat } = seenChanges(seen.was, seen.now);
  // The one bike that moved with the total is said by the total.
  const named = now !== was && lines.length === 1 ? [] : lines;
  return (
    <div data-testid="reserve-preview" className="flex flex-col gap-1">
      {now !== was && (
        <p>{t("reserve.priceNow", { now: f.money(now), was: f.money(was) })}</p>
      )}
      {named.map((l) => (
        <p key={`${l.name}${l.at}${l.was}${l.now}`} className="text-sm">
          {t(l.at === null ? "reserve.lineNow" : "reserve.periodNow", {
            name: l.name,
            date: l.at === null ? "" : f.date(new Date(l.at).toISOString()),
            now: f.money(l.now),
            was: f.money(l.was),
          })}
        </p>
      ))}
      {deposit && (
        <p>{t("reserve.depositNow", { now: f.money(deposit.now), was: f.money(deposit.was) })}</p>
      )}
      {vat && <p>{t("reserve.vatChanged")}</p>}
      {couponOff && <p className="text-sm text-muted-foreground">{t("reserve.couponOff")}</p>}
    </div>
  );
}
