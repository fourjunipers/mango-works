import type { PricedAs } from "./order-changes";
import type { ActionResult } from "./order-calls";

type Priced = { total: number; was: number; couponOff: boolean; pricedAs: PricedAs };
type Figures = Pick<Priced, "total" | "was" | "couponOff">;

/**
 * Reserve of a draft without a window, while its price is still the one the
 * page shows (Mark, 25 Dec 2026; before, it was always shown and asked,
 * issue 119). The server prices the draft again either way, and is sent the
 * figures it is held to, as from the window. `ask`: nothing was sent, the
 * window has to say what changed.
 */
export async function reserveAtOnce(
  shownTotal: number,
  preview: () => Promise<ActionResult<Priced>>,
  reserve: (pricedAs: PricedAs, figures: Figures) => Promise<ActionResult>,
): Promise<ActionResult<{ ask?: true }>> {
  const now = await preview();
  if (!now.ok) return now;
  if (now.total !== shownTotal || now.couponOff) return { ok: true, ask: true };
  const { total, was, couponOff } = now;
  const answer = await reserve(now.pricedAs, { total, was, couponOff });
  // It changed between the two.
  if (!answer.ok && ["total_changed", "status_changed"].includes(answer.refusal.reason))
    return { ok: true, ask: true };
  return answer;
}
