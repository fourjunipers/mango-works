import type { PricedAs } from "./order-changes";
import type { ActionResult } from "./order-calls";
import { sameSeen, type ReserveSeen } from "./reserve-seen";

type Priced = { total: number; was: number; couponOff: boolean; pricedAs: PricedAs; seen: ReserveSeen };
type Figures = Pick<Priced, "total" | "was" | "couponOff" | "seen">;

/** What the page shows of the draft when Reserve is pressed. */
export type ShownDraft = { total: number; seen: ReserveSeen };

/**
 * Reserve of a draft without a window, while its price is still the one the
 * page shows (Mark, 25 Dec 2026; before, it was always shown and asked,
 * issue 119): the total, the deposit and each line. Nothing is stored that
 * nobody has seen. The server prices the draft again either way, and is sent
 * the figures it is held to, as from the window. `ask`: nothing was sent,
 * the window has to say what changed.
 */
export async function reserveAtOnce(
  shown: ShownDraft,
  preview: () => Promise<ActionResult<Priced>>,
  reserve: (pricedAs: PricedAs, figures: Figures) => Promise<ActionResult>,
): Promise<ActionResult<{ ask?: true }>> {
  const now = await preview();
  if (!now.ok) return now;
  if (now.total !== shown.total || now.couponOff || !sameSeen(now.seen, shown.seen)) return { ok: true, ask: true };
  const { total, was, couponOff, seen } = now;
  const answer = await reserve(now.pricedAs, { total, was, couponOff, seen });
  // It changed between the two.
  if (!answer.ok && ["total_changed", "status_changed"].includes(answer.refusal.reason))
    return { ok: true, ask: true };
  return answer;
}
