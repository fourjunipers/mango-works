import "server-only";
import { PaymentsSetupError, type Method } from "@mango/payments";
import { DoorError, type Ask, type OpenRefusal, type PageRow } from "./doors";
import type { Engine } from "./engine";
import { accountOf, again, lookAtPage } from "./look";
import { isNotUnderstood } from "./not-understood";

/**
 * OPEN A PAGE for an order. How much is worked out by the database under the
 * order's row (open_payment_page()), never sent by a browser. Asked twice, by
 * two tabs or two phones: the same page. Another amount or kind closes the
 * page that is open first, so two are never open at once.
 */
export type PageWish = Ask & {
  tenantId: string;
  orderId: string;
  methods: Method[];
  /** Read by the customer on the page, e.g. "Booking K7Q4AB". No name. */
  title: string;
  /** Paths of this site: where the customer goes after paying, and with "Back". */
  returnPath: string;
  backPath: string;
  locale: string;
};

export type Opened =
  | { ok: true; pageId: string; address: string; closesAt: string; amount: number; currency: string }
  | { ok: false; reason: OpenProblem; pageId?: string };

export type OpenProblem =
  | OpenRefusal
  /** Paid (or held) meanwhile, and the books know it by now: look, don't open again. */
  | "already_paid"
  /** The bank is at it. */
  | "being_paid"
  /** "We don't know yet." Pressing again can't make a second payment. */
  | "no_answer"
  | "try_again"
  | "failed";

/** A second press while the first is on its way has no answer yet: how long to wait for it. */
const WAITS_MS = [400, 1200];
const ROUNDS = 5;

const isPath = (path: string) => /^\/(?![/\\])/.test(path);

export async function openPaymentPage(
  engine: Engine,
  wish: PageWish,
  { waitsMs = WAITS_MS }: { waitsMs?: number[] } = {},
): Promise<Opened> {
  const { tenantId, orderId, methods, title, returnPath, backPath, locale, ...ask } = wish;
  if (!isPath(returnPath) || !isPath(backPath)) return { ok: false, reason: "bad_input" };
  const { siteUrl } = engine.config;
  const sent = { methods, title, return_to: siteUrl + returnPath, back_to: siteUrl + backPath, locale };
  try {
    for (let round = 0; round < ROUNDS; round += 1) {
      const step = await again(() => engine.doors.open(tenantId, orderId, ask, sent));
      if (!step.ok) return step;
      const { page } = step;
      const done = step.step === "close" ? await closeFirst(page) : await putToUse(page, step.step === "new");
      if (done) return done;
    }
    return { ok: false, reason: "try_again" };
  } catch (error) {
    if (error instanceof PaymentsSetupError) {
      engine.report({ what: "setup", detail: error.code });
      return { ok: false, reason: "failed" };
    }
    if (!(error instanceof DoorError)) throw error;
    if (error.code === "try_again") return { ok: false, reason: "try_again" };
    engine.report({ what: "books_refused", detail: error.detail });
    return { ok: false, reason: "failed" };
  }

  /** Null: this page is over and nothing was paid. Ask for the next step. */
  async function putToUse(page: PageRow, isNew: boolean): Promise<Opened | null> {
    const pageId = page.page_id;
    let looked = await lookAtPage(engine, pageId, { first: isNew });
    for (const wait of page.provider_ref ? [] : waitsMs) {
      if (looked.ok || looked.reason !== "no_answer") break;
      await new Promise((done) => setTimeout(done, wait));
      looked = await lookAtPage(engine, pageId);
    }
    if (!looked.ok) {
      if (looked.reason === "never_opened") return null;
      return { ok: false, reason: asProblem(looked.reason), pageId };
    }
    // It isn't ours: nobody is sent there.
    if (!looked.written) return { ok: false, reason: "failed", pageId };
    const { standing } = looked;
    switch (standing.state) {
      case "awaiting_customer": {
        const { address } = standing.page;
        if (!address) return { ok: false, reason: "no_answer", pageId };
        const { closes_at: closesAt, amount, currency } = page;
        return { ok: true, pageId, address, closesAt, amount, currency };
      }
      case "processing":
        return { ok: false, reason: "being_paid", pageId };
      case "expired":
      case "canceled":
      case "failed":
        return null;
      default:
        return { ok: false, reason: "already_paid", pageId };
    }
  }

  /** Null: it is closed, and nobody can pay there. */
  async function closeFirst(page: PageRow): Promise<Opened | null> {
    const pageId = page.page_id;
    if (!page.provider_ref) {
      // Its answer was lost: its number first. Then this step comes again.
      const looked = await lookAtPage(engine, pageId);
      if (looked.ok ? looked.written : looked.reason === "never_opened") return null;
      return { ok: false, reason: looked.ok ? "failed" : asProblem(looked.reason), pageId };
    }
    if (page.live !== engine.config.live) {
      engine.report({ what: "wrong_site", pageId });
      return { ok: false, reason: "failed", pageId };
    }
    const closed = await engine.paymentsFor(accountOf(page)).closePage(page.provider_ref);
    if (!closed.ok && (closed.code === "no_answer" || closed.code === "busy"))
      return { ok: false, reason: "no_answer", pageId };
    // Closed, or paid in the last moment: either way the books hear it now.
    const looked = await lookAtPage(engine, pageId);
    if (!closed.ok) {
      if (closed.code === "already_paid" || closed.code === "being_paid") return { ok: false, reason: closed.code, pageId };
      if (isNotUnderstood(closed.code)) {
        // The look just now says whether it is closed; if not, nothing new is opened.
        if (!looked.ok) return { ok: false, reason: asProblem(looked.reason), pageId };
        if (!["expired", "canceled", "failed"].includes(looked.standing.state))
          return { ok: false, reason: "no_answer", pageId };
      } else if (closed.code !== "page_closed") {
        engine.report({ what: "close_refused", detail: closed.code, pageId });
        return { ok: false, reason: "failed", pageId };
      }
    }
    if (!looked.ok) return { ok: false, reason: asProblem(looked.reason), pageId };
    if (!looked.written) return { ok: false, reason: "failed", pageId };
    return null;
  }
}

/** What can't be read may be money that moved: "still checking", as no answer is. */
const asProblem = (reason: string): OpenProblem =>
  reason === "not_understood" ? "no_answer" : reason === "no_answer" || reason === "try_again" ? reason : "failed";
