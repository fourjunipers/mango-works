/**
 * A server action's answer, or the refusal "no_answer" when none came back
 * (the connection dropped, the server failed before answering): the screen
 * says so in words and keeps what was typed (review of PR 106). The order
 * functions' own refusals and raised errors come back as answers already
 * (lib/order-calls.ts refusalOfError).
 */
export const NO_ANSWER = {
  ok: false as const,
  refusal: { ok: false as const, reason: "no_answer" },
};

export async function answered<T>(call: () => Promise<T>, lost: T): Promise<T> {
  try {
    return await call();
  } catch {
    return lost;
  }
}
