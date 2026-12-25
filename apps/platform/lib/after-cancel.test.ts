import { describe, expect, it } from "vitest";
import { nextAfterCancel, type AfterCancel } from "./after-cancel";

const at = { canceled: true, credit: 75000, deposit: 200000 };
const both: AfterCancel[] = ["refund", "deposit"];

describe("what opens by itself after Cancel order", () => {
  it("the refund first, then the deposit, then nothing", () => {
    expect(nextAfterCancel(both, at)).toEqual({ open: "refund", rest: ["deposit"] });
    expect(nextAfterCancel(["deposit"], at)).toEqual({ open: "deposit", rest: [] });
    expect(nextAfterCancel([], at)).toBeNull();
  });

  it("waits until the page has read the canceled order", () => {
    expect(nextAfterCancel(both, { ...at, canceled: false })).toBeNull();
  });

  it("a step with nothing to give back is left out", () => {
    expect(nextAfterCancel(both, { ...at, credit: 0 })).toEqual({ open: "deposit", rest: [] });
    expect(nextAfterCancel(both, { ...at, credit: 0, deposit: 0 })).toEqual({ open: null, rest: [] });
  });
});
