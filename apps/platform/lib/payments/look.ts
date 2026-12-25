import "server-only";
import { PaymentsSetupError, type Answer, type PaymentAccount, type Standing } from "@mango/payments";
import { DoorError, type PageRow } from "./doors";
import type { Engine } from "./engine";

/**
 * LOOK AND LEVEL: "how does this page stand?", and the books brought level
 * with the answer. The one place that does it, for the return from the page,
 * "Check now", a message and the timer. Run once or ten times, at the same
 * moment or in any order, the books are the same (level_payment()).
 *
 * `asked_at` comes from the database before the provider is asked, and no lock
 * is held meanwhile. A page whose answer was lost is opened again with the
 * same key and the same words, which opens nothing new.
 */
export type Looked =
  | {
      ok: true;
      page: PageRow;
      /** As the books have it now. */
      state: PageRow["state"];
      orderStatus: string;
      /** False: it isn't ours, and nothing was written. */
      written: boolean;
      standing: Standing;
    }
  | { ok: false; reason: LookRefusal; page?: PageRow };

export type LookRefusal =
  | "not_found"
  /** The provider doesn't answer. Money may have moved: "still checking". */
  | "no_answer"
  /** The books were busy twice. Nothing was written. */
  | "try_again"
  /** Money arrived and the ledger refused it. Reported; the timer goes on. */
  | "not_written"
  /** The provider has no such page, for certain. */
  | "never_opened"
  /** The provider answered and we can't read it: a red line, one mail, again in an hour. */
  | "not_understood"
  /** Reported: set-up, a refusal of the provider's, or our own mistake. */
  | "failed";

const TRIES = 2;
/** The customer paid, or their card holds the deposit. */
const MONEY_CAME: ReadonlySet<string | null> = new Set(["paid", "held"]);

export async function lookAtPage(
  engine: Engine,
  pageId: string,
  {
    ref: told,
    via,
    first = false,
  }: {
    /** The page's number at the provider, when a message or a list named it. */
    ref?: string;
    /** The account that named it, when that isn't our row's: compared by the books. */
    via?: PaymentAccount;
    /** Our row was written a moment ago, and nothing was ever sent for it. */
    first?: boolean;
  } = {},
): Promise<Looked> {
  const { doors, report } = engine;
  let page: PageRow | undefined;
  try {
    for (let tried = 1; ; tried += 1) {
      const row = await again(() => doors.look(pageId));
      if (!row.ok) return { ok: false, reason: "not_found" };
      page = row;
      // Test money on the real site, or real money on a test site.
      if (row.live !== engine.config.live) {
        report({ what: "wrong_site", pageId });
        return { ok: false, reason: "failed", page };
      }
      const payments = engine.paymentsFor(via ?? accountOf(row));
      const ref = told ?? row.provider_ref;
      if (!ref && !row.lost) return { ok: false, reason: "never_opened", page };
      const answer = ref ? await payments.standing(ref) : await payments.openPage(whatWasSent(row));
      if (!answer.ok) return { ok: false, reason: await refusedBy(answer.code, row, !ref), page };

      const { standing } = answer;
      const levelled = await levelOnce(row, standing);
      if (levelled) return levelled;
      if (tried >= TRIES) return { ok: false, reason: "try_again", page };
    }
  } catch (error) {
    if (error instanceof PaymentsSetupError) {
      report({ what: "setup", detail: error.code, pageId });
      return { ok: false, reason: "failed", page };
    }
    if (!(error instanceof DoorError)) throw error;
    if (error.code === "try_again") return { ok: false, reason: "try_again", page };
    report({ what: error.code === "not_written" ? "payment_not_written" : "books_refused", detail: error.detail, pageId });
    return { ok: false, reason: error.code === "not_written" ? "not_written" : "failed", page };
  }

  /** Null: nothing was written, ask the provider again. */
  async function levelOnce(row: PageRow, standing: Standing): Promise<Looked | null> {
    let levelled;
    try {
      levelled = await doors.level(pageId, row.asked_at, standing);
    } catch (error) {
      if (error instanceof DoorError && error.code === "try_again") return null;
      throw error;
    }
    if (!levelled.ok) return levelled.reason === "try_again" ? null : { ok: false, reason: "not_found" };
    const written = levelled.written !== false;
    // Not at every look: only at the one that found the payment.
    if (written && levelled.order_status === "booked" && MONEY_CAME.has(levelled.state) && !MONEY_CAME.has(row.state))
      engine.booked?.();
    // Its red line stands. Noted as looked at, or a change would call for it for ever.
    if (!written) await again(() => doors.looked(pageId, row.asked_at));
    return { ok: true, page: row, state: levelled.state, orderStatus: levelled.order_status, written, standing };
  }

  async function refusedBy(
    code: Extract<Answer, { ok: false }>["code"],
    row: PageRow,
    opening: boolean,
  ): Promise<LookRefusal> {
    if (code === "no_answer" || code === "busy") return "no_answer";
    if (code === "not_understood") {
      const told = await again(() => doors.notUnderstood({ pageId, askedAt: row.asked_at }));
      if (told.ok && told.first) report({ what: "not_understood", pageId });
      return "not_understood";
    }
    // A key that was used answers as it did the first time. So a page that can
    // no longer be opened in time was never opened; and after a real "no" to
    // the very first call nothing happened. Either way the next try is a new key.
    if (opening && (first || code === "closes_too_soon")) {
      await again(() => doors.looked(pageId, row.asked_at, true));
      if (code !== "closes_too_soon") report({ what: "page_refused", detail: code, pageId });
      return code === "closes_too_soon" ? "never_opened" : "failed";
    }
    report({ what: "provider_refused", detail: code, pageId });
    return "failed";
  }
}

/** Once more when the database was busy: these write nothing about money. */
export async function again<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof DoorError && error.code === "try_again") return call();
    throw error;
  }
}

export const accountOf = ({ provider, account }: PaymentAccount): PaymentAccount => ({ provider, account });

/** The row's id is key and reference; closes_at goes back exactly as it was answered. */
function whatWasSent(row: PageRow) {
  const sent = row.sent!;
  return {
    key: row.page_id,
    reference: row.page_id,
    kind: row.kind,
    amount: row.amount,
    currency: row.currency,
    closesAt: row.closes_at,
    methods: sent.methods,
    title: sent.title,
    returnTo: sent.return_to,
    backTo: sent.back_to,
    locale: sent.locale,
  };
}
