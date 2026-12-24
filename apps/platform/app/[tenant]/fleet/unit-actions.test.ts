/**
 * An outdated page asks, never refuses (fleet care 6, part F): what the
 * Details form and the staff's odometer box answer when the odometer was
 * changed, up or down, while the page was open. The session and the database are stand-ins; the
 * browser's side is in e2e-built/fleet-jobs-answers.spec.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { shownDetails, unitFormValues } from "@/lib/unit-form-values";

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  row: {} as Record<string, unknown>,
  unit: "km" as "km" | "mi",
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: {
      role: "owner",
      tenant: { id: "t1", slug: "bsr", currency: "THB", distanceUnit: state.unit },
    },
  }),
}));
vi.mock("@mango/db/platform-server", () => {
  const table = (name: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      is: () => query,
      then: (done: (response: object) => unknown) =>
        Promise.resolve({
          data: name === "units" ? [state.row] : [{ id: PRODUCT }],
          error: null,
        }).then(done),
    };
    return query;
  };
  return { createClient: async () => ({ rpc: state.rpc, from: table }) };
});

const UNIT = "00000000-0000-4000-8000-0000000000a1";
const PRODUCT = "00000000-0000-4000-8000-0000000000b1";
const PLACE = "00000000-0000-4000-8000-0000000000c1";
const { saveUnit, updateOdometer } = await import("./actions");

const OPENED = "2026-12-23T01:00:00.123456+00:00";
const NOW = "2026-12-23T02:00:00.654321+00:00";
const row = {
  id: UNIT,
  updated_at: OPENED,
  product_id: PRODUCT,
  location_id: PLACE,
  plate: "AB 1",
  plate_pending: false,
  frame_number: null,
  engine_number: null,
  colour: "Red",
  model_year: 2021,
  current_odometer_km: 20_000,
  notes: "Two\nlines",
};

/** What the page opened at 20,000 km sends, with what was typed since. */
function form(typed: Record<string, string>) {
  const v = unitFormValues(row, state.unit);
  const data = new FormData();
  for (const [name, value] of Object.entries({
    slug: "bsr",
    id: UNIT,
    updated_at: OPENED,
    upcoming_bookings: "0",
    odometer_shown: v.odometer,
    details_shown: shownDetails(v),
    model_choice: v.model_choice,
    location_id: v.location_id,
    plate: v.plate,
    frame_number: v.frame_number,
    engine_number: v.engine_number,
    colour: v.colour,
    model_year: v.model_year,
    odometer: v.odometer,
    notes: v.notes,
    ...typed,
  }))
    data.set(name, value);
  return data;
}
const sent = () => state.rpc.mock.calls.map(([, args]) => args);
const STALE = { data: { ok: false, reason: "stale" }, error: null };
const OK = { data: { ok: true }, error: null };
const lower = (current: number) => ({
  data: { ok: false, reason: "lower_reading", current },
  error: null,
});

beforeEach(() => {
  state.unit = "km";
  state.rpc.mockReset();
  // The odometer rose to 25,000 while the page was open.
  state.row = { ...row, updated_at: NOW, current_odometer_km: 25_000 };
});

describe("Details, opened before the odometer rose", () => {
  it("a number now below it asks, with the value of now, and what a yes sends saves", async () => {
    state.rpc.mockResolvedValueOnce(STALE).mockResolvedValueOnce(lower(25_000));
    const answer = await saveUnit({}, form({ odometer: "21000", colour: "Blue" }));
    expect(answer).toEqual({
      errors: { odometer: "odometerLower" },
      values: { current: "25000", unit: "km" },
      ask: { updated_at: NOW, confirm_lower: "1" },
    });
    // Nothing was confirmed on anybody's behalf.
    expect(sent()[1].p_expected_updated_at).toBe(NOW);
    expect(sent()[1].p_details).not.toHaveProperty("confirm_lower_odometer");

    state.rpc.mockResolvedValueOnce(OK);
    const yes = form({ odometer: "21000", colour: "Blue", ...answer.ask });
    expect(await saveUnit(answer, yes)).toEqual({ ok: true });
    expect(sent()[2]).toMatchObject({
      p_expected_updated_at: NOW,
      p_details: {
        colour: "Blue",
        current_odometer_km: 21_000,
        confirm_lower_odometer: true,
      },
    });
  });

  it("a yes that was given about the older value is asked again about the value of now", async () => {
    state.rpc.mockResolvedValueOnce(STALE).mockResolvedValueOnce(lower(25_000));
    const answer = await saveUnit({}, form({ odometer: "19000", confirm_lower: "1" }));
    expect(answer.values).toEqual({ current: "25000", unit: "km" });
    expect(sent()[1].p_details).not.toHaveProperty("confirm_lower_odometer");
  });

  it.each([
    ["still higher", 25_000, "26000"],
    ["a new odometer at 0 since: it would be undone", 0, "20100"],
    ["31,000 corrected to 13,000 since", 13_000, "20100"],
  ])("a higher number is asked about too: %s", async (_, now, typed) => {
    state.row = { ...row, updated_at: NOW, current_odometer_km: now };
    state.rpc.mockResolvedValueOnce(STALE);
    const answer = await saveUnit({}, form({ odometer: typed, colour: "Blue" }));
    expect(answer).toEqual({
      errors: { odometer: "odometerChanged" },
      values: { current: String(now), unit: "km" },
      ask: { updated_at: NOW },
    });
    // Nothing was sent after the refusal.
    expect(sent()).toHaveLength(1);

    state.rpc.mockResolvedValueOnce(OK);
    const yes = form({ odometer: typed, colour: "Blue", ...answer.ask });
    expect(await saveUnit(answer, yes)).toEqual({ ok: true });
    expect(sent()[1]).toMatchObject({
      p_expected_updated_at: NOW,
      p_details: { colour: "Blue", current_odometer_km: Number(typed) },
    });
  });

  it("a yes to that question after a colleague changed the colour: refused, and nothing is sent again", async () => {
    state.row = { ...row, updated_at: NOW, current_odometer_km: 0 };
    state.rpc.mockResolvedValue(STALE);
    const answer = await saveUnit({}, form({ odometer: "20100" }));
    state.row = { ...state.row, updated_at: "2026-12-23T03:00:00+00:00", colour: "Green" };
    expect(await saveUnit(answer, form({ odometer: "20100", ...answer.ask }))).toEqual({
      errors: { form: "staleUnit" },
    });
    expect(sent()).toHaveLength(2);
  });

  it("the very number of now asks nothing and is not sent; an untouched box is not a reading", async () => {
    state.rpc.mockResolvedValueOnce(STALE).mockResolvedValueOnce(OK);
    expect(await saveUnit({}, form({ odometer: "25,000" }))).toEqual({ ok: true });
    expect(sent()[1].p_details).not.toHaveProperty("current_odometer_km");

    state.rpc.mockReset().mockResolvedValueOnce(STALE).mockResolvedValueOnce(OK);
    expect(await saveUnit({}, form({ colour: "Blue" }))).toEqual({ ok: true });
    expect(sent()[1].p_details).not.toHaveProperty("current_odometer_km");
  });

  // 100.0 km shows as 62.1 mi, and 62.1 mi is 99.9 km.
  it("in miles, a number that shows the same as the record is that reading: nothing asked, no reading sent", async () => {
    state.unit = "mi";
    const boxes = { odometer_shown: "62.1", odometer: "062.1", colour: "Blue" };
    // On a page that is up to date.
    state.row = { ...row, current_odometer_km: 100 };
    state.rpc.mockResolvedValueOnce(OK);
    expect(await saveUnit({}, form(boxes))).toEqual({ ok: true });
    expect(sent()).toHaveLength(1);
    expect(sent()[0].p_details).toMatchObject({ colour: "Blue" });
    expect(sent()[0].p_details).not.toHaveProperty("current_odometer_km");
    // On one that showed 50 mi.
    state.row = { ...state.row, updated_at: NOW };
    state.rpc.mockReset().mockResolvedValueOnce(STALE).mockResolvedValueOnce(OK);
    expect(await saveUnit({}, form({ ...boxes, odometer_shown: "50" }))).toEqual({ ok: true });
    expect(sent()[1].p_details).not.toHaveProperty("current_odometer_km");
    // A lower number is a question as ever.
    state.rpc.mockReset().mockResolvedValueOnce(lower(100));
    expect(await saveUnit({}, form({ ...boxes, odometer: "62" }))).toMatchObject({
      errors: { odometer: "odometerLower" },
      values: { current: "62.1", unit: "mi" },
    });
  });

  it("the location and the plate's tick go along with the yes to the late question", async () => {
    state.row = { ...row, updated_at: NOW, current_odometer_km: 0 };
    state.rpc.mockResolvedValueOnce(STALE);
    const typed = { odometer: "20100", location_id: PRODUCT, plate: "", plate_pending: "on" };
    const answer = await saveUnit({}, form(typed));
    expect(answer).toMatchObject({ errors: { odometer: "odometerChanged" } });
    state.rpc.mockResolvedValueOnce(OK);
    expect(await saveUnit(answer, form({ ...typed, ...answer.ask }))).toEqual({ ok: true });
    expect(sent()[1]).toMatchObject({
      p_location_id: PRODUCT,
      p_details: { plate_pending: true, current_odometer_km: 20_100 },
    });
  });

  it("anything else changed by somebody else is still refused: a save never undoes it", async () => {
    for (const change of [
      { colour: "Green" },
      { notes: "Two" },
      { plate_pending: true },
      { location_id: PRODUCT },
      // Nothing the form shows, and the odometer did not move either.
      { current_odometer_km: 20_000 },
    ]) {
      state.rpc.mockReset().mockResolvedValue(STALE);
      state.row = { ...row, updated_at: NOW, current_odometer_km: 25_000, ...change };
      expect(await saveUnit({}, form({ odometer: "21000" }))).toEqual({
        errors: { form: "staleUnit" },
      });
      expect(sent()).toHaveLength(1);
    }
  });

  it("changed once more in between: refused, not tried for ever", async () => {
    state.rpc.mockResolvedValue(STALE);
    expect(await saveUnit({}, form({ odometer: "21000" }))).toEqual({
      errors: { form: "staleUnit" },
    });
    expect(sent()).toHaveLength(2);
  });
});

describe("the staff's odometer box, opened before the odometer rose", () => {
  const box = (typed: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries({ slug: "bsr", id: UNIT, ...typed }))
      data.set(name, value);
    return data;
  };
  it("asks with the value of now, in the shop's unit, and saves after the yes", async () => {
    state.unit = "mi";
    state.rpc.mockResolvedValueOnce(lower(16_093.4)).mockResolvedValueOnce(OK);
    const answer = await updateOdometer({}, box({ odometer: "9000" }));
    expect(answer).toEqual({
      errors: { odometer: "odometerLower" },
      values: { current: "10000", unit: "mi" },
      ask: { confirm_lower: "1" },
    });
    expect(sent()[0]).not.toHaveProperty("p_confirm_lower");
    expect(await updateOdometer(answer, box({ odometer: "9000", ...answer.ask }))).toEqual({ ok: true });
    expect(sent()[1].p_confirm_lower).toBe(true);
  });

  it("a yes is about the reading its question named: at another one by now it asks again, with that", async () => {
    state.rpc.mockResolvedValueOnce(lower(25_000));
    const yes = { odometer: "19000", confirm_lower: "1", confirm_about: "20000" };
    expect(await updateOdometer({}, box(yes))).toEqual({
      errors: { odometer: "odometerLower" },
      values: { current: "25000", unit: "km" },
      ask: { confirm_lower: "1" },
    });
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).not.toHaveProperty("p_confirm_lower");
  });

  it("at the reading it was about, the yes is passed on", async () => {
    state.rpc.mockResolvedValueOnce(lower(20_000)).mockResolvedValueOnce(OK);
    const yes = { odometer: "19000", confirm_lower: "1", confirm_about: "20000" };
    expect(await updateOdometer({}, box(yes))).toEqual({ ok: true });
    expect(sent()[1]).toMatchObject({ p_km: 19_000, p_confirm_lower: true });
  });

  // Its page showed 20,000 (the form sends that along).
  const shown = { odometer_shown: "20000" };
  it.each([
    ["a new odometer at 0 since: it would be undone", 0, "20100"],
    ["31,000 corrected to 13,000 since", 13_000, "20100"],
    ["it rose, and the number is still higher", 25_000, "26000"],
    ["it rose, and the number is lower", 25_000, "21000"],
  ])("changed since the page was opened: asked first, lower or higher: %s", async (_, now, typed) => {
    state.row = { ...row, current_odometer_km: now };
    const answer = await updateOdometer({}, box({ ...shown, odometer: typed }));
    expect(answer).toEqual({
      errors: { odometer: "odometerChanged" },
      values: { current: String(now), unit: "km" },
      ask: { confirm_lower: "1" },
    });
    expect(sent()).toHaveLength(0);

    // The yes, about the reading of now (the form sends it along).
    if (Number(typed) < now) state.rpc.mockResolvedValueOnce(lower(now));
    state.rpc.mockResolvedValueOnce(OK);
    const yes = box({ ...shown, odometer: typed, ...answer.ask, confirm_about: String(now) });
    expect(await updateOdometer(answer, yes)).toEqual({ ok: true });
    expect(sent().at(-1)).toMatchObject({ p_km: Number(typed) });
  });

  it("a yes given on the page, about 20,000, is not one about the new odometer; one about 0 is not one about 50", async () => {
    state.row = { ...row, current_odometer_km: 0 };
    const first = { ...shown, odometer: "19000", confirm_lower: "1", confirm_about: "20000" };
    expect(await updateOdometer({}, box(first))).toMatchObject({ values: { current: "0" } });
    state.row = { ...row, current_odometer_km: 50 };
    const second = { ...first, confirm_about: "0" };
    expect(await updateOdometer({}, box(second))).toMatchObject({ values: { current: "50" } });
    expect(sent()).toHaveLength(0);
  });

  it("the very number of now is that reading: nothing asked, nothing sent; in miles too", async () => {
    state.row = { ...row, current_odometer_km: 25_000 };
    expect(await updateOdometer({}, box({ ...shown, odometer: "25,000" }))).toEqual({ ok: true });
    // 100.0 km shows as 62.1 mi, and 62.1 mi is 99.9 km.
    state.unit = "mi";
    state.row = { ...row, current_odometer_km: 100 };
    const pages: Record<string, string>[] = [{ odometer_shown: "62.1" }, { odometer_shown: "50" }, {}];
    for (const page of pages)
      expect(await updateOdometer({}, box({ ...page, odometer: "62.1" }))).toEqual({ ok: true });
    expect(sent()).toHaveLength(0);
    // It became that reading only after the action had looked.
    state.row = { ...row, current_odometer_km: 80.5 };
    state.rpc.mockResolvedValueOnce(lower(100));
    expect(await updateOdometer({}, box({ odometer_shown: "50", odometer: "62.1" }))).toEqual({ ok: true });
    expect(sent()).toHaveLength(1);
    // 62 is a lower number: a question as ever.
    state.rpc.mockReset().mockResolvedValueOnce(lower(100));
    state.row = { ...row, current_odometer_km: 100 };
    expect(await updateOdometer({}, box({ odometer_shown: "62.1", odometer: "62" }))).toMatchObject({
      errors: { odometer: "odometerLower" },
    });
  });

  it("a page that is not outdated asks nothing about a higher number, in miles too", async () => {
    state.rpc.mockResolvedValue(OK);
    state.unit = "mi";
    state.row = { ...row, current_odometer_km: 16_093.4 };
    const miles = { odometer_shown: "10000", odometer: "10050" };
    expect(await updateOdometer({}, box(miles))).toEqual({ ok: true });
    expect(sent()).toHaveLength(1);
  });
});
