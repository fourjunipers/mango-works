import { timeSteps, type TimeStep } from "./order-view";

/**
 * Settings › Orders (Phase 3 stage 10; plan §3.6, §3.10, §9, §9.1): the
 * shop's order settings and the six staff permissions, read from the form
 * box by box. Nothing here talks to the database: the screen saves through
 * platform.save_order_settings() and platform.save_staff_permissions()
 * (lib/order-settings-save.ts), which are the judges of who may and of
 * every value; this file only turns what was typed into what they take,
 * and says in words what is wrong before a round trip.
 */

export const swapOptions = [
  "remainder",
  "prorated",
  "no_charge",
  "manual",
] as const;
export type SwapChoice = (typeof swapOptions)[number];

export const leftoverOptions = ["credit", "refund", "no_charge"] as const;
export type LeftoverOption = (typeof leftoverOptions)[number];

/** The six staff permissions (plan §3.10), in the order the screen lists them. */
export const staffPermissions = [
  "staff_can_change_price",
  "staff_can_waive_late_charge",
  "staff_can_edit_return_time",
  "staff_can_revert",
  "staff_can_refund",
  "staff_can_write_off_credit",
] as const;
export type StaffPermission = (typeof staffPermissions)[number];

/** What platform_private.order_settings() answers (save_order_settings() takes the same keys). */
export type OrderSettings = {
  time_step_minutes: TimeStep;
  late_return_grace_minutes: number;
  overdue_alert_days: number[];
  overdue_customer_days: number[];
  end_of_rental_email: boolean;
  archive_after_days: number;
  /** The Moto Mangos no-show wait (charge rules CR2, plan Q3). */
  no_show_wait_minutes: number;
  swap_options: SwapChoice[];
  swap_default: SwapChoice;
  swap_keep_discount: boolean;
  leftover_options: LeftoverOption[];
  leftover_default: LeftoverOption;
};

/**
 * What Settings › Orders sends: every setting but the grace, which is on
 * Settings › Pricing and tax's Charge rules card from charge rules CR4
 * (charge-rules-plan §3.3) and is saved there; save_order_settings() keeps
 * a key that is not sent as it is.
 */
export type OrderSettingsSent = Omit<
  OrderSettings,
  "late_return_grace_minutes"
>;

export type StaffPermissions = Record<StaffPermission, boolean>;

/**
 * The Moto Mangos no-show wait when a read has none (tenants.no_show_wait_minutes,
 * charge rules CR2: 60 by default; set on Settings › Orders from CR4).
 */
export const defaultNoShowWaitMinutes = 60;

/**
 * The column defaults (migrations 2 and 9, pricing_settings, and charge
 * rules CR2: the grace 0): a shop with no row works by these.
 */
export const defaultOrderSettings: OrderSettings = {
  time_step_minutes: 15,
  late_return_grace_minutes: 0,
  overdue_alert_days: [1, 3, 15, 30],
  overdue_customer_days: [],
  end_of_rental_email: true,
  archive_after_days: 7,
  no_show_wait_minutes: 60,
  swap_options: [...swapOptions],
  swap_default: "remainder",
  swap_keep_discount: true,
  leftover_options: [...leftoverOptions],
  leftover_default: "credit",
};

export const defaultStaffPermissions: StaffPermissions = {
  staff_can_change_price: true,
  staff_can_waive_late_charge: true,
  staff_can_edit_return_time: true,
  staff_can_revert: false,
  staff_can_refund: false,
  staff_can_write_off_credit: false,
};

/** The limits save_order_settings() holds each number to. */
export const limits = {
  grace: { min: 0, max: 1440 },
  noShowWait: { min: 0, max: 1440 },
  archive: { min: 1, max: 365 },
  day: { min: 1, max: 365 },
  /** platform_private.json_day_list(): at most this many days in a list. */
  days: 10,
} as const;

/** "1, 3, 15, 30" for a list of days. */
export function dayListText(days: readonly number[]): string {
  return days.join(", ");
}

/**
 * A list of days typed as "1, 3, 15, 30" (commas, spaces or both). Blank is
 * an empty list (no alerts). Each day a whole number from 1 to 365, at most
 * 10 different days; answered sorted, each once. Null when it isn't such a
 * list.
 */
export function parseDayList(text: string): number[] | null {
  const parts = text
    .split(/[\s,،、]+/u)
    .map((p) => p.trim())
    .filter(Boolean);
  const days: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const day = Number(part);
    if (day < limits.day.min || day > limits.day.max) return null;
    // A day typed twice counts once, as platform_private.json_day_list() does.
    if (!days.includes(day)) days.push(day);
  }
  if (days.length > limits.days) return null;
  return days.sort((a, b) => a - b);
}

function wholeBetween(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n >= min && n <= max ? n : null;
}

/** The form's field names, one per setting (the swap and leftover lists: one checkbox per choice). */
export const orderField = {
  swapOption: (option: SwapChoice) => `swap_option_${option}`,
  leftoverOption: (option: LeftoverOption) => `leftover_option_${option}`,
};

type Read<T> =
  { ok: true; payload: T } | { ok: false; errors: Record<string, string> };

/**
 * Settings › Orders' order settings, from the form. `get` answers a field's
 * value ("" when missing; "on" for a ticked box). Every box is checked and
 * every problem returned at once, keyed by the field, as "Settings.orders"
 * error keys.
 */
export function readOrderSettingsForm(
  get: (name: string) => string,
): Read<OrderSettingsSent> {
  const errors: Record<string, string> = {};

  const step = Number(get("time_step_minutes"));
  if (!(timeSteps as readonly number[]).includes(step))
    errors.time_step_minutes = "errors.timeStep";

  const alertDays = parseDayList(get("overdue_alert_days"));
  if (alertDays === null) errors.overdue_alert_days = "errors.dayList";

  const customerDays = parseDayList(get("overdue_customer_days"));
  if (customerDays === null) errors.overdue_customer_days = "errors.dayList";

  const archive = wholeBetween(
    get("archive_after_days"),
    limits.archive.min,
    limits.archive.max,
  );
  if (archive === null) errors.archive_after_days = "errors.archive";

  const noShowWait = wholeBetween(
    get("no_show_wait_minutes"),
    limits.noShowWait.min,
    limits.noShowWait.max,
  );
  if (noShowWait === null) errors.no_show_wait_minutes = "errors.noShowWait";

  const swaps = swapOptions.filter(
    (o) => get(orderField.swapOption(o)) === "on",
  );
  const swapDefault = get("swap_default") as SwapChoice;
  if (swaps.length === 0) errors.swap_options = "errors.swapNone";
  else if (!swaps.includes(swapDefault))
    errors.swap_default = "errors.swapDefault";

  const leftovers = leftoverOptions.filter(
    (o) => get(orderField.leftoverOption(o)) === "on",
  );
  const leftoverDefault = get("leftover_default") as LeftoverOption;
  if (leftovers.length === 0) errors.leftover_options = "errors.leftoverNone";
  else if (!leftovers.includes(leftoverDefault))
    errors.leftover_default = "errors.leftoverDefault";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    payload: {
      time_step_minutes: step as TimeStep,
      overdue_alert_days: alertDays!,
      overdue_customer_days: customerDays!,
      end_of_rental_email: get("end_of_rental_email") === "on",
      archive_after_days: archive!,
      no_show_wait_minutes: noShowWait!,
      swap_options: swaps,
      swap_default: swapDefault,
      swap_keep_discount: get("swap_keep_discount") === "on",
      leftover_options: leftovers,
      leftover_default: leftoverDefault,
    },
  };
}

/** The six permissions, from their checkboxes (unticked is off). */
export function readStaffPermissionsForm(
  get: (name: string) => string,
): StaffPermissions {
  return Object.fromEntries(
    staffPermissions.map((p) => [p, get(p) === "on"]),
  ) as StaffPermissions;
}

/**
 * The field save_order_settings() named when it refused a value
 * (`invalid_setting`, with `setting`): the swap and leftover lists are
 * shown as one group each.
 */
export function fieldOfSetting(setting: string | null | undefined): string {
  switch (setting) {
    case "time_step_minutes":
      return "time_step_minutes";
    case "late_return_grace_minutes":
      return "late_return_grace_minutes";
    case "no_show_wait_minutes":
      return "no_show_wait_minutes";
    case "overdue_alert_days":
    case "overdue_customer_days":
    case "archive_after_days":
    case "swap_options":
    case "swap_default":
    case "leftover_options":
    case "leftover_default":
      return setting;
    default:
      return "form";
  }
}

/** The "Settings.orders" error key for a field save_order_settings() refused. */
export function errorOfSetting(field: string): string {
  switch (field) {
    case "time_step_minutes":
      return "errors.timeStep";
    case "late_return_grace_minutes":
      return "errors.grace";
    case "no_show_wait_minutes":
      return "errors.noShowWait";
    case "overdue_alert_days":
    case "overdue_customer_days":
      return "errors.dayList";
    case "archive_after_days":
      return "errors.archive";
    case "swap_options":
      return "errors.swapNone";
    case "swap_default":
      return "errors.swapDefault";
    case "leftover_options":
      return "errors.leftoverNone";
    case "leftover_default":
      return "errors.leftoverDefault";
    default:
      return "errors.saveFailed";
  }
}
