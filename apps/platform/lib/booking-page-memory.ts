/**
 * What the customer's phone keeps for a day: the key of the booking being
 * sent, so that a lost answer never books twice, the key of one that is being
 * paid, and the code once booked. Never a name, a phone number, an email or a
 * hotel.
 *
 * What was typed is kept only while the customer is on the payment page, in
 * this tab's own store, which is gone with the tab: for an hour at most, and
 * taken out as soon as it is back in the boxes.
 */
import type { Typed } from "./booking-page-form";

/** A little less than the day the database remembers a key for. */
const KEEP = 23 * 3_600_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/** The browser's own store. Only asking for it throws where it is forbidden. */
export function phoneStore(): Store {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  }
}

/** This tab's own store: gone when the tab is closed. */
export function tabStore(): Store {
  try {
    return window.sessionStorage;
  } catch {
    return { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  }
}

export type Booked = {
  code: string;
  bike: string;
  bikes: number;
  from: string;
  to: string;
  total: string;
  deposit: string;
  bring: string;
  /** Paid when booking, and what is left of the total. Missing: nothing was. */
  now?: string;
  rest?: string;
};

function read<T>(store: Store, name: string, now: number, keep = KEEP): T | null {
  try {
    const kept = JSON.parse(store.getItem(name) ?? "null") as { at: number; value: T } | null;
    if (!kept) return null;
    if (now - kept.at < keep) return kept.value;
    store.removeItem(name);
  } catch {
    // No storage, or not ours: as if there were nothing.
  }
  return null;
}
function write(store: Store, name: string, value: unknown, now: number) {
  try {
    store.setItem(name, JSON.stringify({ at: now, value }));
  } catch {
    // A private window: the key lives as long as the page does.
  }
}

function drop(store: Store, name: string) {
  try {
    store.removeItem(name);
  } catch {
    // Nothing is kept here.
  }
}

/** The key for this choice (bike, time, extras): the one kept, or a new one. */
export function keyFor(store: Store, shop: string, choice: string, now: number): string {
  const kept = read<{ key: string; choice: string }>(store, `mw_book_${shop}`, now);
  if (kept?.choice === choice) return kept.key;
  const key = crypto.randomUUID();
  write(store, `mw_book_${shop}`, { key, choice }, now);
  return key;
}

export function remember(store: Store, shop: string, booked: Booked, now: number) {
  write(store, `mw_booked_${shop}`, booked, now);
  drop(store, `mw_book_${shop}`);
  stopPaying(store, shop);
}
export const bookedBefore = (store: Store, shop: string, now: number) =>
  read<Booked>(store, `mw_booked_${shop}`, now);

// ------------------------------------------------------ while it is being paid

/**
 * A key for one try to book and pay. Every try has its own: the server lets go
 * of the one before first (payingBefore()), so two are never held at once.
 */
export function startPaying(store: Store, shop: string, now: number): string {
  const key = crypto.randomUUID();
  write(store, `mw_paying_${shop}`, key, now);
  return key;
}
export const payingBefore = (store: Store, shop: string, now: number) => read<string>(store, `mw_paying_${shop}`, now);
export const stopPaying = (store: Store, shop: string) => drop(store, `mw_paying_${shop}`);

/** What screen 2 needs to be filled in again. `choice`: the bike the extras belong to. */
export type Draft = { typed: Typed; extras: string[]; choice: string };
const DRAFT = 3_600_000;

export const keepDraft = (tab: Store, shop: string, draft: Draft, now: number) =>
  write(tab, `mw_typed_${shop}`, draft, now);
/** Nobody comes back to the boxes: it is booked, or over. */
export const forgetDraft = (tab: Store, shop: string) => drop(tab, `mw_typed_${shop}`);
/** Read once: it is taken out. */
export function draftBefore(tab: Store, shop: string, now: number): Draft | null {
  const draft = read<Draft>(tab, `mw_typed_${shop}`, now, DRAFT);
  forgetDraft(tab, shop);
  return draft;
}
