/**
 * What is due on a vehicle for one service task (docs/phase-1b-plan.md §3.1).
 *
 * serviceState() in service-state.ts must give `expected` for each case, field
 * for field (service-state.test.ts). The state is worked out only there
 * (issue 337: `platform.service_basis` returns the inputs, and the 1b plan's
 * SQL `service_due` waits until something in the database needs it). The
 * database tests of the due read use these same cases, and so would any
 * later SQL reader.
 *
 * Plain data only, so a database test can send each case as it is: dates are
 * "YYYY-MM-DD" (a date at the vehicle's location), `now` is an ISO instant in
 * UTC, km have at most one decimal (the odometer is numeric(9, 1)).
 *
 * Most cases are one schedule, the plan's example: oil every 3,000 km or
 * 90 days, warnings at 300 km and 7 days, counted from a job on
 * 1 Mar 2035 at 10,000 km. Due at 13,000 km or on 30 May 2035.
 */

export type ServiceStateName = "fine" | "due_soon" | "due" | "overdue";

/** The limit that gives the task its state: the worse one; "both" when they give the same. */
export type ServiceDecidedBy = "km" | "date" | "both";

export type ServiceScheduleCase = {
  every_km: number | null;
  every_days: number | null;
  every_months: number | null;
  warn_km: number | null;
  warn_days: number | null;
};

export type ServiceStateCase = {
  what: string;
  schedule: ServiceScheduleCase;
  counted_from: { on: string; km: number };
  current_km: number;
  now: string;
  time_zone: string;
  expected: {
    state: ServiceStateName;
    decided_by: ServiceDecidedBy;
    /** The calendar date at the vehicle's location at `now`. */
    today: string;
    due_on: string | null;
    due_km: number | null;
    /** km since counted-from; never below 0 (a corrected, lower reading counts as none). */
    km_used: number | null;
    /** every_km - km_used: below 0 once past. */
    km_left: number | null;
    /** Calendar days from today to due_on: 0 on the day, below 0 once past. */
    days_left: number | null;
    km_state: ServiceStateName | null;
    date_state: ServiceStateName | null;
  };
};

const OIL: ServiceScheduleCase = {
  every_km: 3000,
  every_days: 90,
  every_months: null,
  warn_km: 300,
  warn_days: 7,
};
const FROM = { on: "2035-03-01", km: 10000 };
const BANGKOK = "Asia/Bangkok";
const NEW_YORK = "America/New_York";
/** 12:00 in Bangkok on 1 Apr 2035: the date is far from due (59 days left). */
const APRIL_NOON = "2035-04-01T05:00:00Z";

/** The oil schedule's date side on a day with 59 days left: fine. */
const DATE_FINE_APRIL = {
  today: "2035-04-01",
  due_on: "2035-05-30",
  days_left: 59,
  date_state: "fine",
} as const;

/** The oil schedule's km side at 10,500 km: fine. */
const KM_FINE = {
  due_km: 13000,
  km_used: 500,
  km_left: 2500,
  km_state: "fine",
} as const;

export const SERVICE_STATE_CASES: readonly ServiceStateCase[] = [
  // By km (the date is far off) -----------------------------------------------------------
  {
    what: "by km: 12,699 is fine (301 km left, one more than the warning)",
    schedule: OIL,
    counted_from: FROM,
    current_km: 12699,
    now: APRIL_NOON,
    time_zone: BANGKOK,
    expected: {
      state: "fine",
      decided_by: "both",
      ...DATE_FINE_APRIL,
      due_km: 13000,
      km_used: 2699,
      km_left: 301,
      km_state: "fine",
    },
  },
  {
    what: "by km: 12,700 is due soon (exactly the 300 km warning)",
    schedule: OIL,
    counted_from: FROM,
    current_km: 12700,
    now: APRIL_NOON,
    time_zone: BANGKOK,
    expected: {
      state: "due_soon",
      decided_by: "km",
      ...DATE_FINE_APRIL,
      due_km: 13000,
      km_used: 2700,
      km_left: 300,
      km_state: "due_soon",
    },
  },
  {
    what: "by km: 13,000 is due (at the km)",
    schedule: OIL,
    counted_from: FROM,
    current_km: 13000,
    now: APRIL_NOON,
    time_zone: BANGKOK,
    expected: {
      state: "due",
      decided_by: "km",
      ...DATE_FINE_APRIL,
      due_km: 13000,
      km_used: 3000,
      km_left: 0,
      km_state: "due",
    },
  },
  {
    what: "by km: 13,000.1 is overdue (past the km)",
    schedule: OIL,
    counted_from: FROM,
    current_km: 13000.1,
    now: APRIL_NOON,
    time_zone: BANGKOK,
    expected: {
      state: "overdue",
      decided_by: "km",
      ...DATE_FINE_APRIL,
      due_km: 13000,
      km_used: 3000.1,
      km_left: -0.1,
      km_state: "overdue",
    },
  },

  // By date (the km is far off), noon in Bangkok --------------------------------------------
  {
    what: "by date: 22 May is fine (8 days left, one more than the warning)",
    schedule: OIL,
    counted_from: FROM,
    current_km: 10500,
    now: "2035-05-22T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "fine",
      decided_by: "both",
      today: "2035-05-22",
      due_on: "2035-05-30",
      days_left: 8,
      date_state: "fine",
      ...KM_FINE,
    },
  },
  {
    what: "by date: 23 May is due soon (exactly the 7-day warning)",
    schedule: OIL,
    counted_from: FROM,
    current_km: 10500,
    now: "2035-05-23T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "due_soon",
      decided_by: "date",
      today: "2035-05-23",
      due_on: "2035-05-30",
      days_left: 7,
      date_state: "due_soon",
      ...KM_FINE,
    },
  },
  {
    what: "by date: 30 May is due (on the day; 1 Mar + 90 days)",
    schedule: OIL,
    counted_from: FROM,
    current_km: 10500,
    now: "2035-05-30T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "due",
      decided_by: "date",
      today: "2035-05-30",
      due_on: "2035-05-30",
      days_left: 0,
      date_state: "due",
      ...KM_FINE,
    },
  },
  {
    what: "by date: 31 May is overdue (past the day)",
    schedule: OIL,
    counted_from: FROM,
    current_km: 10500,
    now: "2035-05-31T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "overdue",
      decided_by: "date",
      today: "2035-05-31",
      due_on: "2035-05-30",
      days_left: -1,
      date_state: "overdue",
      ...KM_FINE,
    },
  },

  // Calendar months -----------------------------------------------------------------------
  {
    what: "every 1 month from 31 Jan 2035 is due 28 Feb 2035 (the month's last day)",
    schedule: {
      every_km: null,
      every_days: null,
      every_months: 1,
      warn_km: null,
      warn_days: 7,
    },
    counted_from: { on: "2035-01-31", km: 10000 },
    current_km: 10500,
    now: "2035-02-28T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "due",
      decided_by: "date",
      today: "2035-02-28",
      due_on: "2035-02-28",
      due_km: null,
      km_used: null,
      km_left: null,
      days_left: 0,
      km_state: null,
      date_state: "due",
    },
  },
  {
    what: "every 1 month from 31 Jan 2036 (a leap year) is due 29 Feb 2036",
    schedule: {
      every_km: null,
      every_days: null,
      every_months: 1,
      warn_km: null,
      warn_days: 7,
    },
    counted_from: { on: "2036-01-31", km: 10000 },
    current_km: 10500,
    now: "2036-02-28T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "due_soon",
      decided_by: "date",
      today: "2036-02-28",
      due_on: "2036-02-29",
      due_km: null,
      km_used: null,
      km_left: null,
      days_left: 1,
      km_state: null,
      date_state: "due_soon",
    },
  },
  {
    what: "every 12 months from 29 Feb 2036 is due 28 Feb 2037",
    schedule: {
      every_km: null,
      every_days: null,
      every_months: 12,
      warn_km: null,
      warn_days: 7,
    },
    counted_from: { on: "2036-02-29", km: 10000 },
    current_km: 10500,
    now: "2037-02-28T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "due",
      decided_by: "date",
      today: "2037-02-28",
      due_on: "2037-02-28",
      due_km: null,
      km_used: null,
      km_left: null,
      days_left: 0,
      km_state: null,
      date_state: "due",
    },
  },
  {
    what: "every 12 months from 29 Feb 2036: 1 Mar 2037 is overdue",
    schedule: {
      every_km: null,
      every_days: null,
      every_months: 12,
      warn_km: null,
      warn_days: 7,
    },
    counted_from: { on: "2036-02-29", km: 10000 },
    current_km: 10500,
    now: "2037-03-01T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "overdue",
      decided_by: "date",
      today: "2037-03-01",
      due_on: "2037-02-28",
      due_km: null,
      km_used: null,
      km_left: null,
      days_left: -1,
      km_state: null,
      date_state: "overdue",
    },
  },

  // Today is the date at the vehicle's location -------------------------------------------
  {
    what: "Bangkok: at 2035-05-29T16:59:59Z (23:59:59 on 29 May there) it is due soon",
    schedule: OIL,
    counted_from: FROM,
    current_km: 10500,
    now: "2035-05-29T16:59:59Z",
    time_zone: BANGKOK,
    expected: {
      state: "due_soon",
      decided_by: "date",
      today: "2035-05-29",
      due_on: "2035-05-30",
      days_left: 1,
      date_state: "due_soon",
      ...KM_FINE,
    },
  },
  {
    what: "Bangkok: at 2035-05-29T17:00:00Z (midnight on 30 May there) it is due",
    schedule: OIL,
    counted_from: FROM,
    current_km: 10500,
    now: "2035-05-29T17:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "due",
      decided_by: "date",
      today: "2035-05-30",
      due_on: "2035-05-30",
      days_left: 0,
      date_state: "due",
      ...KM_FINE,
    },
  },
  {
    // The clocks went forward on Sunday 11 Mar 2035: 12 Mar starts at 04:00Z
    // (UTC-4), not at 05:00Z as it would in winter.
    what: "New York, the week of the clock change: due 12 Mar, still due soon at 03:59Z",
    schedule: OIL,
    counted_from: { on: "2034-12-12", km: 10000 },
    current_km: 10500,
    now: "2035-03-12T03:59:00Z",
    time_zone: NEW_YORK,
    expected: {
      state: "due_soon",
      decided_by: "date",
      today: "2035-03-11",
      due_on: "2035-03-12",
      days_left: 1,
      date_state: "due_soon",
      ...KM_FINE,
    },
  },
  {
    what: "New York, the week of the clock change: due 12 Mar, due at 04:00Z",
    schedule: OIL,
    counted_from: { on: "2034-12-12", km: 10000 },
    current_km: 10500,
    now: "2035-03-12T04:00:00Z",
    time_zone: NEW_YORK,
    expected: {
      state: "due",
      decided_by: "date",
      today: "2035-03-12",
      due_on: "2035-03-12",
      days_left: 0,
      date_state: "due",
      ...KM_FINE,
    },
  },

  // km only, days only, both --------------------------------------------------------------
  {
    what: "km only: no date side at all, however long it has been",
    schedule: {
      every_km: 3000,
      every_days: null,
      every_months: null,
      warn_km: 300,
      warn_days: 7,
    },
    counted_from: FROM,
    current_km: 12800,
    now: "2040-01-01T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "due_soon",
      decided_by: "km",
      today: "2040-01-01",
      due_on: null,
      due_km: 13000,
      km_used: 2800,
      km_left: 200,
      days_left: null,
      km_state: "due_soon",
      date_state: null,
    },
  },
  {
    what: "days only: no km side at all, however far it has gone",
    schedule: {
      every_km: null,
      every_days: 90,
      every_months: null,
      warn_km: 300,
      warn_days: 7,
    },
    counted_from: FROM,
    current_km: 99000,
    now: "2035-05-31T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "overdue",
      decided_by: "date",
      today: "2035-05-31",
      due_on: "2035-05-30",
      due_km: null,
      km_used: null,
      km_left: null,
      days_left: -1,
      km_state: null,
      date_state: "overdue",
    },
  },
  {
    what: "both: km due soon and the date overdue, the date decides",
    schedule: OIL,
    counted_from: FROM,
    current_km: 12750,
    now: "2035-05-31T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "overdue",
      decided_by: "date",
      today: "2035-05-31",
      due_on: "2035-05-30",
      due_km: 13000,
      km_used: 2750,
      km_left: 250,
      days_left: -1,
      km_state: "due_soon",
      date_state: "overdue",
    },
  },
  {
    what: "both: km overdue and the date due soon, the km decides",
    schedule: OIL,
    counted_from: FROM,
    current_km: 13200,
    now: "2035-05-25T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "overdue",
      decided_by: "km",
      today: "2035-05-25",
      due_on: "2035-05-30",
      due_km: 13000,
      km_used: 3200,
      km_left: -200,
      days_left: 5,
      km_state: "overdue",
      date_state: "due_soon",
    },
  },
  {
    what: "both: due at the km on the day itself, both decide",
    schedule: OIL,
    counted_from: FROM,
    current_km: 13000,
    now: "2035-05-30T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "due",
      decided_by: "both",
      today: "2035-05-30",
      due_on: "2035-05-30",
      due_km: 13000,
      km_used: 3000,
      km_left: 0,
      days_left: 0,
      km_state: "due",
      date_state: "due",
    },
  },

  // No warn values: never due soon (the caller passes the shop's defaults when it wants them)
  {
    what: "no warn values: 1 km and 1 day left is still fine",
    schedule: {
      every_km: 3000,
      every_days: 90,
      every_months: null,
      warn_km: null,
      warn_days: null,
    },
    counted_from: FROM,
    current_km: 12999,
    now: "2035-05-29T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "fine",
      decided_by: "both",
      today: "2035-05-29",
      due_on: "2035-05-30",
      due_km: 13000,
      km_used: 2999,
      km_left: 1,
      days_left: 1,
      km_state: "fine",
      date_state: "fine",
    },
  },
  {
    what: "no warn values: at the km it is due",
    schedule: {
      every_km: 3000,
      every_days: 90,
      every_months: null,
      warn_km: null,
      warn_days: null,
    },
    counted_from: FROM,
    current_km: 13000,
    now: "2035-05-29T05:00:00Z",
    time_zone: BANGKOK,
    expected: {
      state: "due",
      decided_by: "km",
      today: "2035-05-29",
      due_on: "2035-05-30",
      due_km: 13000,
      km_used: 3000,
      km_left: 0,
      days_left: 1,
      km_state: "due",
      date_state: "fine",
    },
  },

  // A corrected reading below the counted-from km -----------------------------------------
  {
    what: "current km below the counted-from km (a corrected reading): no km used, the whole interval left",
    schedule: OIL,
    counted_from: FROM,
    current_km: 9800,
    now: APRIL_NOON,
    time_zone: BANGKOK,
    expected: {
      state: "fine",
      decided_by: "both",
      ...DATE_FINE_APRIL,
      due_km: 13000,
      km_used: 0,
      km_left: 3000,
      km_state: "fine",
    },
  },
];
