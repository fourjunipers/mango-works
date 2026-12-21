import { describe, expect, it } from "vitest";
import {
  odometerAnswer,
  odometerEdited,
  recordOdometer,
  type OdometerDb,
} from "./odometer-save";

function db(
  result: { data?: unknown; error?: { code?: string; message: string } | null },
  calls: unknown[] = [],
): OdometerDb {
  return {
    rpc: async (fn, args) => {
      calls.push([fn, args]);
      return { data: result.data ?? null, error: result.error ?? null };
    },
  };
}

const reading = { unitId: "unit", km: 12000.5, confirmLower: false };

describe("recordOdometer", () => {
  it("sends the confirmation only when it is true", async () => {
    const calls: unknown[] = [];
    await recordOdometer(db({ data: { ok: true } }, calls), "shop", reading);
    await recordOdometer(db({ data: { ok: true } }, calls), "shop", {
      ...reading,
      confirmLower: true,
    });
    expect(calls).toEqual([
      [
        "record_odometer",
        { p_tenant_id: "shop", p_unit_id: "unit", p_km: 12000.5 },
      ],
      [
        "record_odometer",
        {
          p_tenant_id: "shop",
          p_unit_id: "unit",
          p_km: 12000.5,
          p_confirm_lower: true,
        },
      ],
    ]);
  });

  it.each(["55P03", "57014", "40P01"])(
    "%s is try_again: nothing was written",
    async (code) => {
      expect(
        await recordOdometer(
          db({ error: { code, message: "x" } }),
          "shop",
          reading,
        ),
      ).toEqual({ ok: false, reason: "try_again" });
    },
  );

  it("any other error is a failed save, whatever its message says", async () => {
    expect(
      await recordOdometer(
        db({ error: { code: "P0001", message: "try_again" } }),
        "shop",
        reading,
      ),
    ).toEqual({ ok: false, reason: "failed" });
  });

  it("passes on the database's own answers", async () => {
    expect(
      await recordOdometer(
        db({ data: { ok: false, reason: "lower_reading", current: 12600 } }),
        "shop",
        reading,
      ),
    ).toEqual({ ok: false, reason: "lower_reading", currentKm: 12600 });
    for (const reason of ["not_allowed", "try_again"] as const)
      expect(
        await recordOdometer(
          db({ data: { ok: false, reason } }),
          "shop",
          reading,
        ),
      ).toEqual({ ok: false, reason });
  });
});

describe("odometerAnswer", () => {
  it("an answer it does not know is a failed save, never ok", () => {
    for (const data of [
      null,
      undefined,
      {},
      { ok: "true" },
      { ok: false, reason: "lower_reading" },
      { ok: false, reason: "something_new" },
    ])
      expect(odometerAnswer(data)).toEqual({ ok: false, reason: "failed" });
  });
});

describe("odometerEdited", () => {
  it("the text the form was opened with is not a reading; anything else is", () => {
    expect(odometerEdited("7456.5", "7456.5")).toBe(false);
    expect(odometerEdited(" 7456.5 ", "7456.5")).toBe(false);
    expect(odometerEdited("7456.6", "7456.5")).toBe(true);
    expect(odometerEdited("7,456.5", "7456.5")).toBe(true);
    expect(odometerEdited("", "7456.5")).toBe(true);
  });

  it("a form that does not say what it showed (an old page still open) counts as edited", () => {
    expect(odometerEdited("7456.5", null)).toBe(true);
  });
});
