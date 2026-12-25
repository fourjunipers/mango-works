import "server-only";

/**
 * Whether the shops' own booking pages (/book/<shop>) are open here. Server
 * settings, never a shop's:
 *
 * BOOKING_ENVIRONMENT  While nothing is paid online, a page opens only where
 *                      this names a place that isn't the real site (NOT_LIVE).
 *                      Missing, or anything else, means closed: every page is
 *                      "not found" and Settings can't switch one on.
 * BOOKING_DB_SECRET    What the database's two doors check (64 hex
 *                      characters; the database holds its SHA-256 under the
 *                      name 'booking'). A secret: never logged, never sent to
 *                      the browser. Missing means closed too.
 */
type Env = Record<string, string | undefined>;

const NOT_LIVE = ["local", "test", "preview", "staging"];

export function bookingPageConfig(env: Env = process.env): { secret: string } | null {
  if (!NOT_LIVE.includes(env.BOOKING_ENVIRONMENT ?? "")) return null;
  const secret = env.BOOKING_DB_SECRET?.trim() ?? "";
  return /^[0-9a-f]{64}$/.test(secret) ? { secret } : null;
}
