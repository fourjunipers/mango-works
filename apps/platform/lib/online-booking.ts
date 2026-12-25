import { ruleField } from "./booking-rules";
import { raisedReason } from "./db-errors";
import { hoursToMinutes } from "./fleet";
import { parseWholeInRange } from "./number-input";
import { isTryAgain } from "./try-again";

/**
 * Settings › Online booking: what the form sends, read into the one payload
 * platform.save_online_booking() takes (migration 20270101003900), and its
 * refusals in words. Pure: the call is lib/online-booking-save.ts's.
 *
 * The time between and the notice moved here from Booking rules: they bind
 * bookings made online and nobody else. Neither can be blank; none is typed
 * as 0 (filledIn in lib/booking-rules.ts fills in 24).
 */

/** What the customer pays when booking, and whether this shop can take payments at all. */
export type PayRead = { pay_now: string; pay_share_bp: number | null; can_pay: boolean };
const PAYS = ["nothing", "share", "all"] as const;
export type PayNow = (typeof PAYS)[number];
const payOf = (text: string): PayNow => PAYS.find((pay) => pay === text) ?? "nothing";

/** Where the form starts. Without payments only "Nothing" can be chosen. */
export function payChoice({ pay_now, pay_share_bp, can_pay }: PayRead): { choice: PayNow; percent: string } {
  return { choice: can_pay ? payOf(pay_now) : "nothing", percent: String((pay_share_bp ?? 1000) / 100) };
}

/** The page asks for a payment and there is no way left to pay it: it takes no booking. */
export const nobodyCanPay = ({ pay_now, can_pay }: PayRead) => payOf(pay_now) !== "nothing" && !can_pay;

export type OnlineBookingRead = {
  enabled: boolean;
  cancel_text: string | null;
  pay: PayRead;
  time_between_minutes: number | null;
  locations: { id: string; name: string; min_notice_hours: number | null }[];
};

export type OnlineBookingPayload = {
  /** Left out where the pages aren't open: what is stored stays. */
  enabled?: boolean;
  pay_now: PayNow;
  /** With "share" only: hundredths of a percent. */
  pay_share_bp?: number;
  cancel_text: string | null;
  time_between_minutes: number;
  notices: { id: string; hours: number }[];
};

export const CANCEL_TEXT_MOST = 1000;

export function readOnlineBookingForm(
  get: (name: string) => string,
  locations: readonly { id: string }[],
  /** Whether booking pages can be open here (lib/booking-page-config.ts). */
  open: boolean,
): { ok: true; payload: OnlineBookingPayload } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const enabled = get("enabled") === "on";
  if (enabled && !open) errors.enabled = "onlineBookingNotOpen";
  const between = hoursToMinutes(get("buffer_after_hours"));
  if (between === "invalid") errors.buffer_after_hours = "invalidHours";
  else if (between === null) errors.buffer_after_hours = "bookingRulesTimeBetween";
  const notices = locations.map(({ id }) => {
    const name = ruleField.location(id, "min_notice_hours");
    const hours = parseWholeInRange(get(name), 0, 720);
    if (hours === "invalid" || hours === null) errors[name] = "bookingRulesNotice";
    return { id, hours: Number(hours) };
  });
  // The browser sends a line's end as two characters; the database counts one.
  const cancelText = get("cancel_text").replace(/\r\n/g, "\n").trim();
  if (cancelText.length > CANCEL_TEXT_MOST) errors.cancel_text = "onlineBookingTextLong";
  const pay = payOf(get("pay_now"));
  const percent = parseWholeInRange(get("pay_percent"), 1, 99);
  if (pay === "share" && (percent === "invalid" || percent === null)) errors.pay_percent = "onlineBookingPercent";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    payload: {
      ...(open ? { enabled } : {}),
      pay_now: pay,
      ...(pay === "share" ? { pay_share_bp: Number(percent) * 100 } : {}),
      cancel_text: cancelText || null,
      time_between_minutes: Number(between),
      notices,
    },
  };
}

/** save_online_booking()'s raised reasons, each under its code. */
export const ONLINE_BOOKING_REASONS = {
  only_owner_or_manager: ["42501"],
  invalid_settings: ["22023"],
  invalid_rules: ["22023"],
  location_not_found: ["P0001"],
  time_between_and_notice_needed: ["P0001"],
  no_payment_account: ["P0001"],
} as const;

export function onlineBookingErrorKey(error: { code?: string; message?: string }): string {
  if (isTryAgain(error)) return "bookingRulesTryAgain";
  switch (raisedReason(error, ONLINE_BOOKING_REASONS)) {
    case "only_owner_or_manager":
      return "bookingRulesOwnerOrManager";
    case "invalid_settings":
    case "invalid_rules":
      return "bookingRulesInvalid";
    case "location_not_found":
      return "location_not_found";
    case "time_between_and_notice_needed":
      return "onlineBookingBothNeeded";
    case "no_payment_account":
      return "onlineBookingNoPayments";
    default:
      return "saveFailed";
  }
}
