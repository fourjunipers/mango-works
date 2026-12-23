/**
 * A server action's answer, or the refusal "no_answer" when none came back
 * (the connection dropped, the server failed before answering): the screen
 * says so in words and keeps what was typed (review of PR 106). The order
 * functions' own refusals and raised errors come back as answers already
 * (lib/order-calls.ts refusalOfError).
 *
 * `within` (ms) is for a call that only reads: one that takes longer counts
 * as lost, so nobody waits on it for ever.
 */
export const NO_ANSWER = {
  ok: false as const,
  refusal: { ok: false as const, reason: "no_answer" },
};

export async function answered<T>(
  call: () => Promise<T>,
  lost: T,
  within?: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (within === undefined) return await call();
    return await Promise.race([
      call(),
      new Promise<T>((done) => {
        timer = setTimeout(() => done(lost), within);
      }),
    ]);
  } catch {
    return lost;
  } finally {
    clearTimeout(timer);
  }
}
