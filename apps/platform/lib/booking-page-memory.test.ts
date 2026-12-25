import { describe, expect, it, vi } from "vitest";
import {
  bookedBefore, draftBefore, forgetDraft, keepDraft, keyFor, payingBefore, phoneStore, remember, startPaying, stopPaying, type Booked,
} from "./booking-page-memory";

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

describe("a booking that is being paid", () => {
  const typed = { name: "Anna Berg", phone: "+491711234567", email: "anna@example.test", hotel: "" };

  it("its key is kept for a day, each try has its own, and it is gone once the booking stands", () => {
    const s = store();
    const first = startPaying(s, "bsr", 0);
    expect(payingBefore(s, "bsr", 22 * HOUR)).toBe(first);
    expect(payingBefore(s, "other", 0)).toBeNull();
    expect(payingBefore(s, "bsr", 24 * HOUR)).toBeNull();
    const second = startPaying(s, "bsr", 0);
    expect(second).not.toBe(first);
    remember(s, "bsr", booked, 0);
    expect(payingBefore(s, "bsr", 0)).toBeNull();
    startPaying(s, "bsr", 0);
    stopPaying(s, "bsr");
    expect(payingBefore(s, "bsr", 0)).toBeNull();
  });

  it("what was typed waits for the way back in this tab, for an hour at most, and is taken out by reading it", () => {
    const tab = store();
    keepDraft(tab, "bsr", { typed, extras: ["a"], choice: "click" }, 0);
    expect(draftBefore(tab, "other", 0)).toBeNull();
    expect(draftBefore(tab, "bsr", 1)).toEqual({ typed, extras: ["a"], choice: "click" });
    expect(tab.kept.size).toBe(0);
    expect(draftBefore(tab, "bsr", 1)).toBeNull();
    keepDraft(tab, "bsr", { typed, extras: [], choice: "click" }, 0);
    expect(draftBefore(tab, "bsr", HOUR)).toBeNull();
    expect(tab.kept.size).toBe(0);
    // Booked, or over: nobody comes back to the boxes.
    keepDraft(tab, "bsr", { typed, extras: [], choice: "click" }, 0);
    forgetDraft(tab, "bsr");
    expect(tab.kept.size).toBe(0);
  });

  it("nothing typed is ever in the store that outlives the tab", () => {
    const s = store();
    startPaying(s, "bsr", 0);
    remember(s, "bsr", booked, 0);
    expect([...s.kept.values()].join()).not.toMatch(/Anna|\+49|@/);
  });

  it("a browser that forbids storage still pays", () => {
    const broken = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); }, removeItem: () => { throw new Error("no"); } };
    expect(startPaying(broken, "bsr", 0)).toMatch(/^[0-9a-f]{8}-/);
    expect(payingBefore(broken, "bsr", 0)).toBeNull();
    expect(() => stopPaying(broken, "bsr")).not.toThrow();
    expect(() => keepDraft(broken, "bsr", { typed, extras: [], choice: "" }, 0)).not.toThrow();
    expect(draftBefore(broken, "bsr", 0)).toBeNull();
  });
});
