/**
 * What the customer's phone keeps for a day: the key of the booking being
 * sent, so that a lost answer never books twice, the key of one that is being
 * paid, and that of the last one booked. Never a name, a phone number, an
 * email or a hotel, and never how a booking stands: that is asked anew.
 *
 * What was typed is kept only while the customer is on the payment page, in
 * this tab's own store, which is gone with the tab: for 15 minutes at most, and
 * taken out as soon as it is back in the boxes. While another site's page is
 * open in the tab nothing of ours runs: then it goes when we are back.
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

type TabStore = Store & Pick<Storage, "length" | "key">;
/** This tab's own store: gone when the tab is closed. */
export function tabStore(): TabStore {
  try {
    return window.sessionStorage;
  } catch {
    return { length: 0, key: () => null, getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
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

/** Booked: its key, so that a later visit can ask how it stands. */
export function remember(store: Store, shop: string, key: string, now: number) {
  write(store, `mw_booked_${shop}`, key, now);
  drop(store, `mw_book_${shop}`);
  stopPaying(store, shop);
}
export function bookedBefore(store: Store, shop: string, now: number): string | null {
  const key = read<unknown>(store, `mw_booked_${shop}`, now);
  return typeof key === "string" ? key : null;
}
export const forgetBooked = (store: Store, shop: string) => drop(store, `mw_booked_${shop}`);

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
const DRAFT = 15 * 60_000;
const DRAFTS = "mw_typed_";

export const keepDraft = (tab: Store, shop: string, draft: Draft, now: number) =>
  write(tab, `${DRAFTS}${shop}`, draft, now);
/** Nobody comes back to the boxes: it is booked, or over. */
export const forgetDraft = (tab: Store, shop: string) => drop(tab, `${DRAFTS}${shop}`);
/** Read once: it is taken out. */
export function draftBefore(tab: Store, shop: string, now: number): Draft | null {
  const draft = read<Draft>(tab, `${DRAFTS}${shop}`, now, DRAFT);
  forgetDraft(tab, shop);
  return draft;
}
/** What nobody came back for in 15 minutes, of any shop: out of the tab. */
export function dropOldDrafts(tab: TabStore, now: number) {
  try {
    const names = Array.from({ length: tab.length }, (_, n) => tab.key(n) ?? "").filter((name) => name.startsWith(DRAFTS));
    // Too old, it is taken out by being read. What isn't ours to read goes too.
    for (const name of names) if (!read<Draft>(tab, name, now, DRAFT)) drop(tab, name);
  } catch {
    // Nothing is kept here.
  }
}
