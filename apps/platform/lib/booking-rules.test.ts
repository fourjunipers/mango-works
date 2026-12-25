import { describe, expect, it } from "vitest";
import {
  bookingRulesErrorKey,
  filledIn,
  readBookingRulesForm,
  ruleField,
  ruleText,
} from "./booking-rules";

const loc = "10000000-0000-4000-8000-000000000001";
const bike = "20000000-0000-4000-8000-000000000001";
const read = {
  locations: [
    {
      id: loc,
      name: "Main",
      min_notice_hours: null,
      booking_cutoff_minutes: null,
      min_days_advance: null,
      min_days_walkin: null,
    },
  ],
  vehicles: [
    {
      id: bike,
      name: "Click 125",
      min_days_advance: null,
      min_days_walkin: null,
    },
  ],
};

const form = (values: Record<string, string>) => (name: string) =>
  values[name] ?? "";

const filled = {
  hold_minutes: "15",
  allow_overbooking: "on",
  buffer_after_hours: "1.5",
  [ruleField.location(loc, "min_notice_hours")]: "24",
  [ruleField.location(loc, "booking_cutoff_minutes")]: "60",
  [ruleField.location(loc, "min_days_advance")]: "2",
  [ruleField.location(loc, "min_days_walkin")]: "1",
  [ruleField.vehicle(bike, "min_days_advance")]: "3",
  [ruleField.vehicle(bike, "min_days_walkin")]: "",
};

describe("Booking rules: the form read into save_booking_rules()' payload", () => {
  it("reads every box", () => {
    expect(readBookingRulesForm(form(filled), read)).toEqual({
      ok: true,
      payload: {
        shop: {
          allow_overbooking: true,
          hold_minutes: 15,
          // The old "time free before" is never sent again.
          buffer_before_minutes: null,
          buffer_after_minutes: 90,
        },
        locations: [
          {
            id: loc,
            min_notice_hours: 24,
            booking_cutoff_minutes: 60,
            min_days_advance: 2,
            min_days_walkin: 1,
          },
        ],
        products: [{ id: bike, min_days_advance: 3, min_days_walkin: null }],
      },
    });
  });

  it("blank is no rule of its own (null), a typed 0 is kept, and overbooking unticked is off", () => {
    const answer = readBookingRulesForm(
      form({
        hold_minutes: "60",
        buffer_after_hours: "0",
        [ruleField.location(loc, "min_notice_hours")]: "0",
      }),
      read,
    );
    expect(answer).toEqual({
      ok: true,
      payload: {
        shop: {
          allow_overbooking: false,
          hold_minutes: 60,
          buffer_before_minutes: null,
          buffer_after_minutes: 0,
        },
        locations: [
          {
            id: loc,
            min_notice_hours: 0,
            booking_cutoff_minutes: null,
            min_days_advance: null,
            min_days_walkin: null,
          },
        ],
        products: [{ id: bike, min_days_advance: null, min_days_walkin: null }],
      },
    });
  });

  it("each box at its edges, as the database's ranges", () => {
    const at = (name: string, text: string) =>
      readBookingRulesForm(form({ ...filled, [name]: text }), read);
    const cases: [string, string, boolean][] = [
      ["hold_minutes", "5", true],
      ["hold_minutes", "60", true],
      ["hold_minutes", "4", false],
      ["hold_minutes", "61", false],
      ["hold_minutes", "", false],
      ["buffer_after_hours", "0", true],
      ["buffer_after_hours", "168", true],
      ["buffer_after_hours", "168.01", false],
      ["buffer_after_hours", "0,5", false],
      // Left empty is no answer: none is typed as 0.
      ["buffer_after_hours", "", false],
      [ruleField.location(loc, "min_notice_hours"), "", false],
      [ruleField.location(loc, "min_notice_hours"), "0", true],
      [ruleField.location(loc, "min_notice_hours"), "720", true],
      [ruleField.location(loc, "min_notice_hours"), "721", false],
      [ruleField.location(loc, "min_notice_hours"), "1.5", false],
      [ruleField.location(loc, "booking_cutoff_minutes"), "1,440", true],
      [ruleField.location(loc, "booking_cutoff_minutes"), "1441", false],
      [ruleField.location(loc, "min_days_advance"), "0", false],
      [ruleField.location(loc, "min_days_walkin"), "365", true],
      [ruleField.vehicle(bike, "min_days_advance"), "366", false],
      [ruleField.vehicle(bike, "min_days_walkin"), "-1", false],
    ];
    for (const [name, text, ok] of cases)
      expect(at(name, text).ok, `${name} ${JSON.stringify(text)}`).toBe(ok);
  });

  it("names each wrong box with its own words", () => {
    const answer = readBookingRulesForm(
      form({
        ...filled,
        hold_minutes: "90",
        buffer_after_hours: "abc",
        [ruleField.location(loc, "min_notice_hours")]: "1000",
        [ruleField.location(loc, "booking_cutoff_minutes")]: "2000",
        [ruleField.vehicle(bike, "min_days_walkin")]: "0",
      }),
      read,
    );
    expect(answer).toEqual({
      ok: false,
      errors: {
        hold_minutes: "bookingRulesHold",
        buffer_after_hours: "invalidHours",
        [ruleField.location(loc, "min_notice_hours")]: "bookingRulesNotice",
        [ruleField.location(loc, "booking_cutoff_minutes")]:
          "bookingRulesCutoff",
        [ruleField.vehicle(bike, "min_days_walkin")]: "bookingRulesMinDays",
      },
    });
  });

  it("the time between and the notice left empty say to type 0 for none", () => {
    expect(
      readBookingRulesForm(
        form({
          ...filled,
          buffer_after_hours: "",
          [ruleField.location(loc, "min_notice_hours")]: "",
        }),
        read,
      ),
    ).toEqual({
      ok: false,
      errors: {
        buffer_after_hours: "bookingRulesTimeBetween",
        [ruleField.location(loc, "min_notice_hours")]: "bookingRulesNotice",
      },
    });
  });

  it("24 hours are filled in where nothing is stored, and said to be; a stored value stays, 0 too", () => {
    expect(filledIn.timeBetween(null)).toEqual({ text: "24", suggested: true });
    expect(filledIn.timeBetween(0)).toEqual({ text: "0", suggested: false });
    expect(filledIn.timeBetween(90)).toEqual({ text: "1.5", suggested: false });
    expect(filledIn.notice(null)).toEqual({ text: "24", suggested: true });
    expect(filledIn.notice(0)).toEqual({ text: "0", suggested: false });
    expect(filledIn.notice(48)).toEqual({ text: "48", suggested: false });
  });

  it("reads only the locations and vehicles of the page, never ids the browser added", () => {
    const stranger = "30000000-0000-4000-8000-000000000009";
    const answer = readBookingRulesForm(
      form({
        ...filled,
        [ruleField.vehicle(stranger, "min_days_advance")]: "9",
      }),
      read,
    );
    expect(answer.ok && answer.payload.products.map((p) => p.id)).toEqual([
      bike,
    ]);
  });

  it("shows stored values: blank for none, buffers in hours", () => {
    expect(ruleText.whole(null)).toBe("");
    expect(ruleText.whole(24)).toBe("24");
    expect(ruleText.hours(null)).toBe("");
    expect(ruleText.hours(90)).toBe("1.5");
  });

  it("answers every refusal of save_booking_rules() in words", () => {
    expect(bookingRulesErrorKey({ code: "42501", message: "only_owner_or_manager" })).toBe(
      "bookingRulesOwnerOrManager",
    );
    expect(bookingRulesErrorKey({ code: "22023", message: "invalid_rules" })).toBe(
      "bookingRulesInvalid",
    );
    expect(bookingRulesErrorKey({ code: "P0001", message: "location_not_found" })).toBe(
      "location_not_found",
    );
    expect(bookingRulesErrorKey({ code: "P0001", message: "product_not_found" })).toBe(
      "bookingRulesVehicleGone",
    );
    expect(bookingRulesErrorKey({ code: "P0001", message: "not_a_vehicle" })).toBe(
      "bookingRulesVehicleGone",
    );
    expect(bookingRulesErrorKey({ code: "P0001", message: "anything else" })).toBe(
      "saveFailed",
    );
    for (const code of ["57014", "55P03"])
      expect(
        bookingRulesErrorKey({ code, message: "canceling statement" }),
      ).toBe("bookingRulesTryAgain");
  });
});
