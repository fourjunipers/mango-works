import { describe, expect, it } from "vitest";
import { ruleField } from "./booking-rules";
import { onlineBookingErrorKey, readOnlineBookingForm } from "./online-booking";

const loc = "10000000-0000-4000-8000-000000000001";
const notice = ruleField.location(loc, "min_notice_hours");
const filled = { enabled: "on", buffer_after_hours: "24", [notice]: "24", cancel_text: " Free\r\nuntil noon. " };
const read = (values: Record<string, string>, open = true) =>
  readOnlineBookingForm((name) => values[name] ?? "", [{ id: loc }], open);

describe("Settings › Online booking: the form read into save_online_booking()'s payload", () => {
  it("reads every box; nothing is paid now", () => {
    expect(read(filled)).toEqual({
      ok: true,
      payload: {
        enabled: true,
        pay_now: "nothing",
        cancel_text: "Free\nuntil noon.",
        time_between_minutes: 1440,
        notices: [{ id: loc, hours: 24 }],
      },
    });
  });

  it("a typed 0 is kept, no text is none, unticked is off", () => {
    expect(read({ buffer_after_hours: "0", [notice]: "0" })).toMatchObject({
      ok: true,
      payload: { enabled: false, cancel_text: null, time_between_minutes: 0, notices: [{ id: loc, hours: 0 }] },
    });
  });

  it("the time between and the notice at their edges; left empty is no answer", () => {
    const cases: [string, string, string | null][] = [
      ["buffer_after_hours", "168", null],
      ["buffer_after_hours", "168.01", "invalidHours"],
      ["buffer_after_hours", "0,5", "invalidHours"],
      ["buffer_after_hours", "", "bookingRulesTimeBetween"],
      [notice, "720", null],
      [notice, "721", "bookingRulesNotice"],
      [notice, "1.5", "bookingRulesNotice"],
      [notice, "", "bookingRulesNotice"],
      ["cancel_text", "x".repeat(1000), null],
      ["cancel_text", "x".repeat(1001), "onlineBookingTextLong"],
    ];
    for (const [name, text, error] of cases) {
      const answer = read({ ...filled, [name]: text });
      expect(answer.ok ? null : answer.errors[name], `${name} ${text.slice(0, 9)}`).toBe(error);
    }
  });

  it("where the pages are closed: it can't be switched on, and the rest is saved without touching the switch", () => {
    expect(read(filled, false)).toEqual({ ok: false, errors: { enabled: "onlineBookingNotOpen" } });
    const rest = read({ ...filled, enabled: "" }, false);
    expect(rest.ok && "enabled" in rest.payload).toBe(false);
  });

  it("the database's refusals, in words", () => {
    const say = (code: string, message: string) => onlineBookingErrorKey({ code, message });
    expect(say("42501", "only_owner_or_manager")).toBe("bookingRulesOwnerOrManager");
    expect(say("P0001", "time_between_and_notice_needed")).toBe("onlineBookingBothNeeded");
    expect(say("22023", "invalid_settings")).toBe("bookingRulesInvalid");
    expect(say("P0001", "location_not_found")).toBe("location_not_found");
    expect(say("57014", "canceling statement")).toBe("bookingRulesTryAgain");
    expect(say("XX000", "anything")).toBe("saveFailed");
  });
});
