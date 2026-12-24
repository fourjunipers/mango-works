/**
 * When to try a message again after a failed send, and when to give up. What
 * is counted is tries (`tries` in the outbox), not claims (`attempts`): a
 * message claimed but never tried keeps all five.
 * Try 1 failed: again in 1 minute; then 5, 30 and 120 minutes. The 5th
 * failure is final (status failed). A message whose stale moment passes
 * while it waits is expired by the next claim instead.
 */
export const MAX_TRIES = 5;

const delaysMinutes = [1, 5, 30, 120] as const;

/** The moment to try again after try number `tried` failed, or null: give up. */
export function retryAt(tried: number, now: Date): Date | null {
  if (!Number.isInteger(tried) || tried < 1 || tried >= MAX_TRIES) return null;
  const minutes = delaysMinutes[tried - 1]!;
  return new Date(now.getTime() + minutes * 60_000);
}
