/**
 * When to try a message again after a failed send, and when to give up.
 * Try 1 failed: again in 1 minute; then 5, 30 and 120 minutes. The 5th
 * failure is final (status failed). A message whose stale moment passes
 * while it waits is expired by the next claim instead.
 */
export const MAX_ATTEMPTS = 5;

const delaysMinutes = [1, 5, 30, 120] as const;

/** The moment to try again after try number `attempt` failed, or null: give up. */
export function retryAt(attempt: number, now: Date): Date | null {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt >= MAX_ATTEMPTS)
    return null;
  const minutes = delaysMinutes[attempt - 1]!;
  return new Date(now.getTime() + minutes * 60_000);
}
