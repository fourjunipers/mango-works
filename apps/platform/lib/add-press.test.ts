import { describe, expect, it } from "vitest";
import { pressAfter, pressOf, type AddPress } from "./add-press";

const line = (quantity: number) => [
  { productId: "helmet", quantity, startsAt: "2026-12-26T03:00:00.000Z", endsAt: "2026-12-27T03:00:00.000Z" },
];
const now = (quantity = 2) => ({
  orderId: "order",
  asked: line(quantity),
  chosen: [],
  startsAt: "2026-12-26T03:00:00.000Z",
  endsAt: "2026-12-27T03:00:00.000Z",
  figures: { total: 20000, deposit: 0 },
});
let n = 0;
const key = () => `key-${++n}`;
const no = (reason: string) => ({ ok: false as const, refusal: { reason } });

describe("one press of Add products", () => {
  it("the same lines keep their key; a changed line gets a new one", () => {
    const first = pressOf(null, now(), key);
    expect(pressOf(first, now(), key)).toBe(first);
    expect(pressOf(first, now(3), key).key).not.toBe(first.key);
  });

  it("while it may have been saved, its lines and key stay, whatever is asked", () => {
    const first = pressOf(null, now(), key);
    for (const reason of ["no_answer", "server_error", "try_again"]) {
      const locked = pressAfter(first, no(reason)) as AddPress;
      expect(locked).toEqual({ ...first, locked: true });
      expect(pressOf(locked, now(3), key)).toBe(locked);
    }
  });

  it("a refusal from before the database was asked unlocks nothing; the database's own does", () => {
    const first = pressOf(null, now(), key);
    const locked = { ...first, locked: true };
    for (const reason of ["total_changed", "cant_be_priced", "location_needed", "not_allowed"]) {
      expect(pressAfter(locked, no(reason))).toEqual(locked);
      expect(pressAfter(first, no(reason))).toEqual(first);
    }
    for (const reason of ["unavailable", "not_booked", "hold_expired"])
      expect(pressAfter(locked, no(reason))).toEqual(first);
  });

  it("added, or the key was used for something else: forgotten", () => {
    const first = pressOf(null, now(), key);
    expect(pressAfter(first, { ok: true })).toBeNull();
    expect(pressAfter({ ...first, locked: true }, no("key_reused"))).toBeNull();
  });
});
