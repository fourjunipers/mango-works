// Fleet care 6 (issue 337): a refused hold leads to the order in its way
// only for those who may open it. The database gives a mechanic the number
// and no id (tests/db/maintenance-jobs.test.ts).
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { JobRefusal } from "@/lib/job-save";
import en from "@/messages/en.json";
import { JobRefusalMessage } from "./job-refusal";

const html = (refusal: Omit<JobRefusal, "ok">) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <JobRefusalMessage
        refusal={{ ok: false, ...refusal }}
        slug="shop"
        zone="Asia/Bangkok"
        unit="km"
        typedKm={50}
        names={{ belt: "Belt", oil: "Oil change" }}
      />
    </NextIntlClientProvider>,
  );
const booked = (orderId: string | null) =>
  html({
    reason: "unit_taken",
    freeUntil: null,
    conflict: {
      kind: "booking",
      orderId,
      orderNumber: 12,
      from: "2035-03-02T03:00:00+00:00",
      until: null,
      out: false,
    },
  });

describe("a job that was not saved", () => {
  it("staff get a link to the order; a mechanic its number alone", () => {
    expect(booked("abc")).toContain('href="/shop/orders/abc"');
    const mechanic = booked(null);
    expect(mechanic).toContain("Order #12");
    expect(mechanic).not.toContain("<a ");
  });
  it("only the answers that are open have a button; with none it says what to do", () => {
    const question = { current: 100, fromVoid: false, earlier: null, later: null };
    const asked = html({
      reason: "lower_reading",
      question: { ...question, answers: ["odometer_wrong"] },
    });
    expect(asked.match(/<button/g)).toHaveLength(1);
    expect(asked).toContain("The odometer was wrong");
    const above = html({
      reason: "above_odometer",
      question: { ...question, current: 40, answers: ["log_only"] },
    });
    expect(above.match(/<button/g)).toHaveLength(1);
    for (const words of [
      "50 km is more than the odometer shows now, 40 km.",
      "Nothing is saved yet. Which is it?",
      "Save it with 50 km",
      "The odometer stays at 40 km.",
    ])
      expect(above).toContain(words);
    const none = html({ reason: "above_odometer", question: { ...question, answers: [] } });
    expect(none).not.toContain("<button");
    expect(none).toContain("Check the day and the distance above.");
  });
  it("names the archived tasks", () => {
    expect(html({ reason: "task_archived", taskIds: ["belt"] })).toContain(
      "Belt was archived by someone else.",
    );
  });
});
