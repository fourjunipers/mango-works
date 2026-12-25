import { describe, expect, it, vi } from "vitest";
import { bookedBefore, keyFor, phoneStore, remember, type Booked } from "./booking-page-memory";

const HOUR = 3_600_000;
const store = () => {
  const kept = new Map<string, string>();
  return {
    kept,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
};
const booked: Booked = { code: "K7M2QX", bike: "Click 125", bikes: 1, from: "2027-01-14T10:00", to: "2027-01-15T10:00", total: "130000", deposit: "0", bring: "130000" };

describe("the key for a repeat", () => {
  it("the same choice has the same key for a day, also after the page was closed; another choice or shop has its own", () => {
    const s = store();
    const key = keyFor(s, "bsr", "click 5 days", 0);
    expect(key).toMatch(/^[0-9a-f]{8}-/);
    expect(keyFor(s, "bsr", "click 5 days", 22 * HOUR)).toBe(key);
    expect(keyFor(s, "bsr", "click 6 days", HOUR)).not.toBe(key);
    const mine = keyFor(s, "bsr", "click 5 days", HOUR);
    expect(keyFor(s, "other", "click 5 days", HOUR)).not.toBe(mine);
    expect(keyFor(s, "bsr", "click 5 days", 25 * HOUR)).not.toBe(mine);
  });
  it("after a booking the next one has a new key, and the code is shown again for a day", () => {
    const s = store();
    const key = keyFor(s, "bsr", "a", 0);
    remember(s, "bsr", booked, 0);
    expect(bookedBefore(s, "bsr", 22 * HOUR)).toEqual(booked);
    expect(bookedBefore(s, "bsr", 24 * HOUR)).toBeNull();
    expect(bookedBefore(s, "other", 0)).toBeNull();
    expect(keyFor(s, "bsr", "a", 1)).not.toBe(key);
  });
  it("works without storage (a private window), and with nonsense in it", () => {
    const broken = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); }, removeItem: () => {} };
    expect(keyFor(broken, "bsr", "a", 0)).toMatch(/^[0-9a-f]{8}-/);
    expect(bookedBefore(broken, "bsr", 0)).toBeNull();
    vi.stubGlobal("window", { get localStorage() { throw new Error("SecurityError"); } });
    expect(bookedBefore(phoneStore(), "bsr", 0)).toBeNull();
    vi.unstubAllGlobals();
    const s = store();
    s.kept.set("mw_book_bsr", "{nonsense");
    s.kept.set("mw_booked_bsr", "null");
    expect(bookedBefore(s, "bsr", 0)).toBeNull();
    expect(keyFor(s, "bsr", "a", 0)).toMatch(/^[0-9a-f]{8}-/);
  });
});
