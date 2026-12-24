/** Fleet care's words, in both languages: schedules, states, what a task counts from. */
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import th from "@/messages/th.json";
import { serviceState, type ServiceSchedule } from "@mango/core/service-state";
import {
  countedWords,
  everyWords,
  stateWords,
  taskName,
  worstFirst,
  type CareT,
} from "./care-words";

const t = createTranslator({
  locale: "en",
  messages: en,
  namespace: "FleetCare",
}) as unknown as CareT;
const tTh = createTranslator({
  locale: "th",
  messages: th,
  namespace: "FleetCare",
}) as unknown as CareT;

const none = { every_km: null, every_days: null, every_months: null };
const every = (row: object) => everyWords(t, { ...none, ...row }, "km", "en");

describe("a schedule as a sentence", () => {
  it("km, days or months alone, and km with a time", () => {
    expect(every({ every_km: 3000, every_months: 3 })).toBe(
      "Every 3,000 km or 3 months, whichever comes first.",
    );
    expect(every({ every_km: 3000, every_days: 1 })).toBe(
      "Every 3,000 km or 1 day, whichever comes first.",
    );
    expect(every({ every_km: 3000 })).toBe("Every 3,000 km.");
    expect(every({ every_days: 90 })).toBe("Every 90 days.");
    expect(every({ every_days: 1 })).toBe("Every day.");
    expect(every({ every_months: 12 })).toBe("Every 12 months.");
    expect(every({ every_months: 1 })).toBe("Every month.");
    expect(every({})).toBeNull();
  });
  it("in the shop's unit", () => {
    expect(everyWords(t, { ...none, every_km: 3000 }, "mi", "en")).toBe(
      "Every 1,864.1 mi.",
    );
  });
  it("in Thai", () => {
    expect(
      everyWords(tTh, { ...none, every_days: 90 }, "km", "th"),
    ).toBe("ทุก 90 วัน");
    expect(
      everyWords(tTh, { ...none, every_km: 3000, every_months: 3 }, "km", "th"),
    ).toMatch(/^ทุก 3,000 .+ หรือ 3 เดือน แล้วแต่อย่างใดถึงก่อน$/);
  });
});

/** Counted from 1 Mar 2035 at 10,000 km, in Bangkok. */
const at = (schedule: ServiceSchedule, km: number, day: string) =>
  serviceState(
    { warnKm: 300, warnDays: 7, ...schedule },
    { on: "2035-03-01", km: 10000 },
    km,
    new Date(`${day}T05:00:00Z`),
    "Asia/Bangkok",
  );
const oil = { everyKm: 3000, everyDays: 90 };
const words = (...args: Parameters<typeof at>) =>
  stateWords(t, at(...args), "km", "en");

describe("a state in words", () => {
  it("due in: both limits, or the one there is", () => {
    expect(words(oil, 12880, "2035-05-21")).toBe("due in 120 km or 9 days");
    expect(words({ everyKm: 3000 }, 12880, "2035-05-21")).toBe("due in 120 km");
    expect(words({ everyDays: 90 }, 12880, "2035-05-29")).toBe("due in 1 day");
  });
  it("due: by the km, by the day", () => {
    expect(words(oil, 13000, "2035-04-01")).toBe("due now");
    expect(words(oil, 11000, "2035-05-30")).toBe("due today");
  });
  it("overdue: only by what is past", () => {
    expect(words(oil, 13340, "2035-04-01")).toBe("overdue by 340 km");
    expect(words(oil, 11000, "2035-06-02")).toBe("overdue by 3 days");
    expect(words(oil, 13340, "2035-05-31")).toBe("overdue by 340 km and 1 day");
  });
  it("in Thai", () => {
    const state = at({ everyDays: 90 }, 11000, "2035-06-02");
    expect(stateWords(tTh, state, "km", "th")).toBe("เลยกำหนดมา 3 วัน");
  });
});

it("worst first, then the shop's own order", () => {
  const row = (id: string, state: string, position: number) => ({
    id,
    position,
    state: { state },
  });
  const sorted = worstFirst([
    row("a", "fine", 1),
    row("b", "due", 4),
    row("c", "overdue", 3),
    row("d", "due_soon", 2),
    row("e", "overdue", 2),
  ] as never) as unknown as { id: string }[];
  expect(sorted.map((r) => r.id).join("")).toBe("ecbda");
});

it("a task's name: built in per language, the shop's own as typed", () => {
  expect(taskName(t, { code: "oil", name: null })).toBe("Oil change");
  expect(taskName(tTh, { code: "oil", name: null })).toBe("เปลี่ยนน้ำมันเครื่อง");
  expect(taskName(tTh, { code: null, name: "Chain" })).toBe("Chain");
});

it("what a task counts from", () => {
  const from = (kind: "job" | "last_done" | "start") =>
    countedWords(t, { on: "2035-03-01", km: 10000, kind }, "km", "en");
  expect(from("last_done")).toBe(
    "Counted from when it was last done: Mar 1, 2035 at 10,000 km.",
  );
  expect(from("start")).toBe(
    "Counted from the start of the schedule: Mar 1, 2035 at 10,000 km.",
  );
  expect(from("job")).toBe("Counted from the last job: Mar 1, 2035 at 10,000 km.");
});

it("what a task counts from once the odometer was changed: the day of the job or the start, the distance of the new odometer", () => {
  const from = (translate: CareT, locale: string, kind: "job" | "last_done" | "start") =>
    countedWords(
      translate,
      { on: "2035-03-01", km: 0, kind, odometer_changed: true },
      "km",
      locale,
    );
  const done =
    "Last done Mar 1, 2035. Distance counts from 0 km since the odometer was changed.";
  expect(from(t, "en", "job")).toBe(done);
  expect(from(t, "en", "last_done")).toBe(done);
  expect(from(t, "en", "start")).toBe(
    "Schedule started Mar 1, 2035. Distance counts from 0 km since the odometer was changed.",
  );
  expect(from(tTh, "th", "job")).toMatch(/^ทำครั้งล่าสุด .+ นับระยะทางจาก 0 .+ ตั้งแต่เปลี่ยนเลขไมล์$/);
  expect(from(tTh, "th", "start")).toMatch(/^เริ่มใช้รอบเช็กระยะ .+ นับระยะทางจาก 0 .+ ตั้งแต่เปลี่ยนเลขไมล์$/);
});

describe("the message block", () => {
  const keys = (value: object, path = ""): string[] =>
    Object.entries(value).flatMap(([key, inner]) =>
      typeof inner === "string" ? [path + key] : keys(inner, `${path}${key}.`),
    );
  const texts = (value: object): string[] =>
    Object.values(value).flatMap((v) => (typeof v === "string" ? [v] : texts(v)));
  it("has the same keys in both languages, no em dash, never 'at risk'", () => {
    expect(keys(th.FleetCare)).toEqual(keys(en.FleetCare));
    for (const text of [...texts(en.FleetCare), ...texts(th.FleetCare)]) {
      expect(text).not.toContain("—");
      expect(text).not.toMatch(/at risk|กม\./i);
      expect(text.trim()).not.toBe("");
    }
  });
});
