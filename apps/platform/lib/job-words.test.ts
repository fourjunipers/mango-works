/** Fleet care 6: the odometer's questions and a refused hold, in plain words. */
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import { answerWords, conflictWords, questionWords, type JobT } from "./job-words";

const t = createTranslator({ locale: "en", messages: en, namespace: "FleetJobs" }) as unknown as JobT;
const show = { unit: "km", locale: "en-GB", zone: "Asia/Bangkok" } as const;
const asked = {
  current: 13_000,
  fromVoid: false,
  earlier: { km: 12_000, at: "2035-03-01T03:00:00.123456+00:00" },
  later: { km: 13_000, at: "2035-03-05T03:00:00+00:00" },
  answers: [] as ("earlier_today" | "log_only" | "odometer_wrong")[],
};

describe("the odometer's questions", () => {
  it("each says what doesn't fit, with the readings and their days", () => {
    expect(questionWords(t, "lower_reading", asked, 11_000, show)).toBe(
      "11,000 km is less than 12,000 km, the reading of 1 Mar 2035, 10:00.",
    );
    expect(questionWords(t, "lower_reading", asked, 12_500, show)).toBe(
      "The odometer already shows 13,000 km, more than 12,500 km.",
    );
    expect(questionWords(t, "above_later_reading", asked, 14_000, show)).toBe(
      "14,000 km is more than 13,000 km, the reading after it, of 5 Mar 2035, 10:00.",
    );
    expect(questionWords(t, "above_odometer", asked, 14_000, show)).toBe(
      "14,000 km is more than the odometer shows now, 13,000 km. If that is right, update the odometer first, then save the job.",
    );
  });
  it("a reading that came from a voided job is said to", () => {
    expect(questionWords(t, "lower_reading", { ...asked, fromVoid: true }, 12_500, show)).toBe(
      "12,500 km is less than the odometer shows, 13,000 km. That reading came from a job that was voided.",
    );
  });
  it("each answer says what becomes of the odometer", () => {
    const words = (answer: (typeof asked.answers)[number]) =>
      answerWords(t, answer, asked, 12_500, show);
    expect(words("earlier_today")).toEqual({
      label: "It was done earlier today",
      help: "The odometer stays at 13,000 km.",
    });
    expect(words("log_only")).toEqual({
      label: "Save it with 12,500 km",
      help: "The odometer stays at 13,000 km.",
    });
    expect(words("odometer_wrong")).toEqual({
      label: "The odometer was wrong",
      help: "The odometer is set to 12,500 km.",
    });
  });
});

describe("a refused hold", () => {
  const booking = {
    kind: "booking" as const,
    orderId: "o",
    orderNumber: 12,
    from: "2035-03-02T03:00:00+00:00",
    until: "2035-03-04T03:00:00+00:00",
    out: false,
  };
  it("a booking: which order, from when to when, and until when the vehicle is free", () => {
    expect(conflictWords(t, booking, booking.from, show)).toEqual({
      why: "Order #12 has this vehicle from 2 Mar 2035, 10:00 until 4 Mar 2035, 10:00.",
      then: "It is free until 2 Mar 2035, 10:00. Choose an earlier end, or save the job without blocking the vehicle.",
    });
  });
  it("out now, a job, downtime with no end: never free in between", () => {
    expect(conflictWords(t, { ...booking, out: true }, null, show)).toEqual({
      why: "This vehicle is out on order #12.",
      then: "Save the job without blocking the vehicle, and block it when it is back.",
    });
    const other = { ...booking, orderNumber: null, until: null };
    expect(conflictWords(t, { ...other, kind: "job" }, null, show).why).toBe(
      "Another maintenance job blocks this vehicle from 2 Mar 2035, 10:00, with no end.",
    );
    expect(conflictWords(t, { ...other, kind: "downtime" }, null, show)).toEqual({
      why: "This vehicle has downtime from 2 Mar 2035, 10:00, with no end.",
      then: "Save the job without blocking the vehicle, or end that first.",
    });
  });
});
