import { describe, expect, it, vi } from "vitest";
import {
  bookedBefore, draftBefore, dropOldDrafts, forgetBooked, forgetDraft, keepDraft, keyFor, payingBefore, phoneStore, remember, startPaying, stopPaying,
} from "./booking-page-memory";

const HOUR = 3_600_000;
const MINUTE = 60_000;
const store = () => {
  const kept = new Map<string, string>();
  return {
    kept,
    get length() { return kept.size; },
    key: (n: number) => [...kept.keys()][n] ?? null,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
};
const BOOKED = "10000000-0000-4000-8000-000000000001";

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
  it("after a booking the next one has a new key, and its key is kept for a day", () => {
    const s = store();
    const key = keyFor(s, "bsr", "a", 0);
    remember(s, "bsr", BOOKED, 0);
    expect(bookedBefore(s, "bsr", 22 * HOUR)).toBe(BOOKED);
    expect(bookedBefore(s, "bsr", 24 * HOUR)).toBeNull();
    expect(bookedBefore(s, "other", 0)).toBeNull();
    expect(keyFor(s, "bsr", "a", 1)).not.toBe(key);
    forgetBooked(s, "bsr");
    expect(bookedBefore(s, "bsr", 0)).toBeNull();
  });
  it("only the key: nothing that could be out of date, and what an earlier version kept is not believed", () => {
    const s = store();
    remember(s, "bsr", BOOKED, 0);
    expect([...s.kept.values()]).toEqual([JSON.stringify({ at: 0, value: BOOKED })]);
    s.kept.set("mw_booked_bsr", JSON.stringify({ at: 0, value: { code: "K7M2QX" } }));
    expect(bookedBefore(s, "bsr", 0)).toBeNull();
  });
  it("works without storage (a private window), and with nonsense in it", () => {
    const broken = { length: 0, key: () => null, getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); }, removeItem: () => {} };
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
    remember(s, "bsr", BOOKED, 0);
    expect(payingBefore(s, "bsr", 0)).toBeNull();
    startPaying(s, "bsr", 0);
    stopPaying(s, "bsr");
    expect(payingBefore(s, "bsr", 0)).toBeNull();
  });

  it("what was typed waits for the way back in this tab, for 15 minutes at most, and is taken out by reading it", () => {
    const tab = store();
    keepDraft(tab, "bsr", { typed, extras: ["a"], choice: "click" }, 0);
    expect(draftBefore(tab, "other", 0)).toBeNull();
    expect(draftBefore(tab, "bsr", 1)).toEqual({ typed, extras: ["a"], choice: "click" });
    expect(tab.kept.size).toBe(0);
    expect(draftBefore(tab, "bsr", 1)).toBeNull();
    keepDraft(tab, "bsr", { typed, extras: [], choice: "click" }, 0);
    expect(draftBefore(tab, "bsr", 15 * MINUTE)).toBeNull();
    expect(tab.kept.size).toBe(0);
    // Booked, or over: nobody comes back to the boxes.
    keepDraft(tab, "bsr", { typed, extras: [], choice: "click" }, 0);
    forgetDraft(tab, "bsr");
    expect(tab.kept.size).toBe(0);
  });

  it("after 15 minutes it leaves the tab also when nobody reads it, whichever shop's it is", () => {
    const tab = store();
    keepDraft(tab, "bsr", { typed, extras: [], choice: "click" }, 0);
    keepDraft(tab, "other", { typed, extras: [], choice: "click" }, 5 * MINUTE);
    tab.kept.set("something_else", "stays");
    dropOldDrafts(tab, 14 * MINUTE);
    expect(tab.kept.size).toBe(3);
    dropOldDrafts(tab, 15 * MINUTE);
    expect([...tab.kept.keys()]).toEqual(["mw_typed_other", "something_else"]);
    dropOldDrafts(tab, 20 * MINUTE);
    expect([...tab.kept.keys()]).toEqual(["something_else"]);
    tab.kept.set("mw_typed_bsr", "{nonsense");
    dropOldDrafts(tab, 0);
    expect(tab.kept.has("mw_typed_bsr")).toBe(false);
  });

  it("nothing typed is ever in the store that outlives the tab", () => {
    const s = store();
    startPaying(s, "bsr", 0);
    remember(s, "bsr", BOOKED, 0);
    expect([...s.kept.values()].join()).not.toMatch(/Anna|\+49|@/);
  });

  it("a browser that forbids storage still pays", () => {
    const broken = { get length(): number { throw new Error("no"); }, key: () => null, getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); }, removeItem: () => { throw new Error("no"); } };
    expect(startPaying(broken, "bsr", 0)).toMatch(/^[0-9a-f]{8}-/);
    expect(payingBefore(broken, "bsr", 0)).toBeNull();
    expect(() => stopPaying(broken, "bsr")).not.toThrow();
    expect(() => keepDraft(broken, "bsr", { typed, extras: [], choice: "" }, 0)).not.toThrow();
    expect(draftBefore(broken, "bsr", 0)).toBeNull();
    expect(() => dropOldDrafts(broken, 0)).not.toThrow();
  });
});
