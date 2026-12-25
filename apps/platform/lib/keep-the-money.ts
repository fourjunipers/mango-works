import type { RefusalAnswer } from "./order-refusals";

/**
 * Keep the money: write_off_credit() keeps everything paid too much and
 * takes no amount, so a payment that came in after the page was read would
 * be kept unseen. The amount is read first: another one than the screen said
 * keeps nothing. None left (sent again after a lost answer) goes through, and
 * the database says so.
 */
export async function keepTheMoney<A>(
  shown: number,
  creditNow: () => Promise<number | null>,
  write: () => Promise<A>,
): Promise<A | RefusalAnswer> {
  const now = await creditNow();
  if (now === null) return { ok: false, reason: "server_error" };
  if (now !== 0 && now !== shown) return { ok: false, reason: "keep_changed", amount: now };
  return write();
}
