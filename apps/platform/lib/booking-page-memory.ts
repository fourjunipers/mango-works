/**
 * What the customer's phone keeps for a day: the key of the booking being
 * sent, so that a lost answer never books twice, and the code once booked.
 * Never a name, a phone number, an email or a hotel.
 */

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

export type Booked = {
  code: string;
  bike: string;
  bikes: number;
  from: string;
  to: string;
  total: string;
  deposit: string;
  bring: string;
};

function read<T>(store: Store, name: string, now: number): T | null {
  try {
    const kept = JSON.parse(store.getItem(name) ?? "null") as { at: number; value: T } | null;
    if (!kept) return null;
    if (now - kept.at < KEEP) return kept.value;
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
  try {
    store.removeItem(`mw_book_${shop}`);
  } catch {
    // As above.
  }
}
export const bookedBefore = (store: Store, shop: string, now: number) =>
  read<Booked>(store, `mw_booked_${shop}`, now);
