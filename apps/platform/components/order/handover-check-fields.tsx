"use client";

import {
  useCallback,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
} from "react";
import { useLocale, useTranslations } from "next-intl";
import { describedBy, inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import { formatDistance, parseDistance, toKm } from "@/lib/distance";
import {
  drivenBetween,
  entryOf,
  fuelDifference,
  handoverChecks,
  loadsAgain,
  lowerAsked,
  maxReason,
  odometerStays,
  startChecks,
  typedReading,
  typedReadings,
  type CheckRecord,
  type ChecksAction,
  type ChecksState,
  type HandoverSetup,
  type HandoverVehicle,
} from "@/lib/handover-checks";
import { answered } from "@/lib/no-answer";
import type { RefusalAnswer } from "@/lib/order-refusals";
import { sliderPress, stopAt } from "@/lib/slider-press";
import { cn } from "@/lib/utils";
import { Plate } from "./bits";
import { useHandoverWords } from "./handover-words";

/** The readings of a pickup or a return: their state and how to change it. */
export type HandoverChecks = {
  state: ChecksState;
  dispatch: Dispatch<ChecksAction>;
  /** Reads the shop's unit and the vehicles again; what was typed stays. */
  reload: () => void;
};

/**
 * The state behind HandoverCheckFields, for one opening of a dialog. `load`
 * asks the server for the shop's unit and the vehicles' last readings.
 * `refused()` takes the database's answer: a lower reading is asked about,
 * and after a try_again the unit is loaded before anything is sent again.
 * `subject`: whose readings they are, where that can change while the dialog
 * is open (a swap's new vehicle); for another one the fields start again.
 */
export function useHandoverChecks(
  load: () => Promise<HandoverSetup | null>,
  subject: string | null = null,
): HandoverChecks & { refused: (refusal: RefusalAnswer) => void } {
  const [state, dispatch] = useReducer(handoverChecks, startChecks);
  const latest = useRef(load);
  const asked = useRef(0);
  useEffect(() => {
    latest.current = load;
  });
  const reload = useCallback(() => {
    const mine = ++asked.current;
    dispatch({ type: "loading" });
    void answered(() => latest.current(), null).then((setup) => {
      // Only the last one asked for counts.
      if (mine !== asked.current) return;
      dispatch(setup ? { type: "loaded", setup } : { type: "loadFailed" });
    });
  }, []);
  useEffect(() => {
    dispatch({ type: "reset" });
    reload();
  }, [reload, subject]);
  const refused = useCallback(
    (refusal: RefusalAnswer) => {
      dispatch({ type: "refused", refusal });
      if (loadsAgain(refusal.reason)) reload();
    },
    [reload],
  );
  return { state, dispatch, reload, refused };
}

/**
 * The odometer and fuel of each vehicle handed over ("out") or coming back
 * ("in"), in the pickup and Return dialogs (check-out PR 2; docs/phase-1b-plan.md
 * §13). A vehicle line with no unit, and gear, get nothing. `at` is the
 * return's time where staff picked one: a reading dated before the vehicle's
 * latest one is not asked about. A swap has two of these, each with its own
 * `title` and its vehicle's name (`named`).
 */
export function HandoverCheckFields({
  kind,
  checks: { state, dispatch, reload },
  at = null,
  title,
  named = kind === "out",
  compared = kind === "in",
}: {
  kind: "out" | "in";
  checks: HandoverChecks;
  at?: Date | null;
  /** Instead of "Check-out" or "Check-in". */
  title?: string;
  /** Says the vehicle's name and plate above its fields. */
  named?: boolean;
  /** Shows out, in and driven side by side. */
  compared?: boolean;
}) {
  const t = useTranslations("HandoverChecks");
  const locale = useLocale();
  const { phase, setup, unitChanged } = state;
  const heading = title ?? t(kind === "out" ? "checkOut" : "checkIn");
  if (phase === "ready" && setup?.vehicles.length === 0 && !state.vehiclesChanged)
    return null;
  return (
    <section
      data-testid="handover-check"
      data-kind={kind}
      data-phase={phase}
      aria-label={heading}
      className="mt-4 rounded-lg border p-3 text-sm"
    >
      <h3 className="font-medium">{heading}</h3>
      {phase === "loading" && (
        <p role="status" className="mt-1 text-muted-foreground">
          {t("loading")}
        </p>
      )}
      {phase === "failed" && (
        <div role="alert" className="mt-1">
          <p className="text-destructive">{t("loadFailed")}</p>
          <Button type="button" variant="outline" className="mt-2 h-11 sm:h-9" onClick={reload}>
            {t("loadAgain")}
          </Button>
        </div>
      )}
      {unitChanged && (
        <Notice testId="unit-changed">
          {t("unitChanged", { from: unitChanged.from, to: unitChanged.to })}
        </Notice>
      )}
      {state.vehiclesChanged && <Notice testId="vehicles-changed">{t("vehiclesChanged")}</Notice>}
      {setup && (
        <ul className="flex flex-col divide-y">
          {setup.vehicles.map((v) => (
            <li key={v.rentalId} className="py-3 last:pb-0">
              <VehicleFields
                named={named}
                compared={compared}
                vehicle={v}
                state={state}
                dispatch={dispatch}
                at={at}
              />
            </li>
          ))}
        </ul>
      )}
      {state.generalAsk && (
        <Question
          testId="lower-general"
          words={t("lowerGeneral", {
            typed: typedReadings(state)
              .map((km) => formatDistance(km, setup!.unit, locale))
              .join(", "),
          })}
          yes={t("lowerGeneralYes")}
          checked={state.generalYes}
          onChange={(yes) => dispatch({ type: "general", yes })}
          focus
        />
      )}
    </section>
  );
}

function VehicleFields({
  named,
  compared,
  vehicle: v,
  state,
  dispatch,
  at,
}: {
  named: boolean;
  compared: boolean;
  vehicle: HandoverVehicle;
  state: ChecksState;
  dispatch: Dispatch<ChecksAction>;
  at: Date | null;
}) {
  const t = useTranslations("HandoverChecks");
  const locale = useLocale();
  const id = useId();
  const { unit } = state.setup!;
  const entry = entryOf(state, v.rentalId);
  const edit = (patch: Extract<ChecksAction, { type: "edit" }>["patch"]) =>
    dispatch({ type: "edit", rentalId: v.rentalId, patch });
  // A reading half typed is always lower: the question waits for a pause.
  const [typing, setTyping] = useState(0);
  useEffect(() => {
    if (typing === 0) return;
    const timer = setTimeout(() => setTyping(0), 600);
    return () => clearTimeout(timer);
  }, [typing]);
  const invalid = parseDistance(entry.odometer) === "invalid";
  const last = formatDistance(v.currentKm, unit, locale);
  return (
    <div data-testid={`handover-check-${v.rentalId}`} className="flex flex-col gap-3">
      {named && (
        <p data-testid="handover-vehicle" className="flex flex-wrap items-center gap-1.5 font-medium">
          {v.name}
          {v.plate && <Plate>{v.plate}</Plate>}
        </p>
      )}
      {!entry.noReading && (
        <div>
          <label htmlFor={`${id}-km`} className="mb-1 block font-medium">
            {t("odometer", { unit })}
          </label>
          <input
            id={`${id}-km`}
            data-testid="odometer"
            className={inputClass}
            inputMode="decimal"
            autoComplete="off"
            value={entry.odometer}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy(`${id}-km`, { help: true, error: invalid })}
            onChange={(e) => {
              setTyping((n) => n + 1);
              edit({ odometer: e.target.value });
            }}
          />
          <p id={`${id}-km-help`} className="mt-1 text-xs text-muted-foreground">
            {t("lastReading", { reading: last })}
          </p>
          {invalid && (
            <p id={`${id}-km-error`} className="mt-1 text-xs text-destructive">
              {t("odometerInvalid")}
            </p>
          )}
          {typing === 0 && lowerAsked(state, v.rentalId, at) && (
            <Question
              testId="lower-reading"
              words={t("lower", {
                typed: formatDistance(toKm(typedReading(entry)!, unit), unit, locale),
                current: last,
              })}
              yes={t("lowerYes")}
              checked={entry.confirmLower}
              onChange={(confirmLower) => edit({ confirmLower })}
              focus={entry.asked}
            />
          )}
        </div>
      )}
      <div>
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            className="size-5"
            data-testid="no-reading"
            checked={entry.noReading}
            onChange={(e) => edit({ noReading: e.target.checked })}
          />
          {t("noReading")}
        </label>
        {odometerStays(state, v.rentalId) && (
          <div className="mb-3">
            <Notice testId="odometer-stays">{t("odometerStays", { current: last })}</Notice>
          </div>
        )}
        {entry.noReading && (
          <>
            <label htmlFor={`${id}-why`} className="mb-1 block font-medium">
              {t("reason")}
            </label>
            <input
              id={`${id}-why`}
              data-testid="no-reading-reason"
              className={inputClass}
              maxLength={maxReason}
              value={entry.reason}
              onChange={(e) => edit({ reason: e.target.value })}
            />
          </>
        )}
      </div>
      <FuelSlider value={entry.fuel} onChange={(fuel) => edit({ fuel })} />
      {compared && <Comparison out={v.out} back={typedRecord(state, v.rentalId)} noReading={entry.noReading} />}
    </div>
  );
}

/** What is typed so far, as the record it would become (for the comparison). */
function typedRecord(state: ChecksState, rentalId: string): CheckRecord {
  const entry = entryOf(state, rentalId);
  const typed = typedReading(entry);
  const { unit } = state.setup!;
  return {
    km: typed === null ? null : toKm(typed, unit),
    typed,
    unit: typed === null ? null : unit,
    fuel: entry.fuel,
    reason: null,
    at: "",
    by: null,
  };
}

/**
 * Nine stops, Empty to Full. Until it is touched it says so and its handle is
 * faint; a tap on Empty (where the handle rests) counts as a touch too. Only
 * the slider itself is touched: the word beside it is its name, not a label
 * (a tap on a label clicks its control). What a tap or a scroll that starts
 * on it means: lib/slider-press.ts.
 */
function FuelSlider({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const t = useTranslations("HandoverChecks");
  const words = useHandoverWords();
  const id = useId();
  const slider = useRef<HTMLInputElement>(null);
  const [press] = useState(sliderPress);
  useEffect(() => {
    const elsewhere = (e: PointerEvent) => press.elsewhere(e.type === "pointerup");
    const events = ["pointerdown", "pointermove", "pointerup"] as const;
    for (const type of events) window.addEventListener(type, elsewhere);
    return () => {
      for (const type of events) window.removeEventListener(type, elsewhere);
    };
  }, [press]);
  const level = value === null ? t("notTouched") : words.fuel(value);
  return (
    <div>
      <div className="flex min-h-11 items-center justify-between gap-3">
        <span id={id} className="font-medium">
          {t("fuel")}
        </span>
        <span className="flex items-center gap-2">
          <span
            data-testid="fuel-level"
            className={value === null ? "text-muted-foreground italic" : "font-medium"}
          >
            {level}
          </span>
          {value !== null && (
            <Button
              type="button"
              variant="outline"
              className="h-11 sm:h-8"
              data-testid="fuel-clear"
              onClick={() => {
                onChange(null);
                // This button goes: the focus stays with the fuel.
                slider.current?.focus();
              }}
            >
              {t("clear")}
            </Button>
          )}
        </span>
      </div>
      <input
        ref={slider}
        aria-labelledby={id}
        data-testid="fuel"
        type="range"
        min={0}
        max={8}
        step={1}
        value={value ?? 0}
        aria-valuetext={level}
        className={cn("h-11 w-full touch-pan-y accent-primary", value === null && "opacity-40 grayscale")}
        onPointerDown={(e) => press.down(value, e.button === 0)}
        onPointerCancel={() => onChange(press.cancel())}
        onTouchEnd={() => press.elsewhere(false)}
        onTouchCancel={() => press.elsewhere(false)}
        onChange={(e) => {
          if (press.change()) onChange(Number(e.target.value));
        }}
        // Not onClick: a finger's tap where the handle rests changes nothing
        // and gives a range no click.
        onPointerUp={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const level = press.up(stopAt(e.clientX, box, 8));
          if (level !== null) onChange(level);
        }}
        onKeyDown={(e) => {
          press.key();
          if (value === null && ["Home", "ArrowLeft", "ArrowDown", "PageDown"].includes(e.key))
            onChange(0);
        }}
      />
      <div aria-hidden className="flex justify-between text-xs text-muted-foreground">
        <span>{t("empty")}</span>
        <span>{t("full")}</span>
      </div>
    </div>
  );
}

/** Return: out, in and driven side by side, and the fuel. No money. */
function Comparison({
  out,
  back,
  noReading,
}: {
  out: CheckRecord | null;
  back: CheckRecord;
  noReading: boolean;
}) {
  const t = useTranslations("HandoverChecks");
  const words = useHandoverWords();
  const difference = fuelDifference(out, back);
  const cell = (label: string, value: string) => (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>{" "}
      <dd className="font-medium break-words tabular-nums">{value}</dd>{" "}
    </div>
  );
  const fuel = (level: number | null | undefined) =>
    level == null ? t("fuelNotRecorded") : words.fuel(level);
  return (
    <div data-testid="comparison" className="flex flex-col gap-2 rounded-md bg-muted/50 p-2">
      <dl className="grid grid-cols-3 gap-2">
        {cell(t("out"), words.reading(out))}
        {cell(t("in"), noReading ? t("noReading") : back.km === null ? "–" : words.reading(back))}
        {cell(
          t("driven"),
          noReading
            ? t("noCheckIn")
            : back.km === null
              ? "–"
              : words.driven(drivenBetween(out, back)),
        )}
      </dl>
      <dl className="grid grid-cols-3 gap-2">
        {cell(t("fuelOut"), fuel(out?.fuel))}
        {cell(t("fuelIn"), fuel(back.fuel))}
        {difference !== null &&
          cell(
            t("fuelChange"),
            difference === 0
              ? t("fuelSame")
              : t(difference < 0 ? "fuelLower" : "fuelHigher", { count: Math.abs(difference) }),
          )}
      </dl>
    </div>
  );
}

function Notice({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <p
      role="alert"
      data-testid={testId}
      className="mt-2 rounded-md border border-highlight-border bg-highlight px-3 py-2 text-highlight-foreground"
    >
      {children}
    </p>
  );
}

/**
 * "Are you sure?" with its tick. Asked by the database after Confirm
 * (`focus`), it is brought into view: the button may be a screen below.
 */
function Question({
  testId,
  words,
  yes,
  checked,
  onChange,
  focus,
}: {
  testId: string;
  words: string;
  yes: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  focus: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    box.current?.scrollIntoView({ block: "center" });
    box.current?.focus({ preventScroll: true });
  }, [focus, words]);
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="alert"
      data-testid={testId}
      className="mt-2 rounded-md border border-highlight-border bg-highlight px-3 py-2 text-highlight-foreground"
    >
      <p>{words}</p>
      <label className="flex min-h-11 items-center gap-2 font-medium">
        <input
          type="checkbox"
          className="size-5"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        {yes}
      </label>
    </div>
  );
}
