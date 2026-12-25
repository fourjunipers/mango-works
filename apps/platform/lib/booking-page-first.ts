import "server-only";
import { readPage, type PageRead } from "@mango/booking/booking-page";

/**
 * The first look at a shop's page: its name, days and words, before any time
 * is known. Kept on this server for a minute, so that a page asked for over
 * and over reads the database once. What is free and what it costs is never
 * kept: that is the second look, with a time, and booking reads both anew.
 * "No such page" isn't kept either, so a page switched on is there at once;
 * one switched off is gone at once too, by the second look.
 */
const KEEP = 60_000;
const kept = new Map<string, { at: number; read: Promise<PageRead | null> }>();

export async function firstRead(
  shop: string,
  config: { secret: string },
  now = Date.now(),
): Promise<PageRead | null> {
  const before = kept.get(shop);
  if (before && now - before.at < KEEP) return before.read;
  const mine = { at: now, read: readPage(shop, {}, config) };
  kept.set(shop, mine);
  const forget = () => {
    if (kept.get(shop) === mine) kept.delete(shop);
  };
  try {
    const read = await mine.read;
    if (!read) forget();
    return read;
  } catch (error) {
    forget();
    throw error;
  }
}
