/**
 * The names of a payment's, a hold's, a refund's and a chargeback's states,
 * and the answer to "how does this payment stand?". Types only: a screen may
 * import this file, never the rest of the package.
 *
 * Amounts are whole numbers in the currency's smallest unit, always beside
 * their currency. Times are ISO 8601 in UTC and are the provider's own.
 *
 * No state is final: a page that expired can still turn out paid, and a
 * refund that was done can fail up to 30 days later.
 *
 * Treat `canceled` and `expired` alike, on a page: nobody can pay there any
 * more. Not every provider can tell whether we closed it or it closed by
 * itself.
 */

export type ProviderName = "pretend" | "stripe";

/** Whose money it is. No call can be made without one. Holds no secret. */
export type PaymentAccount = {
  provider: ProviderName;
  /** The account's id at the provider. */
  account: string;
};

/** `card`: Link too, where the card is kept with Stripe. */
export type Method = "card" | "promptpay";

export type Money = { amount: number; currency: string };

/** Before anything was paid or held; the same words for both kinds. */
export type PageState =
  | "awaiting_customer"
  | "processing"
  | "failed"
  /** We closed the page. */
  | "canceled"
  /** The page closed by itself. */
  | "expired";

export type PaymentState = PageState | "paid";

export type HoldState =
  | PageState
  | "held"
  /** Part or all was taken, once; the rest was let go in the same moment. */
  | "taken"
  | "let_go"
  | "ran_out";

export type RefundState =
  | "pending"
  /** PromptPay: the customer must name a bank account first. */
  | "needs_customer"
  | "done"
  /** Can follow `done`. */
  | "failed"
  | "canceled";

export type DisputeState = "warning" | "open" | "won" | "lost";

/**
 * Why a card was refused. Never more than this: a stolen or blocked card
 * reads `declined`, because the real reason is not the customer's to see.
 */
export type RefusalReason = "declined" | "not_enough_money" | "not_confirmed";

export type Refund = Money & {
  ref: string;
  /** Our own id for the wish; null when it was made in the Dashboard. */
  reference: string | null;
  state: RefundState;
  askedAt: string;
  /** Null when not done, and when the provider doesn't say when it was. */
  doneAt: string | null;
  why:
    | "waiting_for_balance"
    | "balance_too_low"
    | "bank_refused"
    | "customer_did_not_answer"
    | "other"
    | null;
};

export type Dispute = Money & {
  ref: string;
  state: DisputeState;
  openedAt: string;
  /** The last moment to answer; null when there is nothing to answer. */
  answerBy: string | null;
  /** The money that left the account, and the money that came back. */
  withdrawn: { amount: number; at: string } | null;
  returned: { amount: number; at: string } | null;
};

/** One arrival of money. A page paid twice has two. */
export type Payment = Money & {
  /** This arrival's own number: what the ledger keeps, never the page's. */
  ref: string;
  method: Method;
  paidAt: string;
  /** The part taken from this page's hold: the same money as `hold.taken`. */
  fromHold: boolean;
  /** What a refund can still give back. */
  leftToRefund: number;
  refunds: Refund[];
  disputes: Dispute[];
};

export type Hold = Money & {
  ref: string;
  placedAt: string;
  endsAt: string;
  taken: { amount: number; at: string } | null;
  letGo: {
    amount: number;
    at: string;
    /** `rest`: what was over when a part was taken. */
    why: "released" | "rest" | "ran_out";
  } | null;
};

/** Something still to come, by whom, on which object, until when. */
export type Open = {
  what:
    | "customer_to_pay"
    | "bank_to_confirm"
    | "hold_to_settle"
    | "refund_on_its_way"
    | "refund_needs_customer"
    | "dispute_to_answer"
    | "dispute_to_be_decided";
  ref: string;
  until: string | null;
};

/** How a payment stands. */
export type Standing = {
  /** The page's number at the provider. */
  ref: string;
  /** Our own row's id, given back to us. */
  reference: string;
  account: string;
  /** Real money, or a test. */
  live: boolean;
  asked: Money;
  openedAt: string;
  /** `address` is null once nobody can pay there any more. */
  page: { address: string | null; closesAt: string };
  lastRefusal: { at: string; reason: RefusalReason } | null;
  payments: Payment[];
  /** Empty: nothing more will happen that we know of. */
  open: Open[];
} & (
  | { kind: "payment"; state: PaymentState; hold: null }
  | { kind: "hold"; state: HoldState; hold: Hold | null }
);

/** What this account can do. Asked for anything else: `not_supported`. */
export type Abilities = {
  card: boolean;
  promptpay: boolean;
  hold: boolean;
  /** Take less than the whole hold. */
  takePart: boolean;
  /** Refund by our own call; the Dashboard can always. */
  refund: boolean;
};

/**
 * Why a call was refused. **After `no_answer` and `not_understood` money may
 * have moved**: send the same call with the same key again, or ask how the
 * payment stands. After every other one nothing happened.
 */
export const REFUSALS = [
  "no_answer",
  /**
   * The provider answered, and we don't know what it means: a word or a shape
   * that is new to us. Asking again rarely helps, so a person must be told.
   */
  "not_understood",
  /**
   * Too many calls at once: the same call and key, a little later. Only when
   * surely nothing happened. "This key is in use right now" (a second press
   * while the first is on its way) is `no_answer`, never `busy`: the first
   * may be moving the money.
   */
  "busy",
  "not_supported",
  "invalid_request",
  /** The provider doesn't know our key, or the key may not do this. */
  "not_allowed",
  /** Not in this account. */
  "not_found",
  /** In this account, but made by other software. */
  "not_ours",
  /** The key was used before for something else. */
  "key_reused",
  "closes_too_soon",
  "closes_too_late",
  /** The page can't be closed: it has been paid, or the bank is at it. */
  "already_paid",
  "being_paid",
  "page_closed",
  "nothing_held",
  "already_taken",
  "already_let_go",
  "hold_ended",
  "too_much",
  "dispute_open",
  /** A message that isn't the provider's, or was changed on its way. */
  "not_genuine",
  /** Further back than the provider remembers. */
  "too_long_ago",
] as const;

export type RefusalCode = (typeof REFUSALS)[number];

/** A code and nothing else: no text of the provider's can come along. */
export type Refusal = { ok: false; code: RefusalCode };

export type Answer = { ok: true; standing: Standing } | Refusal;

export type OpenPage = {
  /** Against doing it twice: our own row's id, never made up at the call. */
  key: string;
  /** Our own row's id: how we know the payment as ours again. */
  reference: string;
  kind: "payment" | "hold";
  amount: number;
  currency: string;
  methods: Method[];
  /**
   * When the page closes by itself. Kept in our row before the call and sent
   * the same again: another time under the same key is `key_reused`.
   */
  closesAt: string;
  /** Read by the customer on the page, e.g. "Booking K7Q4AB". No name. */
  title: string;
  /** Where the customer goes after paying, and with "Back". */
  returnTo: string;
  backTo: string;
  /** The page's language, e.g. "th". */
  locale: string;
};

export type TakeFromHold = {
  key: string;
  /** The page's `ref`. */
  ref: string;
  /** Once only: the rest is let go. */
  amount: number;
};

export type LetGoHold = { key: string; ref: string };

export type RefundPayment = {
  key: string;
  /** Our own id for the wish: how we know the refund again. */
  reference: string;
  /** The payment's own `ref`, never the page's. */
  payment: string;
  amount: number;
};

/** The provider, for one account. */
export type Payments = {
  readonly account: Readonly<PaymentAccount>;
  readonly abilities: Readonly<Abilities>;

  openPage(page: OpenPage): Promise<Answer>;
  /** Closed already: fine. Paid meanwhile: `already_paid`. */
  closePage(ref: string): Promise<Answer>;
  /** How does this payment stand? By the page's `ref`. */
  standing(ref: string): Promise<Answer>;
  takeFromHold(take: TakeFromHold): Promise<Answer>;
  letGoHold(letGo: LetGoHold): Promise<Answer>;
  refund(refund: RefundPayment): Promise<Answer>;
  /**
   * Is this message the provider's, and which page is it about? Never what
   * it says: a message is a knock on the door, and `standing()` the answer.
   * `about` is null for a genuine message that is nothing to us.
   */
  readMessage(
    body: string,
    headers: Headers,
  ): Promise<{ ok: true; about: string | null } | Refusal>;
  /**
   * Every page of ours on which anything moved from then to `until`. This
   * finds what no message told us of.
   *
   * One call reads a stretch of at most six hours, so `until` can lie well
   * before now: the next call goes on from exactly there, until it is now.
   */
  changedSince(
    since: string,
  ): Promise<{ ok: true; refs: string[]; until: string } | Refusal>;
};
