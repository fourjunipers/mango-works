import "server-only";
import { PaymentsSetupError } from "@mango/payments";
import { DoorError, type AccountToAsk } from "./doors";
import type { Engine } from "./engine";
import { closeStalePages } from "./link";
import { accountOf, lookAtPage } from "./look";
import { lookByRef } from "./message";

/**
 * THE TIMER'S WORK: every page something can still happen on, and whatever a
 * provider says has changed since the last time (a refund in the Dashboard, a
 * message that got lost). Pages are looked at every five minutes, changes are
 * asked for once an hour for each account, because a provider counts what we
 * read; while older ones are still to come, with every run. Losing every message costs five minutes on a page somebody waits for,
 * an hour on any other, never money.
 *
 * The database hands out one page at a time and rests it, so two runs at once
 * never take the same one. Several are looked at side by side: one that hangs
 * keeps one place busy, not the run. No look starts after `startWithinMs`,
 * and the run answers by `budgetMs` whatever still hangs; what was handed out
 * then comes again with a later run.
 */
export type WorkReport = {
  accounts: number;
  /** Accounts whose changes couldn't be asked for this time. */
  silent: number;
  looked: number;
  /** No answer, or the books were busy: again next time. */
  later: number;
  /** Reported to the error mail. */
  trouble: number;
  /** The database refused or failed. */
  stopped: boolean;
};

const DAY = 24 * 60 * 60_000;
/** An "until" this near is now: the two clocks needn't agree to the second. */
const NOW = 60_000;

export async function runPaymentWork(
  engine: Engine,
  { budgetMs = 20_000, startWithinMs = 11_000, sideBySide = 5 } = {},
): Promise<WorkReport> {
  const report: WorkReport = { accounts: 0, silent: 0, looked: 0, later: 0, trouble: 0, stopped: false };
  const began = Date.now();
  const mayStart = () => Date.now() - began < startWithinMs;

  /** A door that fails stops the piece it was for, and is reported. */
  const guarded = async (piece: () => Promise<void>) => {
    try {
      await piece();
    } catch (error) {
      if (!(error instanceof DoorError)) throw error;
      report.stopped = true;
      if (error.code !== "try_again") engine.report({ what: "books_refused", detail: error.detail });
    }
  };

  const pages = () =>
    guarded(async () => {
      while (mayStart()) {
        const pageId = await engine.doors.nextPage();
        if (!pageId) return;
        const looked = await lookAtPage(engine, pageId);
        if (looked.ok || looked.reason === "never_opened" || looked.reason === "not_found") report.looked += 1;
        else if (looked.reason === "no_answer" || looked.reason === "try_again") report.later += 1;
        else report.trouble += 1;
      }
    });
  const lookAround = () => Promise.all(Array.from({ length: sideBySide }, pages));

  const changes = async (account: AccountToAsk) => {
    if (account.live !== engine.config.live) {
      engine.report({ what: "wrong_site", detail: "account" });
      report.trouble += 1;
      return;
    }
    // What a provider no longer remembers can't be asked for: somebody compares
    // that time with its Dashboard by hand.
    if (account.gap_from) engine.report({ what: "changes_gap", detail: `from ${account.gap_from}` });
    // One stretch after the other: the provider's "until" may lie hours before
    // now, or only minutes in a busy account. Each question starts at exactly
    // the last "until"; only a run's first starts earlier, by
    // payment_accounts_to_ask(), and by less than the shortest stretch.
    let { since, stuck_since: stuck } = account;
    while (mayStart()) {
      let heard;
      try {
        heard = await engine.paymentsFor(accountOf(account)).changedSince(since);
      } catch (error) {
        if (!(error instanceof PaymentsSetupError)) throw error;
        engine.report({ what: "setup", detail: error.code });
        report.trouble += 1;
        return;
      }
      if (!heard.ok) {
        report.silent += 1;
        if (heard.code === "not_understood") {
          if (!stuck) engine.report({ what: "not_understood", detail: "changes" });
          await engine.doors.changesHeard(account.id, [], "later");
        } else if (heard.code !== "no_answer" && heard.code !== "busy")
          engine.report({ what: "changes_refused", detail: heard.code });
        return;
      }
      // Known pages are noted, and the pages' own turn looks at them. A number
      // without a page is a lost answer's, or not ours at all.
      const unknown = await engine.doors.changesHeard(account.id, heard.refs);
      if (!(await allClear(account, unknown))) {
        report.later += 1;
        // After a day it goes on all the same: one number must not hold back
        // every later change.
        if (!stuck || Date.parse(stuck) > Date.now() - DAY) {
          await engine.doors.changesHeard(account.id, [], "soon");
          return;
        }
        engine.report({ what: "change_not_clear" });
      }
      stuck = null;
      const until = Date.parse(heard.until);
      const isNow = until >= Date.now() - NOW;
      const standsStill = !isNow && until <= Date.parse(since);
      const done = isNow || standsStill;
      if (standsStill) engine.report({ what: "changes_stand_still" });
      await engine.doors.changesHeard(account.id, [], done ? "done" : "more", heard.until);
      if (done) return;
      since = heard.until;
    }
  };

  /** Each number we have no page for is asked about, a few side by side. */
  const allClear = async (account: AccountToAsk, refs: string[]) => {
    for (let i = 0; i < refs.length; i += sideBySide) {
      if (!mayStart()) return false;
      const some = refs.slice(i, i + sideBySide);
      const heard = await Promise.all(some.map((ref) => lookByRef(engine, accountOf(account), ref)));
      if (heard.includes("later")) return false;
    }
    return true;
  };

  const work = guarded(async () => {
    const { total, due } = await engine.doors.accounts();
    report.accounts = total;
    if (total === 0) return;
    // What no writer of an order closed by itself: a link's page over money
    // that isn't owed any more.
    const stale = guarded(async () => void (await closeStalePages(engine, null, mayStart)));
    await Promise.all([lookAround(), stale, ...due.map((account) => guarded(() => changes(account)))]);
    // What the changes called for.
    await lookAround();
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const out = new Promise<void>((done) => {
    timer = setTimeout(done, budgetMs);
  });
  try {
    await Promise.race([work, out]);
  } finally {
    clearTimeout(timer);
  }
  return { ...report };
}
