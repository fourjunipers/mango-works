import type { FilesDb } from "./connect";
import type { Fetch } from "./google";

/**
 * One deadline for a whole run: every call made through the returned fetch
 * is cut off at `until` (a time, in milliseconds), whatever limit the call
 * has of its own, and a call that would start after it is not made at all.
 * So a run of the timer ends by its deadline however many shops are slow:
 * no single call to Google can outlast it.
 *
 * A call that is cut off fails like a network error, which every caller
 * here reads as "no answer": nothing is marked failed, deleted or
 * disconnected for it.
 */
export function withDeadline(fetcher: Fetch, until: number): Fetch {
  return async (input, init) => {
    const left = until - Date.now();
    if (left <= 0) throw new DOMException("The run's deadline has passed", "TimeoutError");
    const signals = [AbortSignal.timeout(left)];
    if (init?.signal) signals.push(init.signal);
    return fetcher(input, { ...init, signal: AbortSignal.any(signals) });
  };
}

/**
 * The same deadline for the database: a call that has not answered by `until`
 * is not waited for any longer, and none is made after it. What comes back is
 * the database's own "it took too long" (57014), which every caller reads as
 * "try again". The call itself may still arrive: the database's rules, not
 * this answer, say what became of the row.
 */
export function dbWithDeadline(db: FilesDb, until: number): FilesDb {
  const late = { data: null, error: { code: "57014", message: "The deadline has passed" } };
  return {
    async rpc(fn, args) {
      const left = until - Date.now();
      if (left <= 0) return late;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const time = new Promise<typeof late>((done) => {
        timer = setTimeout(() => done(late), left);
      });
      try {
        return await Promise.race([db.rpc(fn, args), time]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
