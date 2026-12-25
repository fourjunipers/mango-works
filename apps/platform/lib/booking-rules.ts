import { hoursToMinutes, minutesToHours } from "./fleet";
import { parseWholeInRange } from "./number-input";
import { raisedReason } from "./db-errors";
import { isTryAgain } from "./try-again";

/**
 * Settings › Booking rules (Phase 2 stage 11; docs/phase-2-plan.md §7):
 * what the form sends, read into the one payload platform.save_booking_rules()
 * takes, and its refusals in words. Pure: the database call is the caller's
 * (lib/booking-rules-save.ts).
 *
 * The ranges are the database's own (20261116000300): hold 5 to 60 minutes;
 * the time between online bookings up to a week; notice 0 to 720 hours; the
 * cut-off 0 to 1,440 minutes before closing; minimum days 1 to 365. Blank
 * means "no rule of its own": for a location, none; for a vehicle, its
 * location's rule. The hold length, the time between and the notice can't be
 * blank: none is typed as 0, and 24 hours are filled in where a shop has
 * stored nothing (filledIn; Mark, 24 Dec 2026).
 *
 * Numbers are read by the platform's one number rule (lib/number-input.ts).
 * The time between is typed in hours, to the minute, as a product's own is
 * (hoursToMinutes in lib/fleet.ts). It is stored in buffer_after_minutes;
 * buffer_before_minutes is not used any more (20270101003410) and always
 * sent as null.
 */

/** The shop's rules, as stored on platform.tenants. */
export type ShopRules = {
  allow_overbooking: boolean;
  hold_minutes: number;
  buffer_before_minutes: number | null;
  buffer_after_minutes: number | null;
};

/** A location's rules, as stored on platform.locations. */
export type LocationRules = {
  id: string;
  name: string;
  min_notice_hours: number | null;
  booking_cutoff_minutes: number | null;
  min_days_advance: number | null;
  min_days_walkin: number | null;
};

/** A vehicle product's own minimum days, as stored on platform.products. */
export type VehicleRules = {
  id: string;
  name: string;
  min_days_advance: number | null;
  min_days_walkin: number | null;
};

export type BookingRulesRead = {
  shop: ShopRules;
  locations: LocationRules[];
  vehicles: VehicleRules[];
};

/** The payload of save_booking_rules(p_rules). */
export type BookingRulesPayload = {
  shop: ShopRules;
  locations: Omit<LocationRules, "name">[];
  products: Omit<VehicleRules, "name">[];
};

/** A box's name in the form: one per rule, per location, per vehicle. */
export const ruleField = {
  location: (id: string, rule: keyof Omit<LocationRules, "id" | "name">) =>
    `location-${id}-${rule}`,
  vehicle: (id: string, rule: keyof Omit<VehicleRules, "id" | "name">) =>
    `vehicle-${id}-${rule}`,
};

/** What a box shows: the stored value, or blank. */
export const ruleText = {
  whole: (value: number | null) => (value === null ? "" : String(value)),
  hours: minutesToHours,
};

/** Hours filled in for the time between and the notice while none is stored. */
const SUGGESTED_HOURS = 24;

/**
 * What the two boxes show: the stored value, 0 too; or 24, said to be filled
 * in ("It counts once you press Save"), because until then nothing applies.
 */
export const filledIn = {
  timeBetween: (minutes: number | null) => ({
    text: minutesToHours(minutes ?? SUGGESTED_HOURS * 60),
    suggested: minutes === null,
  }),
  notice: (hours: number | null) => ({
    text: String(hours ?? SUGGESTED_HOURS),
    suggested: hours === null,
  }),
};

type Get = (name: string) => string;

/**
 * The form as sent, read against the rows it was drawn from (the ids come
 * from the page, never from the browser alone; the database checks them
 * again). Errors are keys of "FormErrors", by box name.
 */
export function readBookingRulesForm(
  get: Get,
  read: Pick<BookingRulesRead, "locations" | "vehicles">,
):
  | { ok: true; payload: BookingRulesPayload }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const whole = (
    name: string,
    min: number,
    max: number,
    key: string,
  ): number | null => {
    const value = parseWholeInRange(get(name), min, max);
    if (value === "invalid") {
      errors[name] = key;
      return null;
    }
    return value;
  };
  const timeBetween = hoursToMinutes(get("buffer_after_hours"));
  if (timeBetween === "invalid") errors.buffer_after_hours = "invalidHours";
  else if (timeBetween === null) errors.buffer_after_hours = "bookingRulesTimeBetween";

  const hold = whole("hold_minutes", 5, 60, "bookingRulesHold");
  if (hold === null && !errors.hold_minutes)
    errors.hold_minutes = "bookingRulesHold";
  const shop: ShopRules = {
    allow_overbooking: get("allow_overbooking") === "on",
    hold_minutes: hold ?? 15,
    buffer_before_minutes: null,
    buffer_after_minutes: timeBetween === "invalid" ? null : timeBetween,
  };

  const locations = read.locations.map((location) => {
    const f = (rule: keyof Omit<LocationRules, "id" | "name">) =>
      ruleField.location(location.id, rule);
    const notice = whole(f("min_notice_hours"), 0, 720, "bookingRulesNotice");
    if (notice === null) errors[f("min_notice_hours")] = "bookingRulesNotice";
    return {
      id: location.id,
      min_notice_hours: notice,
      booking_cutoff_minutes: whole(
        f("booking_cutoff_minutes"),
        0,
        1440,
        "bookingRulesCutoff",
      ),
      min_days_advance: whole(
        f("min_days_advance"),
        1,
        365,
        "bookingRulesMinDays",
      ),
      min_days_walkin: whole(
        f("min_days_walkin"),
        1,
        365,
        "bookingRulesMinDays",
      ),
    };
  });

  const products = read.vehicles.map((vehicle) => {
    const f = (rule: keyof Omit<VehicleRules, "id" | "name">) =>
      ruleField.vehicle(vehicle.id, rule);
    return {
      id: vehicle.id,
      min_days_advance: whole(
        f("min_days_advance"),
        1,
        365,
        "bookingRulesMinDays",
      ),
      min_days_walkin: whole(
        f("min_days_walkin"),
        1,
        365,
        "bookingRulesMinDays",
      ),
    };
  });

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, payload: { shop, locations, products } };
}

/**
 * save_booking_rules()' raised reasons, each under its code (read only
 * after the code: lib/db-errors.ts).
 */
export const BOOKING_RULES_REASONS = {
  only_owner_or_manager: ["42501"],
  invalid_rules: ["22023"],
  location_not_found: ["P0001"],
  product_not_found: ["P0001"],
  not_a_vehicle: ["P0001", "22023"],
} as const;

/**
 * save_booking_rules()' refusals, as "FormErrors" keys for the whole form.
 * It raises only_owner_or_manager, invalid_rules, location_not_found,
 * product_not_found and not_a_vehicle. It takes rows only, with no lock
 * timeout of its own: a save that waits behind a booking holding a
 * vehicle's row can run into the API's statement timeout (57014), and that
 * is "nothing was saved, save again". Anything else is "Couldn't save".
 */
export function bookingRulesErrorKey(error: {
  code?: string;
  message?: string;
}): string {
  if (isTryAgain(error)) return "bookingRulesTryAgain";
  switch (raisedReason(error, BOOKING_RULES_REASONS)) {
    case "only_owner_or_manager":
      return "bookingRulesOwnerOrManager";
    case "invalid_rules":
      return "bookingRulesInvalid";
    case "location_not_found":
      return "location_not_found";
    case "product_not_found":
    case "not_a_vehicle":
      return "bookingRulesVehicleGone";
    default:
      return "saveFailed";
  }
}
