import { describe, expect, it, vi } from "vitest";
import { keepTheMoney } from "./keep-the-money";

const kept = { ok: true as const };
const nothing = { ok: false as const, reason: "no_credit" };

describe("Keep the money keeps what the screen said, and no more", () => {
  it("฿750 shown and ฿750 there: kept", async () => {
    const write = vi.fn(async () => kept);
    expect(await keepTheMoney(75000, async () => 75000, write)).toBe(kept);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("฿1,500 there by now: nothing is kept, and the new amount is said", async () => {
    const write = vi.fn(async () => kept);
    expect(await keepTheMoney(75000, async () => 150000, write)).toEqual({
      ok: false,
      reason: "keep_changed",
      amount: 150000,
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("sent again after a lost answer, all kept already: the database's own answer", async () => {
    expect(await keepTheMoney(75000, async () => 0, async () => nothing)).toBe(nothing);
  });

  it("the amount can't be read: nothing is kept", async () => {
    const write = vi.fn(async () => kept);
    expect(await keepTheMoney(75000, async () => null, write)).toEqual({
      ok: false,
      reason: "server_error",
    });
    expect(write).not.toHaveBeenCalled();
  });
});
