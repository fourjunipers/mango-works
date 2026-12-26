import "server-only";
import type { OpenPage, PaymentAccount, Standing } from "@mango/payments";
import { isOrderTryAgain } from "../try-again";

/**
 * The database's doors for the payment engine (20270101003760, 3950, 3960 and 4080), one
 * function each, called as our server: the anon token and the secret. What a
 * door answers is read here and nowhere else. A door that breaks is a
 * `DoorError` with a code only, never the database's text.
 */
export type PaymentsDb = {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;
};

export type DoorErrorCode =
  /** A lock, a crossing, or no answer at all: the same again, a little later. */
  | "try_again"
  /** Money arrived and the ledger refused it: nothing was written. */
  | "not_written"
  /** Our own mistake or set-up: a bad call, a wrong secret, a missing door. */
  | "broken";

export class DoorError extends Error {
  constructor(
    readonly code: DoorErrorCode,
    /** The database's own code, for the report. */
    readonly detail: string,
  ) {
    super(`payments door: ${code} (${detail})`);
    this.name = "DoorError";
  }
}

/** What went to the provider beside the row's own amount and time. */
export type Sent = {
  methods: OpenPage["methods"];
  title: string;
  return_to: string;
  back_to: string;
  locale: string;
};

export type PageRow = {
  page_id: string;
  tenant_id: string;
  order_id: string;
  provider: PaymentAccount["provider"];
  account: string;
  live: boolean;
  kind: "payment" | "hold";
  amount: number;
  currency: string;
  closes_at: string;
  provider_ref: string | null;
  state: Standing["state"] | null;
  /** By the database's clock, before the provider is asked. Sent back as it is. */
  asked_at: string;
  sent: Sent | null;
  /** Its answer was lost, and the same key still opens the same page. */
  lost: boolean;
};

export type Ask =
  | { kind: "payment"; part: "open" }
  | { kind: "payment"; part: "share"; share_bp: number }
  /** How much is the link's, worked out anew (lib/payments/link.ts). */
  | { kind: "payment"; part: "link"; link_id: string }
  | { kind: "hold"; part: "deposit" };

export type OpenRefusal =
  | "bad_input"
  | "not_found"
  | "order_closed"
  | "no_account"
  | "hold_too_short"
  | "nothing_to_pay"
  /** Paid, withdrawn, replaced, or its 30 days are over. */
  | "link_over"
  /** A payment page, while a "Keep" from a card hold has no answer: it may have taken the same money. */
  | "keep_open"
  /** For a payment link: the card page of a deposit is open, and is not closed for it. */
  | "hold_page_open";

export type OpenStep =
  | { ok: true; step: "new" | "use" | "close"; page: PageRow }
  | { ok: false; reason: OpenRefusal };

export type Levelled =
  | {
      ok: true;
      page_id: string;
      order_id: string;
      order_status: string;
      state: PageRow["state"];
      wrong: string[];
      dropped?: boolean;
      written?: boolean;
    }
  | { ok: false; reason: "not_found" | "try_again" };

/** What is true of a payment link now. The ids are for the server alone. */
export type LinkRow = {
  link_id: string;
  tenant_id: string;
  order_id: string;
  state: "pay" | "checking" | "paid" | "nothing" | "over";
  shop: string;
  amount: number | null;
  currency: string | null;
  /** With `pay`: something was paid from it already, and this is the rest. */
  part_paid: boolean;
  /** Its pages at the provider on which something can still happen. */
  pages: string[];
};

/** `open`, `pay`: counted, by who asks. `again`: our own next look, or the shop's; not counted. */
export type LinkLook = "open" | "pay" | "again";

/** How a step of a hold ended: done, given up (it never got there), or the provider's refusal. */
export type StepEnd =
  | "done"
  | "given_up"
  | "nothing_held"
  | "already_taken"
  | "already_let_go"
  | "hold_ended"
  | "too_much"
  | "not_supported"
  | "invalid_request"
  | "not_allowed"
  | "not_found"
  | "not_ours"
  | "key_reused"
  | "dispute_open";

export type HoldStep = {
  step_id: string;
  what: "keep" | "let_go";
  amount: number;
  /** Null while nobody knows. */
  outcome: StepEnd | null;
  /** It may be sent now, and that moment is noted. Never after a day: the provider has forgotten its key. */
  send: boolean;
  /** What was taken from the hold, and whether the ledger has it. */
  taken: { amount: number; in_books: boolean } | null;
  page: PageRow;
};

export type AccountToAsk = PaymentAccount & {
  id: string;
  live: boolean;
  since: string;
  /** Since when its changes can't be heard to the end; null while all is well. */
  stuck_since: string | null;
  /** The day after which changes are lost, said once for each gap of more than 29 days. */
  gap_from: string | null;
};

/**
 * What comes after a question "what changed": heard up to `until` and there is
 * `more` (again in a few minutes), or all is `done` (in an hour); or nothing
 * was settled, and it is asked from the same moment again, `soon` or `later`.
 */
export type ChangesThen = "more" | "done" | "soon" | "later";

export type Doors = ReturnType<typeof doorsOf>;

export function doorsOf(db: PaymentsDb, secret: string) {
  async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    let answer: Awaited<ReturnType<PaymentsDb["rpc"]>>;
    try {
      answer = await db.rpc(fn, { p_secret: secret, ...args });
    } catch {
      throw new DoorError("try_again", "no_answer");
    }
    const { data, error } = answer;
    if (error) {
      // No code: the call never got there, or its answer never came back.
      if (!error.code || isOrderTryAgain(error)) throw new DoorError("try_again", error.code || "no_answer");
      // P0001 is what level_payment() raises for money the ledger refused.
      throw new DoorError(fn === "level_payment" && error.code === "P0001" ? "not_written" : "broken", error.code);
    }
    if (typeof data !== "object" || data === null || !("ok" in data)) throw new DoorError("broken", "no_data");
    return data as T;
  }

  return {
    open: (tenantId: string, orderId: string, ask: Ask, sent: Sent) =>
      call<OpenStep>("open_payment_page", {
        p_tenant_id: tenantId,
        p_order_id: orderId,
        p_ask: { ...ask, sent },
      }),
    look: (pageId: string) =>
      call<({ ok: true } & PageRow) | { ok: false; reason: "not_found" }>("payment_look", { p_page_id: pageId }),
    level: (pageId: string, askedAt: string, standing: Standing) =>
      call<Levelled>("level_payment", { p_page_id: pageId, p_asked_at: askedAt, p_standing: standing }),
    looked: (pageId: string, askedAt: string, neverOpened = false) =>
      call<{ ok: boolean }>("payment_looked", {
        p_page_id: pageId,
        p_asked_at: askedAt,
        p_never_opened: neverOpened,
      }),
    /** `address`: a keyed hash (visitor.ts), null with `again`. `wait`: too often in this minute. */
    link: (secret: string, what: LinkLook, address: string | null) =>
      call<({ ok: true } & LinkRow) | { ok: false; reason: "not_found" | "wait" }>("payment_link_look", {
        p_link_secret: secret,
        p_what: what,
        p_address: address,
      }),
    /** Pages opened from a link that could take more than a living link asks for; of every shop without `order`. */
    staleLinkPages: async (order: { tenantId: string; orderId: string } | null) =>
      (
        await call<{ ok: true; pages: string[] }>("payment_links_stale", {
          p_tenant_id: order?.tenantId ?? null,
          p_order_id: order?.orderId ?? null,
        })
      ).pages,
    /** `send`: right before it is sent. Else it is only read. */
    holdStep: (stepId: string, send: boolean) =>
      call<({ ok: true } & HoldStep) | { ok: false; reason: "not_found" }>("hold_step", {
        p_step_id: stepId,
        p_send: send,
      }),
    /** The provider's refusal. Done or given up, the books read from the hold themselves. */
    holdStepDone: (stepId: string, refusal: Exclude<StepEnd, "done" | "given_up">) =>
      call<{ ok: true; outcome: StepEnd } | { ok: false; reason: "not_found" }>("hold_step_done", {
        p_step_id: stepId,
        p_code: refusal,
      }),
    nextPage: async (): Promise<string | null> => {
      const { pages } = await call<{ ok: true; pages: string[] }>("payment_pages_to_look_at", { p_limit: 1 });
      return pages[0] ?? null;
    },
    /** How many accounts there are, and those to ask now what changed: each once an hour. */
    accounts: async () => {
      const { total, accounts } = await call<{ ok: true; total: number; accounts: AccountToAsk[] }>(
        "payment_accounts_to_ask",
        {},
      );
      return { total, due: accounts };
    },
    /** Notes the pages that moved; answers the numbers we have no page for. */
    changesHeard: async (accountId: string, refs: string[], then: ChangesThen | null = null, until: string | null = null) =>
      (
        await call<{ ok: true; unknown: string[] }>("payment_changes_heard", {
          p_account_id: accountId,
          p_refs: refs,
          p_then: then,
          p_until: until,
        })
      ).unknown,
    /** Its answer can't be read: the red line, and an hour's rest. `first`: nobody was told yet. */
    notUnderstood: (page: { pageId: string; askedAt: string } | { account: PaymentAccount; ref: string }) =>
      call<{ ok: true; first: boolean } | { ok: false; reason: "not_found" }>(
        "payment_not_understood",
        "pageId" in page
          ? { p_page_id: page.pageId, p_asked_at: page.askedAt }
          : { p_provider: page.account.provider, p_account: page.account.account, p_ref: page.ref },
      ),
  };
}
