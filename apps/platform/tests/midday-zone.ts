/**
 * A time zone in which it is about midday now, for the tests that run on the
 * real clock: none runs near a shop's midnight. Used by the cash database
 * tests (tests/db/cash-clock.ts) and the cash browser tests
 * (e2e-built/cash-shop.ts).
 */
const clocks = new Map<string, Intl.DateTimeFormat>();
function clockOf(zone: string) {
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    clocks.set(zone, clock);
  }
  return clock;
}

/** The wall clock of `zone` at `now`: its hour, and its offset in minutes. */
function wall(zone: string, now: Date) {
  const parts = Object.fromEntries(
    clockOf(zone)
      .formatToParts(now)
      .map((p) => [p.type, Number(p.value)]),
  );
  const local = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return {
    hour: parts.hour,
    offset: Math.round(
      (local - Math.floor(now.getTime() / 1000) * 1000) / 60_000,
    ),
  };
}

/** From 9:00 to 15:00 there, and no clock change within a day either side. */
export function fitsMidday(zone: string, now: Date): boolean {
  const here = wall(zone, now);
  const day = 86_400_000;
  return (
    here.hour >= 9 &&
    here.hour < 15 &&
    [-day, day].every(
      (by) => wall(zone, new Date(now.getTime() + by)).offset === here.offset,
    )
  );
}

/**
 * Places whose clocks never change, one for each whole hour from UTC-11 to
 * UTC+12, in that order. A location's zone is a named place, never an offset
 * such as Etc/GMT-7 (20270101001650).
 */
export const FIXED_PLACES = [
  "Pacific/Pago_Pago",
  "Pacific/Honolulu",
  "Pacific/Gambier",
  "Pacific/Pitcairn",
  "America/Phoenix",
  "America/Costa_Rica",
  "America/Panama",
  "America/Puerto_Rico",
  "America/Sao_Paulo",
  "America/Noronha",
  "Atlantic/Cape_Verde",
  "Africa/Abidjan",
  "Africa/Lagos",
  "Africa/Johannesburg",
  "Africa/Nairobi",
  "Asia/Dubai",
  "Asia/Karachi",
  "Asia/Dhaka",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Brisbane",
  "Pacific/Guadalcanal",
  "Pacific/Tarawa",
] as const;

/** Real shops' zones, tried before the fixed places. */
const REAL_ZONES = [
  "Asia/Bangkok",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Asia/Kolkata",
  "Europe/Athens",
  "Europe/Paris",
  "America/Sao_Paulo",
  "America/New_York",
  "America/Los_Angeles",
  "Pacific/Auckland",
];

/**
 * A zone in which it is between 9:00 and 15:00 now, on a day with no clock
 * change. There always is one: the fixed places cover every hour.
 */
export function middayZone(
  now = new Date(),
  candidates: readonly string[] = REAL_ZONES,
): string {
  return [...candidates, ...FIXED_PLACES].find((z) => fitsMidday(z, now))!;
}
