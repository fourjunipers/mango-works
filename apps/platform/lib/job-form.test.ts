/** The job form (fleet care 6): what is typed as what a job function takes. */
import { describe, expect, it } from "vitest";
import { readJob, typedJob, type SavedJob, type TypedJob } from "./job-form";

const ctx = { unit: "km", currency: "THB", zone: "Asia/Bangkok" } as const;
const blank = typedJob(null, ctx, "2035-03-01");
const log = (part: Partial<TypedJob>) =>
  readJob("log", { ...blank, reading: "13000", ...part }, blank, null, ctx);
const start = (part: Partial<TypedJob>) =>
  readJob("start", { ...blank, ...part }, blank, null, ctx);

const saved: SavedJob = {
  id: "job",
  status: "open",
  // More digits than a JavaScript Date keeps.
  updatedAt: "2035-03-01T03:04:05.123456+00:00",
  tasks: [
    { id: "oil", note: "10W-40" },
    { id: "brakes", note: null },
  ],
  notes: "Noise at the back",
  doneByKind: "in_house",
  doneByUser: "u1",
  garage: null,
  parts: 12_050,
  labour: null,
  hold: {
    blockId: "block",
    from: "2035-03-01T03:00:00.001+00:00",
    until: "2035-03-02T11:00:00.654321+00:00",
    running: true,
  },
};
const shown = typedJob(saved, ctx, "2035-03-01");
const edit = (part: Partial<TypedJob>, job = saved) => {
  const was = typedJob(job, ctx, "2035-03-01");
  return readJob("edit", { ...was, ...part }, was, job, ctx);
};

describe("a job that is done already", () => {
  it("the shortest form: tasks, the day, the reading; nothing else is sent", () => {
    expect(log({ tasks: ["oil"] })).toEqual({
      job: {
        tasks: [{ task_id: "oil", note: null }],
        done_on: "2035-03-01",
        odometer_km: 13_000,
      },
    });
  });
  it("needs a task or a note, a day and a reading", () => {
    expect(log({ reading: "", date: "" })).toEqual({
      errors: { tasks: "nothing", date: "date", reading: "distance" },
    });
    expect(log({ notes: "  \n " })).toEqual({ errors: { tasks: "nothing" } });
    expect(log({ notes: " Washed " })).toMatchObject({ job: { notes: "Washed" } });
    expect(log({ tasks: ["oil"], date: "0026-03-01" })).toEqual({
      errors: { date: "date" },
    });
  });
  it("costs in the shop's money; 0 is an amount, blank is none", () => {
    expect(log({ tasks: ["oil"], parts: "1,250.50", labour: "0" })).toMatchObject({
      job: { parts_cost: 125_050, labour_cost: 0 },
    });
    expect(log({ tasks: ["oil"], parts: "80" })).toMatchObject({
      job: { parts_cost: 8_000, labour_cost: null },
    });
    expect(log({ tasks: ["oil"], labour: "1.234" })).toEqual({
      errors: { labour: "money" },
    });
  });
  it("miles go as km", () => {
    const read = readJob(
      "log",
      { ...blank, tasks: ["oil"], reading: "100" },
      blank,
      null,
      { ...ctx, unit: "mi" },
    );
    expect(read).toMatchObject({ job: { odometer_km: 160.9 } });
  });
  it("who did it: a person, our team, or a garage with its name", () => {
    const who = (part: Partial<TypedJob>) => log({ tasks: ["oil"], ...part });
    expect(who({ who: "u2" })).toMatchObject({
      job: { done_by_kind: "in_house", done_by_user: "u2", garage_name: null },
    });
    expect(who({ who: "team" })).toMatchObject({
      job: { done_by_kind: "in_house", done_by_user: null, garage_name: null },
    });
    expect(who({ who: "garage", garage: " Somchai " })).toMatchObject({
      job: { done_by_kind: "garage", done_by_user: null, garage_name: "Somchai" },
    });
    // A garage typed before the choice was changed is not sent with a person.
    expect(who({ who: "u2", garage: "Somchai" })).toMatchObject({
      job: { garage_name: null },
    });
  });
  it("a note or a garage's name that is too long is said, not cut", () => {
    expect(log({ notes: "x".repeat(2001) })).toEqual({ errors: { notes: "noteTooLong" } });
    expect(
      log({ tasks: ["oil"], who: "garage", garage: "x".repeat(201) }),
    ).toEqual({ errors: { garage: "garageTooLong" } });
  });
});

describe("the hold", () => {
  const until = "2035-03-02T18:00";
  it("not asked for: no key at all", () => {
    const { job } = start({ tasks: ["oil"], until }) as { job: object };
    expect(Object.keys(job)).toEqual(["tasks"]);
  });
  it("until a time at the vehicle's place, or until the job is closed", () => {
    expect(start({ tasks: ["oil"], block: true, untilClosed: false, until })).toMatchObject({
      job: { hold: true, hold_until: "2035-03-02T11:00:00.000Z" },
    });
    expect(start({ tasks: ["oil"], block: true })).toMatchObject({
      job: { hold: true, hold_until: null },
    });
    expect(
      start({ tasks: ["oil"], block: true, untilClosed: false, until: "" }),
    ).toEqual({ errors: { until: "until" } });
  });
  it("editing: untouched, its keys stay away whatever else changes", () => {
    expect(edit({ notes: "Fixed" })).toEqual({ job: { notes: "Fixed" } });
  });
  it("editing: changed, it goes with the hold as the database wrote it, to the microsecond", () => {
    expect(edit({ until: "2035-03-03T18:00" })).toEqual({
      job: {
        hold: true,
        hold_until: "2035-03-03T11:00:00.000Z",
        hold_seen: { block_id: "block", until: "2035-03-02T11:00:00.654321+00:00" },
      },
    });
    expect(edit({ untilClosed: true })).toMatchObject({ job: { hold: true, hold_until: null } });
    expect(edit({ block: false })).toEqual({ job: { hold: false } });
  });
  it("a job without a hold gets one: seen is null; one that has ended is not shown as running", () => {
    expect(edit({ block: true }, { ...saved, hold: null })).toEqual({
      job: { hold: true, hold_until: null, hold_seen: null },
    });
    const ended = { ...saved, hold: { ...saved.hold!, running: false } };
    expect(typedJob(ended, ctx, "2035-03-01").block).toBe(false);
    expect(edit({ notes: "x" }, ended)).toEqual({ job: { notes: "x" } });
    expect(edit({ block: true }, ended)).toMatchObject({
      job: { hold: true, hold_seen: { block_id: "block" } },
    });
  });
});

describe("a job that is there", () => {
  it("only what changed is sent", () => {
    expect(edit({})).toEqual({ job: {} });
    expect(edit({ tasks: ["brakes", "oil"] })).toEqual({ job: {} });
    expect(edit({ labour: "5" })).toEqual({ job: { labour_cost: 500 } });
    expect(edit({ parts: "" })).toEqual({ job: { parts_cost: null } });
    expect(edit({ notes: "" })).toEqual({ job: { notes: null } });
  });
  it("the whole new list of tasks, each kept one with its own note", () => {
    expect(edit({ tasks: ["oil", "belt"] })).toEqual({
      job: {
        tasks: [
          { task_id: "oil", note: "10W-40" },
          { task_id: "belt", note: null },
        ],
      },
    });
  });
  it("closing: the day and the reading, and what changed", () => {
    expect(
      readJob("close", { ...shown, reading: "13,100.5" }, shown, saved, ctx),
    ).toEqual({ job: { done_on: "2035-03-01", odometer_km: 13_100.5 } });
  });
  it("closing never sends the hold: the job ends it itself", () => {
    expect(
      readJob("close", { ...shown, reading: "1", block: false }, shown, saved, ctx),
    ).toEqual({ job: { done_on: "2035-03-01", odometer_km: 1 } });
  });
});

describe("costs after an answer", () => {
  const read = (use: "log" | "edit", part: Partial<TypedJob>, costs: "both" | "none") => {
    const was = use === "edit" ? shown : blank;
    return readJob(use, { ...was, reading: "1", tasks: ["oil"], ...part }, was, use === "edit" ? saved : null, ctx, costs);
  };
  it("once sent, both keys go every time: one taken out goes as none", () => {
    expect(read("log", {}, "both")).toMatchObject({
      job: { parts_cost: null, labour_cost: null },
    });
    expect(read("edit", { tasks: shown.tasks }, "both")).toEqual({
      job: { parts_cost: 12_050, labour_cost: null },
    });
  });
  it("once refused, neither goes, whatever the boxes hold", () => {
    expect(read("edit", { tasks: shown.tasks, parts: "", labour: "x" }, "none")).toEqual({ job: {} });
    expect(read("log", { parts: "5" }, "none")).toEqual({
      job: {
        tasks: [{ task_id: "oil", note: null }],
        done_on: "2035-03-01",
        odometer_km: 1,
      },
    });
  });
});
