import { maxOdometer, parseDistance, showsSame, toKm, withUnit, type DistanceUnit } from "./distance";
import type { RefusalAnswer } from "./order-refusals";

/**
 * What staff enter about a vehicle when it is handed over and when it comes
 * back: the odometer, the fuel, or why there is no reading (check-out PR 2;
 * docs/phase-1b-plan.md §13). Pure: the pickup and Return dialogs keep their
 * state in handoverChecks(), the server actions build the database's request
 * with checkRequest(), and the order page works out "Driven" here.
 *
 * The database (pick_up(), return_rental(), migration 20270101001800) judges
 * every request again: what is asked here only saves staff a refusal.
 */

/** One hand-over as the database recorded it (platform.inspections). */
export type CheckRecord = {
  /** The record's own id, where it can be corrected (the order page). */
  id?: string;
  /** Written by Correct reading: `by` is who corrected it. */
  corrected?: boolean;
  km: number | null;
  /** The reading as typed, in `unit`. */
  typed: number | null;
  unit: DistanceUnit | null;
  /** Eighths, 0 to 8; null: not recorded. */
  fuel: number | null;
  /** Why there is no reading; null beside a null `km`: nobody said. */
  reason: string | null;
  at: string;
  /** Who: a name, "" for a member with none, null for someone no longer in the team. */
  by: string | null;
};

/** A vehicle to hand over, or coming back. One with no unit is not listed. */
export type HandoverVehicle = {
  rentalId: string;
  unitId: string;
  name: string | null;
  plate: string | null;
  currentKm: number;
  /** When its latest live reading was taken (a return's own question). */
  lastReadingAt: string | null;
  /** Its check-out record (a return's comparison). */
  out: CheckRecord | null;
  /** What the fields start from (Correct reading: the record's own values). */
  start?: Pick<CheckEntry, "odometer" | "noReading" | "reason" | "fuel">;
  /** The record being corrected has a reading (Correct reading). */
  hadReading?: boolean;
};

export type HandoverSetup = { unit: DistanceUnit; vehicles: HandoverVehicle[] };

/** One vehicle's fields, as typed. */
export type CheckEntry = {
  odometer: string;
  noReading: boolean;
  reason: string;
  /** Null: nobody touched the slider, or it was cleared. */
  fuel: number | null;
  /** The tick under "lower than the current reading". */
  confirmLower: boolean;
  /** The database asked: the return's date no longer excuses it. */
  asked: boolean;
};

const blank: CheckEntry = {
  odometer: "",
  noReading: false,
  reason: "",
  fuel: null,
  confirmLower: false,
  asked: false,
};

export type ChecksState = {
  phase: "loading" | "ready" | "failed";
  setup: HandoverSetup | null;
  /** By rental id. */
  entries: Record<string, CheckEntry>;
  /** The shop's unit changed while the dialog was open. */
  unitChanged: { from: DistanceUnit; to: DistanceUnit } | null;
  /** The vehicles on the order are not the ones the dialog showed. */
  vehiclesChanged: boolean;
  /** lower_reading came without the vehicle: asked in general words. */
  generalAsk: boolean;
  generalYes: boolean;
};

export const startChecks: ChecksState = {
  phase: "loading",
  setup: null,
  entries: {},
  unitChanged: null,
  vehiclesChanged: false,
  generalAsk: false,
  generalYes: false,
};

export type ChecksAction =
  /** Another vehicle altogether (a swap to another one): nothing typed is kept. */
  | { type: "reset" }
  | { type: "loading" }
  | { type: "loaded"; setup: HandoverSetup }
  | { type: "loadFailed" }
  | {
      type: "edit";
      rentalId: string;
      patch: Partial<Omit<CheckEntry, "asked">>;
    }
  | { type: "refused"; refusal: RefusalAnswer }
  | { type: "general"; yes: boolean };

/** Refusals the dialog answers itself: it stays open, with everything typed. */
export function staysOpen(reason: string): boolean {
  return reason === "try_again" || reason === "no_answer" || asksAboutReadings(reason);
}

/** Of those, the ones the fields put in words themselves. */
export function asksAboutReadings(reason: string): boolean {
  return (
    reason === "lower_reading" ||
    reason === "check_missing" ||
    reason === "check_mismatch"
  );
}

/**
 * Refusals after which the shop's unit and the vehicles are loaded again.
 * Not after no answer: the vehicle may be out by now, and its fields would go.
 */
export function loadsAgain(reason: string): boolean {
  return staysOpen(reason) && reason !== "lower_reading" && reason !== "no_answer";
}

export function handoverChecks(
  state: ChecksState,
  action: ChecksAction,
): ChecksState {
  switch (action.type) {
    case "reset":
      return startChecks;
    case "loading":
      return { ...state, phase: "loading" };
    case "loadFailed":
      return { ...state, phase: "failed" };
    case "loaded":
      return loaded(state, action.setup);
    case "edit": {
      const { rentalId, patch } = action;
      const entry = entryOf(state, rentalId);
      // Another reading is another question.
      const another = "odometer" in patch || "noReading" in patch;
      return {
        ...state,
        entries: {
          ...state.entries,
          [rentalId]: {
            ...entry,
            ...(another ? { confirmLower: false } : null),
            ...patch,
          },
        },
        ...(another ? { generalAsk: false, generalYes: false } : null),
      };
    }
    case "general":
      return { ...state, generalYes: action.yes };
    case "refused":
      return refusedWith(state, action.refusal);
  }
}

function loaded(state: ChecksState, setup: HandoverSetup): ChecksState {
  const before = state.setup;
  const unitChanged =
    before && before.unit !== setup.unit
      ? { from: before.unit, to: setup.unit }
      : null;
  let moved = false;
  const entries: Record<string, CheckEntry> = {};
  for (const v of setup.vehicles) {
    const was = before?.vehicles.find((b) => b.rentalId === v.rentalId);
    const entry = state.entries[v.rentalId];
    if (!entry || (was && was.unitId !== v.unitId)) {
      entries[v.rentalId] = { ...blank, ...v.start };
      continue;
    }
    const otherKm = was !== undefined && was.currentKm !== v.currentKm;
    moved ||= otherKm;
    entries[v.rentalId] = {
      ...entry,
      // Never converted: a number typed for one unit is typed again.
      odometer: unitChanged ? "" : entry.odometer,
      confirmLower: entry.confirmLower && !otherKm && !unitChanged,
    };
  }
  const key = (s: HandoverSetup) =>
    s.vehicles
      .map((v) => `${v.rentalId}:${v.unitId}`)
      .sort()
      .join();
  return {
    ...state,
    phase: "ready",
    setup,
    entries,
    unitChanged: unitChanged ?? state.unitChanged,
    vehiclesChanged:
      state.vehiclesChanged || (before !== null && key(before) !== key(setup)),
    generalYes: state.generalYes && !moved && !unitChanged,
  };
}

function refusedWith(state: ChecksState, refusal: RefusalAnswer): ChecksState {
  if (refusal.reason !== "lower_reading" || !state.setup) return state;
  const { rental_id: rentalId, current } = refusal;
  const vehicle = state.setup.vehicles.find((v) => v.rentalId === rentalId);
  if (vehicle && typeof current === "number") {
    const next: ChecksState = {
      ...state,
      setup: {
        ...state.setup,
        vehicles: state.setup.vehicles.map((v) =>
          v === vehicle ? { ...v, currentKm: current } : v,
        ),
      },
      entries: {
        ...state.entries,
        [vehicle.rentalId]: {
          ...entryOf(state, vehicle.rentalId),
          asked: true,
          confirmLower: false,
        },
      },
    };
    if (lowerAsked(next, vehicle.rentalId)) return next;
  }
  // No vehicle or no figure (two rentals on one vehicle): never a dead end.
  return { ...state, generalAsk: true, generalYes: false };
}

export function entryOf(state: ChecksState, rentalId: string): CheckEntry {
  return state.entries[rentalId] ?? blank;
}

/** The reading typed, in the shop's unit; null when there is none to send. */
export function typedReading(entry: CheckEntry): number | null {
  if (entry.noReading) return null;
  const value = parseDistance(entry.odometer);
  return typeof value === "number" ? value : null;
}

/** Every reading typed, in km: what the question about all of them names. */
export function typedReadings(state: ChecksState): number[] {
  const { setup } = state;
  return (setup?.vehicles ?? []).flatMap(({ rentalId }) => {
    const typed = typedReading(entryOf(state, rentalId));
    return typed === null ? [] : [toKm(typed, setup!.unit)];
  });
}

/**
 * Is this vehicle's reading asked about? Lower than its current one (a number
 * that shows the same is that very reading, showsSame()), unless the return is dated strictly before its latest reading (the writer's own
 * rule: such a reading is only logged). `at` null: now.
 */
export function lowerAsked(
  state: ChecksState,
  rentalId: string,
  at: Date | null = null,
): boolean {
  const vehicle = state.setup?.vehicles.find((v) => v.rentalId === rentalId);
  const entry = entryOf(state, rentalId);
  const typed = typedReading(entry);
  if (!state.setup || !vehicle || typed === null) return false;
  // The record's own reading left as it is (Correct reading): not a new one.
  if (!entry.asked && entry.odometer === vehicle.start?.odometer) return false;
  const { unit } = state.setup;
  const km = toKm(typed, unit);
  if (km >= vehicle.currentKm || showsSame(km, vehicle.currentKm, unit)) return false;
  return (
    entry.asked ||
    at === null ||
    vehicle.lastReadingAt === null ||
    at.getTime() >= Date.parse(vehicle.lastReadingAt)
  );
}

/** May Confirm be pressed, as far as the readings go? Fuel never holds it. */
export function checksReady(state: ChecksState, at: Date | null = null): boolean {
  if (state.phase !== "ready" || !state.setup) return false;
  if (state.generalAsk && !state.generalYes) return false;
  return state.setup.vehicles.every(({ rentalId }) => {
    const entry = entryOf(state, rentalId);
    if (entry.noReading) return entry.reason.trim() !== "";
    if (typedReading(entry) === null) return false;
    return entry.confirmLower || !lowerAsked(state, rentalId, at);
  });
}

/** Correct reading: is anything other than what the record says already? */
export function changesTheRecord(state: ChecksState): boolean {
  return (state.setup?.vehicles ?? []).some(({ rentalId, start }) => {
    if (!start) return true;
    const entry = entryOf(state, rentalId);
    if (entry.fuel !== start.fuel || entry.noReading !== start.noReading) return true;
    return entry.noReading
      ? entry.reason.trim() !== start.reason
      : typedReading(entry) !== typedReading({ ...entry, odometer: start.odometer });
  });
}

/**
 * Correct reading: a record's reading is being turned into "No reading". The
 * vehicle's odometer stays where that reading put it, right or wrong.
 */
export function odometerStays(state: ChecksState, rentalId: string): boolean {
  const vehicle = state.setup?.vehicles.find((v) => v.rentalId === rentalId);
  return vehicle?.hadReading === true && entryOf(state, rentalId).noReading;
}

/**
 * What the fields of Correct reading start from. A reading typed in the unit
 * the shop has since left is never converted: it is typed again.
 */
export function startOf(
  r: Pick<CheckRecord, "typed" | "unit" | "fuel" | "reason">,
  unit: DistanceUnit,
): NonNullable<HandoverVehicle["start"]> {
  return {
    odometer: r.typed !== null && r.unit === unit ? String(r.typed) : "",
    noReading: r.reason !== null,
    reason: r.reason ?? "",
    fuel: r.fuel,
  };
}

/**
 * Which of a swap's two vehicles a refusal is about: the database names it
 * ("check"). Anything else is about both, so neither is a dead end.
 */
export function swapRefusalFor(refusal: RefusalAnswer): ("in" | "out")[] {
  if (refusal.reason === "lower_reading") {
    if (refusal.check === "check_in") return ["in"];
    if (refusal.check === "check_out") return ["out"];
  }
  return ["in", "out"];
}

// ------------------------------------------------------------ what is sent

/** One vehicle's entry as the browser sends it: never km, only what was typed. */
export type SentCheck = {
  rentalId: string;
  odometer: number | null;
  unit: DistanceUnit;
  fuel: number | null;
  confirmLower: boolean;
  /** With a yes: the reading in km that its question named. */
  confirmedKm?: number;
  reason: string | null;
};

/** The entries to send with Confirm; null: no vehicle to read. */
export function checksToSend(
  state: ChecksState,
  at: Date | null = null,
): SentCheck[] | null {
  const { setup } = state;
  if (!setup || setup.vehicles.length === 0) return null;
  return setup.vehicles.map(({ rentalId, currentKm }) => {
    const entry = entryOf(state, rentalId);
    const odometer = typedReading(entry);
    // The general question names no reading, so its yes is about none.
    const general = state.generalAsk && state.generalYes;
    const ticked = entry.confirmLower && lowerAsked(state, rentalId, at);
    return {
      rentalId,
      odometer,
      unit: setup.unit,
      fuel: entry.fuel,
      confirmLower: odometer !== null && (general || ticked),
      ...(ticked && !general ? { confirmedKm: currentKm } : null),
      reason: entry.noReading ? entry.reason.trim() : null,
    };
  });
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** The database's own limit (inspections.no_reading_reason). */
export const maxReason = 200;

/**
 * The database's entry (`checks[]` of pick_up(), with the rental's id;
 * `check_in` of return_rental(), without) from what the browser sent; null:
 * a shape no dialog sends. The km are worked out here, by toKm().
 */
export function checkRequest(
  sent: unknown,
  withRental: boolean,
): Record<string, unknown> | null {
  if (typeof sent !== "object" || sent === null || Array.isArray(sent))
    return null;
  const { rentalId, odometer, unit, fuel, confirmLower, reason } =
    sent as Record<string, unknown>;
  if (typeof rentalId !== "string" || !UUID.test(rentalId)) return null;
  if (unit !== "km" && unit !== "mi") return null;
  if (typeof confirmLower !== "boolean") return null;
  if (
    fuel !== null &&
    !(typeof fuel === "number" && Number.isInteger(fuel) && fuel >= 0 && fuel <= 8)
  )
    return null;
  const rest = {
    ...(withRental ? { rental_id: rentalId } : null),
    ...(fuel === null ? null : { fuel }),
  };
  if (odometer === null) {
    const why = typeof reason === "string" ? reason.trim() : "";
    if (why === "" || why.length > maxReason) return null;
    return { ...rest, no_reading_reason: why };
  }
  if (
    reason !== null ||
    typeof odometer !== "number" ||
    !(odometer >= 0 && odometer <= maxOdometer) ||
    tenth(odometer) !== odometer
  )
    return null;
  return {
    ...rest,
    odometer_km: toKm(odometer, unit),
    odometer_typed: odometer,
    odometer_unit: unit,
    ...(confirmLower ? { confirm_lower: true } : null),
  };
}

/**
 * Sends the entries, and passes a yes on only for the reading it was about:
 * first without it, then, when the database asks about the very reading that
 * the question named, with it. If the vehicle shows another one by now, the
 * database's own question comes back and nothing was written. `checks` are
 * checkRequest()'s, in the order of `sent`. A swap's two are of one rental:
 * the answer's "check" says which, and `names` has theirs in that order.
 *
 * A number that shows the same as the reading asked about (showsSame()) is
 * that reading, and nobody is asked. The database keeps a hand-over's km to
 * the number typed, a tenth of a km below, so it is told yes here.
 */
export async function withYes<
  A extends { ok: boolean } & Record<string, unknown>,
>(
  sent: SentCheck[],
  checks: Record<string, unknown>[],
  send: (checks: Record<string, unknown>[]) => Promise<A>,
  names?: readonly string[],
): Promise<A> {
  const now = checks.map((check, i) => {
    if (typeof sent[i]!.confirmedKm !== "number") return check;
    const asks = { ...check };
    delete asks.confirm_lower;
    return asks;
  });
  for (;;) {
    const answer = await send([...now]);
    if (answer.ok || answer.reason !== "lower_reading") return answer;
    const { current } = answer;
    const meant = sent.findIndex(
      (s, i) =>
        now[i]!.confirm_lower !== true &&
        s.rentalId === answer.rental_id &&
        (!names || names[i] === answer.check) &&
        typeof current === "number" &&
        ((s.confirmLower && s.confirmedKm === current) ||
          (s.odometer !== null && showsSame(toKm(s.odometer, s.unit), current, s.unit))),
    );
    if (meant < 0) return answer;
    now[meant] = { ...now[meant], confirm_lower: true };
  }
}

const tenth = (value: number) => Math.round(value * 10) / 10;

// ------------------------------------------------------------ driven

/** One vehicle of a rental on the order page (two after a swap). */
export type HandoverLine = {
  reservationId: string;
  rentalId: string;
  plate: string | null;
  returned: boolean;
  /** Null: no record at all, which reads as "No reading" for ever. */
  out: CheckRecord | null;
  in: CheckRecord | null;
};

/** A distance in the unit it is shown in, with its km for a sum of two units. */
export type Driven = { value: number; unit: DistanceUnit; km: number };

/**
 * The difference between the two readings: in the unit both were typed in,
 * or in km when the shop changed its unit between them. Null: can't be
 * worked out (a reading missing, or the check-in below the check-out).
 */
export function drivenBetween(
  out: CheckRecord | null,
  back: CheckRecord | null,
): Driven | null {
  if (!out || !back || out.km === null || back.km === null) return null;
  const km = tenth(back.km - out.km);
  const asTyped =
    out.unit !== null &&
    out.unit === back.unit &&
    out.typed !== null &&
    back.typed !== null;
  const value = asTyped ? tenth(back.typed! - out.typed!) : km;
  if (value < 0) return null;
  return { value, unit: asTyped ? out.unit! : "km", km };
}

/** The rental's: the sum of its vehicles', or null when one can't be worked out. */
export function totalDriven(
  lines: readonly Pick<HandoverLine, "out" | "in">[],
): Driven | null {
  const all: Driven[] = [];
  for (const line of lines) {
    const driven = drivenBetween(line.out, line.in);
    if (!driven) return null;
    all.push(driven);
  }
  if (all.length === 0) return null;
  const km = tenth(all.reduce((sum, d) => sum + d.km, 0));
  const unit = all[0].unit;
  if (!all.every((d) => d.unit === unit)) return { value: km, unit: "km", km };
  return { value: tenth(all.reduce((sum, d) => sum + d.value, 0)), unit, km };
}

/** In minus out, in eighths; null when either was not recorded. */
export function fuelDifference(
  out: Pick<CheckRecord, "fuel"> | null,
  back: Pick<CheckRecord, "fuel"> | null,
): number | null {
  if (out?.fuel == null || back?.fuel == null) return null;
  return back.fuel - out.fuel;
}

/** "12,350 km", "7,605.5 mi": a reading in the unit it is given in. */
export function formatReading(
  value: number,
  unit: DistanceUnit,
  locale: string,
): string {
  return withUnit(value, unit, locale);
}
