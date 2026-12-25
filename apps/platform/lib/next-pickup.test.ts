import { describe, expect, it, vi } from "vitest";
import { newOrderAsks, nextPickupTime, readNextPickups } from "./next-pickup";

const BIKE = "00000000-0000-4000-8000-0000000000d1";
const CAR = "00000000-0000-4000-8000-0000000000d2";
const HELMET = "00000000-0000-4000-8000-0000000000d3";
const UNIT = "00000000-0000-4000-8000-0000000000e1";
const LOC = "00000000-0000-4000-8000-0000000000a1";
const span = { pickupAt: "2027-03-08T03:30:00.000Z", returnAt: "2027-03-08T11:00:00.000Z" };
const line = (productId: string, unitId: string | null = null, dates = span) => ({
  productId,
  unitId,
  ...dates,
});

describe("newOrderAsks(): what New order asks, one per line", () => {
  it("a vehicle line asks for its bike, or for the one it would get; nothing for gear", () => {
    expect(newOrderAsks([line(BIKE, UNIT), line(CAR), line(HELMET)], new Set([BIKE, CAR]), LOC)).toEqual([
      { product_id: BIKE, location_id: LOC, starts_at: span.pickupAt, ends_at: span.returnAt, unit_id: UNIT },
      { product_id: CAR, location_id: LOC, starts_at: span.pickupAt, ends_at: span.returnAt, nth: 1, not_unit_ids: [] },
      null,
    ]);
  });

  it("the second unnamed line of a model asks for the second bike, and none for one another line names", () => {
    const asks = newOrderAsks([line(BIKE), line(BIKE, UNIT), line(BIKE)], new Set([BIKE]), LOC);
    expect(asks.map((a) => a && "nth" in a && [a.nth, a.not_unit_ids])).toEqual([
      [1, [UNIT]],
      false,
      [2, [UNIT]],
    ]);
  });

  it("dates that don't make a rental ask nothing", () => {
    expect(
      newOrderAsks([line(BIKE, null, { pickupAt: span.returnAt, returnAt: span.pickupAt })], new Set([BIKE]), LOC),
    ).toEqual([null]);
  });
});

describe("readNextPickups()", () => {
  it("asks once for the lines that ask, and answers in the lines' order", async () => {
    const rpc = vi.fn(async () => ({
      data: [{ next_pickup: "2027-03-09T02:00:00+00:00" }, { next_pickup: null }],
      error: null,
    }));
    const [a, , c] = newOrderAsks([line(BIKE), line(HELMET), line(CAR)], new Set([BIKE, CAR]), LOC);
    expect(await readNextPickups({ rpc } as never, "t1", [a, null, c])).toEqual([
      "2027-03-09T02:00:00+00:00",
      null,
      null,
    ]);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("next_pickups", { p_tenant_id: "t1", p_items: [a, c] });
  });

  it("nothing to ask: no call; a read that fails leaves the line out and never the screen", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: "no" } }));
    expect(await readNextPickups({ rpc } as never, "t1", [null])).toEqual([null]);
    expect(rpc).not.toHaveBeenCalled();
    const [a] = newOrderAsks([line(BIKE)], new Set([BIKE]), LOC);
    expect(await readNextPickups({ rpc } as never, "t1", [a])).toEqual([null]);
    expect(await readNextPickups({} as never, "t1", [a])).toEqual([null]);
  });
});

it("the time on the shop's clock, in words", () => {
  expect(nextPickupTime("2027-03-09T02:00:00Z", "en", "Asia/Bangkok")).toBe("Tuesday 09:00");
  expect(nextPickupTime("2027-03-09T02:00:00Z", "en", "America/New_York")).toBe("Monday 21:00");
  expect(nextPickupTime("2027-03-09T02:00:00Z", "th", "Asia/Bangkok")).toBe("วันอังคาร 09:00");
});
