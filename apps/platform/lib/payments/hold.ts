import "server-only";
import { PaymentsSetupError, type RefusalCode } from "@mango/payments";
import { DoorError, type HoldStep, type StepEnd } from "./doors";
import type { Engine } from "./engine";
import { accountOf, again, lookAtPage } from "./look";

/**
 * A STEP OF A HOLD: a part kept, or all of it let go. The step's row was
 * written before this (platform.ask_hold_step()), and its id is the key sent
 * to the provider: sent twice, it happens once.
 *
 * What the provider answers to the step itself is never believed for the
 * books. After it the page is looked at, always, and with that answer the
 * database says how the step ended (settle_hold_step()), as it does after
 * every other look. While nobody knows, the step stays open, and nothing else
 * can be asked of this hold: sending the same step again is safe, another one
 * is not. A look at least 5 minutes after it was sent last that finds the hold
 * untouched gives it up. A step older than a day is never sent (the provider
 * has forgotten its key), only looked at.
 */
export type StepDone =
  /** `amount`: what was asked, which is what was taken. `inBooks`: on a "keep", the ledger has it. */
  | { ok: true; what: HoldStep["what"]; amount: number; inBooks?: boolean }
  | { ok: false; reason: StepProblem };

export type StepProblem =
  | Exclude<StepEnd, "done">
  /** "We don't know yet": the same step again, or look. Never another one. */
  | "no_answer"
  /** The database was busy, and nothing was sent. */
  | "try_again"
  /** Set-up, or our own mistake. Reported; nothing was sent. */
  | "failed";

/** A "no" that a set-up or our own mistake is behind: somebody must hear of it. */
const OURS: readonly RefusalCode[] = [
  "not_supported",
  "invalid_request",
  "not_allowed",
  "not_found",
  "not_ours",
  "key_reused",
];
/** The refusals that end a step. Any other leaves it open. */
const ENDS: readonly RefusalCode[] = [
  ...OURS,
  "nothing_held",
  "already_taken",
  "already_let_go",
  "hold_ended",
  "too_much",
  "dispute_open",
];
type Refused = Exclude<StepEnd, "done" | "given_up">;
const isEnd = (code: RefusalCode): code is Extract<Refused, RefusalCode> => ENDS.includes(code);

/** `lookOnly`: another step is wanted. This one is not sent again, only settled if it can be. */
export async function doHoldStep(
  engine: Engine,
  stepId: string,
  { lookOnly = false }: { lookOnly?: boolean } = {},
): Promise<StepDone> {
  const { doors, report } = engine;
  let pageId: string | undefined;
  /** From here on money may have moved: a trouble is "we don't know yet". */
  let sent = false;
  try {
    const step = await again(() => doors.holdStep(stepId, !lookOnly));
    if (!step.ok) return { ok: false, reason: "not_found" };
    if (step.outcome) return ended(step);
    const { page } = step;
    pageId = page.page_id;
    // Test money on the real site, or real money on a test site.
    if (page.live !== engine.config.live) {
      report({ what: "wrong_site", pageId });
      return { ok: false, reason: "failed" };
    }
    if (!page.provider_ref) {
      report({ what: "hold_without_number", pageId });
      return { ok: false, reason: "failed" };
    }

    let refused: RefusalCode | null = null;
    if (step.send) {
      const payments = engine.paymentsFor(accountOf(page));
      const { provider_ref: ref } = page;
      sent = true;
      const answer =
        step.what === "keep"
          ? await payments.takeFromHold({ key: stepId, ref, amount: step.amount })
          : await payments.letGoHold({ key: stepId, ref });
      if (!answer.ok) refused = answer.code;
    }
    const looked = await lookAtPage(engine, pageId);
    if (!looked.ok) return { ok: false, reason: "no_answer" };

    const now = await again(() => doors.holdStep(stepId, false));
    if (!now.ok) return { ok: false, reason: "no_answer" };
    if (now.outcome) return ended(now);
    // The hold still stands. Only a clear "no" is an end.
    if (!refused || !isEnd(refused) || looked.standing.state !== "held") return { ok: false, reason: "no_answer" };
    const end = refused;
    const noted = await again(() => doors.holdStepDone(stepId, end));
    if (!noted.ok) return { ok: false, reason: "no_answer" };
    if (OURS.includes(refused)) report({ what: "hold_refused", detail: refused, pageId });
    return ended({ ...now, outcome: noted.outcome });
  } catch (error) {
    if (error instanceof PaymentsSetupError) {
      report({ what: "setup", detail: error.code, pageId });
      return { ok: false, reason: sent ? "no_answer" : "failed" };
    }
    if (!(error instanceof DoorError)) throw error;
    if (error.code !== "try_again") report({ what: "books_refused", detail: error.detail, pageId });
    return { ok: false, reason: sent ? "no_answer" : error.code === "try_again" ? "try_again" : "failed" };
  }
}

const ended = ({ what, amount, outcome, taken }: HoldStep): StepDone => {
  if (outcome !== "done") return { ok: false, reason: outcome ?? "no_answer" };
  return what === "keep" ? { ok: true, what, amount, inBooks: taken?.in_books === true } : { ok: true, what, amount };
};
