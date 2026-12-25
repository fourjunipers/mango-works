import "server-only";
import { PaymentsSetupError } from "@mango/payments";
import { DoorError, type PageRow } from "./doors";
import type { Engine } from "./engine";
import { accountOf, again, lookAtPage } from "./look";
import { isNotUnderstood } from "./not-understood";

export type CloseProblem =
  /** Paid (or held) meanwhile, and the books know it by now: look, don't take it again. */
  | "already_paid"
  /** The bank is at it. */
  | "being_paid"
  /** "We don't know yet." Pressing again can't make a second payment. */
  | "no_answer"
  | "try_again"
  | "failed";

export type ClosedPages =
  /** Nobody can pay online on this order now. */
  | { ok: true; closed: number }
  | { ok: false; reason: CloseProblem; pageId?: string };

/** What must be said first when several pages have something to say. */
const SAID: CloseProblem[] = ["already_paid", "being_paid", "no_answer", "try_again", "failed"];
const ROUNDS = 5;

/**
 * CLOSE THIS ORDER'S OPEN PAGES, before money is taken another way or the order
 * is canceled. Only `ok: true` means that nobody can pay there any more; a page
 * paid in that very moment answers `already_paid`, with its money in the books.
 * After anything else the money may still come: don't go on. A hold that is
 * held is no open page and stays.
 *
 * It closes what is open now. It doesn't keep a new page from being opened
 * afterwards: what the caller does next (the payment, the cancel) does.
 */
export async function closeOrderPages(
  engine: Engine,
  { tenantId, orderId }: { tenantId: string; orderId: string },
): Promise<ClosedPages> {
  const done = new Set<string>();
  const wrong = new Map<string, CloseProblem>();
  try {
    for (let round = 0; round < ROUNDS; round += 1) {
      const open = (await again(() => engine.doors.openPages(tenantId, orderId))).filter((p) => !wrong.has(p.page_id));
      if (open.length === 0) {
        const reason = SAID.find((r) => [...wrong.values()].includes(r));
        if (!reason) return { ok: true, closed: done.size };
        return { ok: false, reason, pageId: [...wrong].find(([, r]) => r === reason)![0] };
      }
      for (const page of open) {
        const closed = await closeOnePage(engine, page);
        if (closed === "closed") done.add(page.page_id);
        else if (closed !== "again") wrong.set(page.page_id, closed === "paid" ? "already_paid" : closed);
      }
    }
    return { ok: false, reason: "try_again" };
  } catch (error) {
    return { ok: false, reason: brokenBy(engine, error) };
  }
}

/**
 * One page. "closed": nobody can pay there, and nobody did. "paid": nobody can
 * any more, and the money is in the books. "again": its answer was lost and we
 * know it now, so ask once more.
 */
export async function closeOnePage(engine: Engine, page: PageRow): Promise<"closed" | "paid" | "again" | CloseProblem> {
  const pageId = page.page_id;
  if (!page.provider_ref) {
    const looked = await lookAtPage(engine, pageId);
    if (!looked.ok) return looked.reason === "never_opened" ? "closed" : asProblem(looked.reason);
    if (!looked.written) return "failed";
    return outcome(looked.standing.state) ?? "again";
  }
  if (page.live !== engine.config.live) {
    engine.report({ what: "wrong_site", pageId });
    return "failed";
  }
  const closed = await engine.paymentsFor(accountOf(page)).closePage(page.provider_ref);
  if (!closed.ok && (closed.code === "no_answer" || closed.code === "busy")) return "no_answer";
  // Closed, or paid in the last moment: either way the books hear it now.
  const looked = await lookAtPage(engine, pageId);
  if (!closed.ok) {
    if (closed.code === "already_paid" || closed.code === "being_paid") return closed.code;
    if (!isNotUnderstood(closed.code) && closed.code !== "page_closed") {
      engine.report({ what: "close_refused", detail: closed.code, pageId });
      return "failed";
    }
  }
  if (!looked.ok) return asProblem(looked.reason);
  if (!looked.written) return "failed";
  // Whatever the close said, the look says whether it is over.
  return outcome(looked.standing.state) ?? (looked.standing.state === "processing" ? "being_paid" : "no_answer");
}

/** Null: it isn't over. */
function outcome(state: string): "closed" | "paid" | null {
  if (["expired", "canceled", "failed"].includes(state)) return "closed";
  return state === "awaiting_customer" || state === "processing" ? null : "paid";
}

/** What can't be read may be money that moved: "still checking", as no answer is. */
export const asProblem = (reason: string): CloseProblem =>
  reason === "not_understood" ? "no_answer" : reason === "no_answer" || reason === "try_again" ? reason : "failed";

/** A door or the set-up that broke on the way: reported, and what to answer. */
export function brokenBy(engine: Engine, error: unknown): CloseProblem {
  if (error instanceof PaymentsSetupError) {
    engine.report({ what: "setup", detail: error.code });
    return "failed";
  }
  if (!(error instanceof DoorError)) throw error;
  if (error.code === "try_again") return "try_again";
  engine.report({ what: "books_refused", detail: error.detail });
  return "failed";
}
