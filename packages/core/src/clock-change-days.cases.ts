/**
 * Day counts across the nights the clocks change (issue 142; Mark's decision
 * of 14 Dec 2026): a later return never costs less than an earlier one, a
 * night with a clock change is still one day, and Bangkok is unchanged to
 * the minute.
 *
 * The rule: a return is read on the location's clock as the latest time
 * that clock has shown since the pickup. In the hour repeated after the
 * clocks go back, it counts as at the moment they went back (02:00 in New
 * York); everywhere else it reads as the clock does.
 *
 * One table for both copies of the count: rentalDays() in rental-days.ts
 * (clock-change-days.test.ts) and platform_private.charged_days() in the
 * database (apps/platform/tests/db/clock-change-days.test.ts). Both must give
 * `days` for every row. `today` is what both gave before the change (null:
 * refused, as a span that ran backwards on the clock), kept to name the rows
 * the change moves.
 *
 * Instants are written with the offset the clock showed, so a time in the
 * repeated hour says which of its two readings it is.
 */
export type ClockChangeCase = {
  what: string;
  zone: string;
  mode: "periods_24h" | "calendar_days";
  start: string;
  end: string;
  today: number | null;
  days: number;
};

const NY = "America/New_York";
const LONDON = "Europe/London";
const BKK = "Asia/Bangkok";

/** New York, Sun 7 Nov 2027: 02:00 EDT becomes 01:00 EST. Pickup Fri 01:30 EDT, due Sat 01:30. */
const NY_PICKUP = "2027-11-05T01:30:00-04:00";

const periods = (
  what: string,
  zone: string,
  start: string,
  end: string,
  today: number | null,
  days: number,
): ClockChangeCase => ({
  what,
  zone,
  mode: "periods_24h",
  start,
  end,
  today,
  days,
});

const calendar = (
  what: string,
  zone: string,
  start: string,
  end: string,
  today: number | null,
  days: number,
): ClockChangeCase => ({
  what,
  zone,
  mode: "calendar_days",
  start,
  end,
  today,
  days,
});

export const CLOCK_CHANGE_CASES: readonly ClockChangeCase[] = [
  // The triage's example and the repeated hour's edges.
  periods(
    "NY: back 01:54 EDT (the triage's earlier return)",
    NY,
    NY_PICKUP,
    "2027-11-07T01:54:00-04:00",
    3,
    3,
  ),
  periods(
    "NY: back 01:01 EST (the triage's later return)",
    NY,
    NY_PICKUP,
    "2027-11-07T01:01:00-05:00",
    2,
    3,
  ),
  periods(
    "NY: back 01:00:00 EDT, the repeated hour's first start",
    NY,
    NY_PICKUP,
    "2027-11-07T01:00:00-04:00",
    2,
    2,
  ),
  periods(
    "NY: back 01:30 EDT, exactly two days",
    NY,
    NY_PICKUP,
    "2027-11-07T01:30:00-04:00",
    2,
    2,
  ),
  periods(
    "NY: back 01:59:59 EDT, the last second before the clocks go back",
    NY,
    NY_PICKUP,
    "2027-11-07T01:59:59-04:00",
    3,
    3,
  ),
  periods(
    "NY: back 01:00:00 EST, the moment the clocks go back",
    NY,
    NY_PICKUP,
    "2027-11-07T01:00:00-05:00",
    2,
    3,
  ),
  periods(
    "NY: back 01:29 EST",
    NY,
    NY_PICKUP,
    "2027-11-07T01:29:00-05:00",
    2,
    3,
  ),
  periods(
    "NY: back 01:30 EST, the pickup's time read again",
    NY,
    NY_PICKUP,
    "2027-11-07T01:30:00-05:00",
    2,
    3,
  ),
  periods(
    "NY: back 01:59 EST",
    NY,
    NY_PICKUP,
    "2027-11-07T01:59:00-05:00",
    3,
    3,
  ),
  periods(
    "NY: back 02:00 EST, the clock caught up",
    NY,
    NY_PICKUP,
    "2027-11-07T02:00:00-05:00",
    3,
    3,
  ),
  calendar(
    "NY calendar days: back 01:54 EDT",
    NY,
    NY_PICKUP,
    "2027-11-07T01:54:00-04:00",
    3,
    3,
  ),
  calendar(
    "NY calendar days: back 01:01 EST",
    NY,
    NY_PICKUP,
    "2027-11-07T01:01:00-05:00",
    3,
    3,
  ),

  // One-day rentals across the change.
  periods(
    "NY: Sat 10:00 EDT to Sun 10:00 EST (25 hours) is one day",
    NY,
    "2027-11-06T10:00:00-04:00",
    "2027-11-07T10:00:00-05:00",
    1,
    1,
  ),
  periods(
    "NY: Sat 10:00 EDT to Sun 10:01 EST is two",
    NY,
    "2027-11-06T10:00:00-04:00",
    "2027-11-07T10:01:00-05:00",
    2,
    2,
  ),
  periods(
    "NY: pickup Sat 01:30 EDT, back Sun 01:54 EDT",
    NY,
    "2027-11-06T01:30:00-04:00",
    "2027-11-07T01:54:00-04:00",
    2,
    2,
  ),
  periods(
    "NY: pickup Sat 01:30 EDT, back Sun 01:10 EST",
    NY,
    "2027-11-06T01:30:00-04:00",
    "2027-11-07T01:10:00-05:00",
    1,
    2,
  ),
  periods(
    "NY: booked Sat 01:30 EDT to Sun 01:30 EST (the accepted consequence)",
    NY,
    "2027-11-06T01:30:00-04:00",
    "2027-11-07T01:30:00-05:00",
    1,
    2,
  ),
  periods(
    "NY: 01:50 EDT to 01:10 EST, 20 minutes, no longer refused",
    NY,
    "2027-11-07T01:50:00-04:00",
    "2027-11-07T01:10:00-05:00",
    null,
    1,
  ),
  periods(
    "NY: pickup 01:10 EST, back 01:20 EST: both in the second reading",
    NY,
    "2027-11-07T01:10:00-05:00",
    "2027-11-07T01:20:00-05:00",
    1,
    1,
  ),

  // A multi-day rental, the Extend default and an early return.
  periods(
    "NY: pickup Thu 01:30 EDT, back Sun 01:54 EDT",
    NY,
    "2027-11-04T01:30:00-04:00",
    "2027-11-07T01:54:00-04:00",
    4,
    4,
  ),
  periods(
    "NY: pickup Thu 01:30 EDT, back Sun 01:01 EST",
    NY,
    "2027-11-04T01:30:00-04:00",
    "2027-11-07T01:01:00-05:00",
    3,
    4,
  ),
  periods(
    "NY Extend: pickup Fri 01:45 EDT, due Sat 02:15 EDT",
    NY,
    "2027-11-05T01:45:00-04:00",
    "2027-11-06T02:15:00-04:00",
    2,
    2,
  ),
  periods(
    "NY Extend: its default new end, Sun 01:15 EST",
    NY,
    "2027-11-05T01:45:00-04:00",
    "2027-11-07T01:15:00-05:00",
    2,
    3,
  ),
  periods(
    "NY early return: pickup Sat 01:40 EDT, returned Sun 01:20 EST",
    NY,
    "2027-11-06T01:40:00-04:00",
    "2027-11-07T01:20:00-05:00",
    1,
    2,
  ),

  // New York, the clocks go forward on Sun 14 Mar 2027 (02:00 EST becomes 03:00 EDT).
  periods(
    "NY forward: pickup Fri 02:30 EST, back Sun 01:59 EST",
    NY,
    "2027-03-12T02:30:00-05:00",
    "2027-03-14T01:59:00-05:00",
    2,
    2,
  ),
  periods(
    "NY forward: back Sun 03:00 EDT, the jump",
    NY,
    "2027-03-12T02:30:00-05:00",
    "2027-03-14T03:00:00-04:00",
    3,
    3,
  ),
  periods(
    "NY forward: back Sun 03:01 EDT",
    NY,
    "2027-03-12T02:30:00-05:00",
    "2027-03-14T03:01:00-04:00",
    3,
    3,
  ),
  periods(
    "NY forward: Sat 10:00 EST to Sun 10:00 EDT (23 hours) is one day",
    NY,
    "2027-03-13T10:00:00-05:00",
    "2027-03-14T10:00:00-04:00",
    1,
    1,
  ),

  // London, Sun 31 Oct 2027: 02:00 BST becomes 01:00 GMT. Pickup Fri 01:30 BST.
  periods(
    "London: back 01:54 BST",
    LONDON,
    "2027-10-29T01:30:00+01:00",
    "2027-10-31T01:54:00+01:00",
    3,
    3,
  ),
  periods(
    "London: back 01:01 GMT",
    LONDON,
    "2027-10-29T01:30:00+01:00",
    "2027-10-31T01:01:00+00:00",
    2,
    3,
  ),
  periods(
    "London: back 01:30 GMT",
    LONDON,
    "2027-10-29T01:30:00+01:00",
    "2027-10-31T01:30:00+00:00",
    2,
    3,
  ),
  periods(
    "London: back 02:00 GMT",
    LONDON,
    "2027-10-29T01:30:00+01:00",
    "2027-10-31T02:00:00+00:00",
    3,
    3,
  ),
  periods(
    "London 25 Oct 2026: 01:30 BST to 01:10 GMT (once refused)",
    LONDON,
    "2026-10-25T00:30:00Z",
    "2026-10-25T01:10:00Z",
    null,
    1,
  ),
  calendar(
    "London 25 Oct 2026 calendar days: 01:30 BST to 01:10 GMT (once refused)",
    LONDON,
    "2026-10-25T00:30:00Z",
    "2026-10-25T01:10:00Z",
    null,
    1,
  ),
  // London, the clocks go forward on Sun 28 Mar 2027 (01:00 GMT becomes 02:00 BST).
  periods(
    "London forward: back 00:59 GMT",
    LONDON,
    "2027-03-26T01:30:00+00:00",
    "2027-03-28T00:59:00+00:00",
    2,
    2,
  ),
  periods(
    "London forward: back 02:00 BST, the jump",
    LONDON,
    "2027-03-26T01:30:00+00:00",
    "2027-03-28T02:00:00+01:00",
    3,
    3,
  ),
  periods(
    "London forward: back 02:01 BST",
    LONDON,
    "2027-03-26T01:30:00+00:00",
    "2027-03-28T02:01:00+01:00",
    3,
    3,
  ),

  // Havana goes back from 01:00 CDT to 00:00 CST: midnight is read twice.
  calendar(
    "Havana calendar days: back 00:30 CDT",
    "America/Havana",
    "2027-11-05T10:00:00-04:00",
    "2027-11-07T00:30:00-04:00",
    3,
    3,
  ),
  calendar(
    "Havana calendar days: back 00:00 CST, the second midnight",
    "America/Havana",
    "2027-11-05T10:00:00-04:00",
    "2027-11-07T00:00:00-05:00",
    2,
    3,
  ),
  calendar(
    "Havana calendar days: back 00:10 CST",
    "America/Havana",
    "2027-11-05T10:00:00-04:00",
    "2027-11-07T00:10:00-05:00",
    3,
    3,
  ),

  // Santiago goes back at midnight Sat 3 Apr 2027: 24:00 −03 becomes 23:00 −04.
  periods(
    "Santiago: back Sat 23:54 −03",
    "America/Santiago",
    "2027-04-01T23:30:00-03:00",
    "2027-04-03T23:54:00-03:00",
    3,
    3,
  ),
  periods(
    "Santiago: back Sat 23:10 −04",
    "America/Santiago",
    "2027-04-01T23:30:00-03:00",
    "2027-04-03T23:10:00-04:00",
    2,
    3,
  ),
  calendar(
    "Santiago calendar days: back Sat 23:54 −03",
    "America/Santiago",
    "2027-04-01T23:30:00-03:00",
    "2027-04-03T23:54:00-03:00",
    3,
    3,
  ),
  calendar(
    "Santiago calendar days: back Sat 23:10 −04, still Saturday",
    "America/Santiago",
    "2027-04-01T23:30:00-03:00",
    "2027-04-03T23:10:00-04:00",
    3,
    3,
  ),
  calendar(
    "Santiago calendar days: back Sun 00:00 −04, the day before",
    "America/Santiago",
    "2027-04-01T23:30:00-03:00",
    "2027-04-04T00:00:00-04:00",
    3,
    3,
  ),

  // Lord Howe goes back 30 minutes (02:00 +11 to 01:30 +10:30), Troll two hours (03:00 +02 to 01:00 +00).
  periods(
    "Lord Howe: back 01:50 +11",
    "Australia/Lord_Howe",
    "2027-04-02T01:45:00+11:00",
    "2027-04-04T01:50:00+11:00",
    3,
    3,
  ),
  periods(
    "Lord Howe: back 01:40 +10:30",
    "Australia/Lord_Howe",
    "2027-04-02T01:45:00+11:00",
    "2027-04-04T01:40:00+10:30",
    2,
    3,
  ),
  periods(
    "Troll: back 02:45 +02",
    "Antarctica/Troll",
    "2027-10-29T02:30:00+02:00",
    "2027-10-31T02:45:00+02:00",
    3,
    3,
  ),
  periods(
    "Troll: back 01:15 +00",
    "Antarctica/Troll",
    "2027-10-29T02:30:00+02:00",
    "2027-10-31T01:15:00+00:00",
    2,
    3,
  ),

  // Bangkok: no clock change, nothing moves.
  periods(
    "Bangkok: Mon 10:00 to Tue 10:00",
    BKK,
    "2027-01-04T10:00:00+07:00",
    "2027-01-05T10:00:00+07:00",
    1,
    1,
  ),
  periods(
    "Bangkok: Mon 10:00 to Tue 10:00:01",
    BKK,
    "2027-01-04T10:00:00+07:00",
    "2027-01-05T10:00:01+07:00",
    2,
    2,
  ),
  periods(
    "Bangkok: Mon 10:00 to Wed 10:00",
    BKK,
    "2027-01-04T10:00:00+07:00",
    "2027-01-06T10:00:00+07:00",
    2,
    2,
  ),
  periods(
    "Bangkok: Mon 10:00 to Wed 10:01",
    BKK,
    "2027-01-04T10:00:00+07:00",
    "2027-01-06T10:01:00+07:00",
    3,
    3,
  ),
  periods(
    "Bangkok on New York's night: back 01:54",
    BKK,
    "2027-11-05T01:30:00+07:00",
    "2027-11-07T01:54:00+07:00",
    3,
    3,
  ),
  periods(
    "Bangkok on New York's night: back 01:01",
    BKK,
    "2027-11-05T01:30:00+07:00",
    "2027-11-07T01:01:00+07:00",
    2,
    2,
  ),
  calendar(
    "Bangkok calendar days: Mon 10:00 to Tue 23:59",
    BKK,
    "2027-01-04T10:00:00+07:00",
    "2027-01-05T23:59:00+07:00",
    2,
    2,
  ),
  calendar(
    "Bangkok calendar days: Mon 10:00 to Wed 00:00",
    BKK,
    "2027-01-04T10:00:00+07:00",
    "2027-01-06T00:00:00+07:00",
    2,
    2,
  ),
  calendar(
    "Bangkok calendar days: Mon 10:00 to Wed 00:01",
    BKK,
    "2027-01-04T10:00:00+07:00",
    "2027-01-06T00:01:00+07:00",
    3,
    3,
  ),
];

/**
 * The nights the sweeps walk, minute by minute (both copies): the instant
 * the clocks change and how far they move, in minutes (negative: back).
 */
export const CLOCK_CHANGE_NIGHTS: readonly {
  zone: string;
  at: string;
  minutes: number;
}[] = [
  { zone: NY, at: "2027-11-07T06:00:00Z", minutes: -60 },
  { zone: LONDON, at: "2027-10-31T01:00:00Z", minutes: -60 },
  { zone: "America/Havana", at: "2027-11-07T05:00:00Z", minutes: -60 },
  { zone: "America/Santiago", at: "2027-04-04T03:00:00Z", minutes: -60 },
  { zone: "Australia/Lord_Howe", at: "2027-04-03T15:00:00Z", minutes: -30 },
  { zone: "Antarctica/Troll", at: "2027-10-31T01:00:00Z", minutes: -120 },
  { zone: NY, at: "2027-03-14T07:00:00Z", minutes: 60 },
  { zone: LONDON, at: "2027-03-28T01:00:00Z", minutes: 60 },
  { zone: BKK, at: "2027-11-07T06:00:00Z", minutes: 0 },
];
