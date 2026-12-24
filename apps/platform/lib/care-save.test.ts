/** Fleet care's saves: the database's answers as reasons, and what is sent. */
import { describe, expect, it, vi } from "vitest";
import { careReason, saveLastDone, type CareDb } from "./care-save";

const db = (...answers: { data?: unknown; error?: unknown }[]) => {
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    void fn;
    void args;
    const next = answers.shift()!;
    return { data: next.data ?? null, error: (next.error ?? null) as never };
  });
  return { rpc, client: { rpc } as unknown as CareDb };
};
const ids = { tenantId: "t", unitId: "u", taskId: "k" };

describe("a raised error as a reason", () => {
  it("a lock not had in time, a timeout, a deadlock: try again", () => {
    for (const code of ["55P03", "57014", "40P01"])
      expect(careReason({ code, message: "x" })).toBe("try_again");
  });
  it("our own reasons, under their own codes only", () => {
    expect(careReason({ code: "P0001", message: "date_in_future" })).toBe("date_in_future");
    expect(careReason({ code: "22023", message: "not_a_vehicle" })).toBe("not_a_vehicle");
    expect(careReason({ code: "42501", message: "only_owner_or_manager" })).toBe(
      "only_owner_or_manager",
    );
    expect(careReason({ code: "42501", message: "permission denied" })).toBe("not_allowed");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(careReason({ code: "22023", message: "date_in_future" })).toBe("failed");
    expect(careReason({ code: "XX000", message: "name_taken" })).toBe("failed");
  });
});

describe("last done", () => {
  it("sends the day and the km; removing sends neither", async () => {
    const { rpc, client } = db({ data: { ok: true } }, { data: { ok: true } });
    expect(
      await saveLastDone(client, ids, { on: "2035-03-01", km: 10 }, "km"),
    ).toEqual({ ok: true });
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_done_on: "2035-03-01", p_km: 10 });
    await saveLastDone(client, ids, null, "km");
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_done_on: null, p_km: null });
  });
  it("above the odometer: refused with the reading there is", async () => {
    const { client } = db({ data: { ok: false, reason: "above_odometer", current: 9000 } });
    expect(await saveLastDone(client, ids, { on: "2035-03-01", km: 9500 }, "km")).toEqual({
      ok: false,
      reason: "above_odometer",
      currentKm: 9000,
    });
  });
  it("the yes to it is sent only when it was given", async () => {
    const { rpc, client } = db({ data: { ok: true } }, { data: { ok: true } });
    const done = { on: "2035-03-01", km: 9500 };
    await saveLastDone(client, ids, done, "km");
    expect(rpc.mock.calls[0]![1]).not.toHaveProperty("p_above_ok");
    await saveLastDone(client, ids, done, "km", true);
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_km: 9500, p_above_ok: true });
  });
  it("in miles, the very reading on show is taken though it converts a hair above", async () => {
    const { rpc, client } = db(
      { data: { ok: false, reason: "above_odometer", current: 100.2 } },
      { data: { ok: true } },
    );
    // 100.2 km is shown as 62.3 mi, which converts back to 100.3 km.
    expect(await saveLastDone(client, ids, { on: "2035-03-01", km: 100.3 }, "mi")).toEqual({
      ok: true,
    });
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_km: 100.2 });
  });
});
