import Stripe from "stripe";
import type { Facts } from "../provider";
import type {
  Dispute,
  Hold,
  Method,
  PageState,
  Refund,
  RefusalReason,
  Refusal,
} from "../types";
import { refused, whole } from "./calls";
import { disputeState, holdEnd, pageWord, refundState } from "./states";

/**
 * How a page of Stripe's stands, in our words. Everything is read from
 * Stripe at the moment of asking; what doesn't fit together throws, and the
 * answer is `not_understood`.
 */

/** Our mark, on the page and on its payment. Without it, it isn't ours. */
export const MARK = "mango_reference";
export const KIND = "mango_kind";

type Paid = Facts["payments"][number];
type Money = { amount: number; currency: string };

function hole(what: string): never {
  throw new TypeError(`Stripe's answer has a hole: ${what}`);
}

const iso = (seconds: number | null | undefined, what: string) =>
  typeof seconds === "number"
    ? new Date(seconds * 1000).toISOString()
    : hole(what);

const money = (amount: number | null, currency: string | null): Money => ({
  amount: amount ?? hole("amount"),
  currency: currency?.toUpperCase() ?? hole("currency"),
});

const idOf = (thing: string | { id: string } | null | undefined) =>
  typeof thing === "string" ? thing : thing?.id;

export type Read = { ok: true; facts: Facts; intent: string | null };

/** Reads: one while nobody has begun to pay, four after that. */
export async function readStanding(
  ...asked: Parameters<typeof readOnce>
): Promise<Read | Refusal> {
  try {
    return await readOnce(...asked);
  } catch (error) {
    if (error instanceof Stripe.errors.StripeError) throw error;
    // It is up to four questions, and the customer may pay between two of
    // them. What is still odd a moment later isn't understood.
    return readOnce(...asked);
  }
}

async function readOnce(
  stripe: Stripe,
  account: string,
  now: () => number,
  ref: string,
): Promise<Read | Refusal> {
  // Another number than a page's: nothing to ask Stripe for.
  if (!/^cs_[A-Za-z0-9_]+$/.test(ref)) return refused("not_found");
  // https://docs.stripe.com/api/checkout/sessions/retrieve
  const session = await stripe.checkout.sessions.retrieve(ref, {
    expand: ["payment_intent"],
  });
  const reference = session.metadata?.[MARK];
  if (!reference) return refused("not_ours");

  const intent = session.payment_intent;
  if (typeof intent === "string") hole("payment_intent isn't expanded");
  const under = await readUnder(stripe, intent);
  const word = pageWord(session.status ?? "", intent?.status ?? null);

  const common = {
    ref: session.id,
    reference,
    account,
    live: session.livemode,
    asked: money(session.amount_total, session.currency),
    openedAt: iso(session.created, "created"),
    lastRefusal: lastRefusalOf(intent, under.charges),
  };
  const closesAt = iso(session.expires_at, "expires_at");
  const page = (state: string) => ({
    address:
      state === "awaiting_customer" ? (session.url ?? hole("url")) : null,
    closesAt,
  });
  /** Before anything was paid or held. */
  const pageState = (): PageState => {
    if (word === "closed")
      // Stripe has one word for both. It closed before its time: that was us.
      return now() < session.expires_at * 1000 ? "canceled" : "expired";
    if (word === "canceled") return "failed";
    if (word === "money" || word === "held") hole("money without a charge");
    return word;
  };

  const kind = session.metadata?.[KIND];
  const arrived = under.charges.filter(({ status }) => status === "succeeded");

  if (kind === "payment") {
    if (session.payment_status !== "unpaid" && arrived.length === 0)
      hole("paid without a charge");
    const payments = arrived.map((charge) => {
      if (!charge.captured) hole("a payment that is only held");
      return paymentOf(charge, under, {
        fromHold: false,
        paidAt: iso(charge.created, "created"),
      });
    });
    allBelong(under, payments);
    const state = payments.length > 0 ? "paid" : pageState();
    return {
      ok: true,
      intent: intent?.id ?? null,
      facts: {
        ...common,
        kind,
        state,
        page: page(state),
        hold: null,
        payments,
      },
    };
  }

  if (kind !== "hold") hole("our mark without its kind");
  if (arrived.length === 0 || !intent) {
    const state = pageState();
    return {
      ok: true,
      intent: intent?.id ?? null,
      facts: {
        ...common,
        kind,
        state,
        page: page(state),
        hold: null,
        payments: [],
      },
    };
  }
  // One page, one hold. Two would be a guess about which one to take from.
  if (arrived.length > 1) hole("two holds under one page");
  const { state, hold } = holdOf(intent, arrived[0]);
  const payments = hold.taken
    ? [
        paymentOf(arrived[0], under, {
          fromHold: true,
          paidAt: hold.taken.at,
        }),
      ]
    : [];
  return {
    ok: true,
    intent: intent.id,
    facts: { ...common, kind, state, page: page(state), hold, payments },
  };
}

type Under = {
  charges: Stripe.Charge[];
  refunds: Stripe.Refund[];
  disputes: Stripe.Dispute[];
};

/** Everything under the page's payment: more than one arrival is possible. */
async function readUnder(
  stripe: Stripe,
  intent: Stripe.PaymentIntent | null,
): Promise<Under> {
  if (!intent?.latest_charge) return { charges: [], refunds: [], disputes: [] };
  const of = { payment_intent: intent.id, limit: 100 };
  const [charges, refunds, disputes] = await Promise.all([
    // https://docs.stripe.com/api/charges/list
    whole(stripe.charges.list({ ...of, expand: ["data.balance_transaction"] })),
    // https://docs.stripe.com/api/refunds/list
    whole(stripe.refunds.list(of)),
    // https://docs.stripe.com/api/disputes/list
    whole(stripe.disputes.list(of)),
  ]);
  if (charges.length === 0) hole("a payment names a charge, the list doesn't");
  // Oldest first.
  return {
    charges: charges.reverse(),
    refunds: refunds.reverse(),
    disputes: disputes.reverse(),
  };
}

/** The three lists are three questions: one may be newer than another. */
function allBelong({ refunds, disputes }: Under, payments: Paid[]) {
  const known = new Set(payments.map(({ ref }) => ref));
  for (const { charge } of [...refunds, ...disputes])
    if (!known.has(idOf(charge) ?? "")) hole("a refund of no payment");
}

const METHODS: Record<string, Method> = {
  card: "card",
  promptpay: "promptpay",
};

/**
 * How it was paid. Link can show on a page that allows only cards, and then
 * the payment can say `link`: a card kept with Stripe. That money arrived, so
 * it is written as a card's. A hold by Link we don't know: not understood.
 * https://docs.stripe.com/payments/link/checkout-link (25 December 2026)
 */
function methodOf(charge: Stripe.Charge, fromHold: boolean): Method {
  const type = charge.payment_method_details?.type ?? "";
  if (type === "link" && !fromHold) return "card";
  return METHODS[type] ?? hole("the method");
}

function paymentOf(
  charge: Stripe.Charge,
  { refunds, disputes }: Under,
  told: { fromHold: boolean; paidAt: string },
): Paid {
  return {
    ...money(charge.amount_captured, charge.currency),
    ...told,
    ref: charge.id,
    method: methodOf(charge, told.fromHold),
    refunds: refunds
      .filter((refund) => idOf(refund.charge) === charge.id)
      .filter((refund) => !(told.fromHold && isRelease(refund)))
      .map(refundOf),
    disputes: disputes
      .filter((dispute) => idOf(dispute.charge) === charge.id)
      .map(disputeOf),
  };
}

/**
 * The hold and how it ended. How long it lasts is Stripe's answer
 * (`capture_before`), never reckoned.
 * https://docs.stripe.com/payments/place-a-hold-on-a-payment-method
 */
function holdOf(
  intent: Stripe.PaymentIntent,
  charge: Stripe.Charge,
): { state: "held" | "taken" | "let_go" | "ran_out"; hold: Hold } {
  const before = charge.payment_method_details?.card?.capture_before;
  const hold = (over: Pick<Hold, "taken" | "letGo">, endedAt?: string) => ({
    ...money(charge.amount, charge.currency),
    ref: charge.id,
    placedAt: iso(charge.created, "created"),
    // Once it has ended, Stripe need not say any more until when it was.
    endsAt:
      before === undefined && endedAt ? endedAt : iso(before, "capture_before"),
    ...over,
  });

  switch (intent.status) {
    case "requires_capture":
      return { state: "held", hold: hold({ taken: null, letGo: null }) };
    case "succeeded": {
      const moved = charge.balance_transaction;
      if (!moved || typeof moved === "string") hole("when it was taken");
      const at = iso(moved.created, "when it was taken");
      const rest = charge.amount - charge.amount_captured;
      return {
        state: "taken",
        hold: hold(
          {
            taken: { amount: charge.amount_captured, at },
            letGo: rest > 0 ? { amount: rest, at, why: "rest" } : null,
          },
          at,
        ),
      };
    }
    case "canceled": {
      const why = holdEnd(intent.cancellation_reason);
      const at = iso(intent.canceled_at, "canceled_at");
      return {
        state: why === "released" ? "let_go" : "ran_out",
        hold: hold(
          { taken: null, letGo: { amount: charge.amount, at, why } },
          at,
        ),
      };
    }
    default:
      return hole("a hold in no state of a hold's");
  }
}

/**
 * What a hold let go can stand among the refunds, though no money came
 * back. Stripe names the reason `expired_uncaptured_charge`; that a rest let
 * go has no movement of money is for the trial to show.
 * https://docs.stripe.com/api/refunds/object
 */
const isRelease = (refund: Stripe.Refund) =>
  refund.status === "succeeded" &&
  (refund.balance_transaction === null ||
    (refund.reason as string | null) === "expired_uncaptured_charge");

function refundOf(refund: Stripe.Refund): Refund {
  const state = refundState(refund.status);
  return {
    ...money(refund.amount, refund.currency),
    ref: refund.id,
    // Our key can't refund: every one is made in the Dashboard.
    reference: null,
    state,
    askedAt: iso(refund.created, "created"),
    // Stripe doesn't say when.
    doneAt: null,
    why: whyOf(refund, state),
  };
}

/** `pending_reason` and `failure_reason`, the same page. */
function whyOf(refund: Stripe.Refund, state: Refund["state"]): Refund["why"] {
  if (state === "pending")
    return refund.pending_reason === "insufficient_funds"
      ? "waiting_for_balance"
      : null;
  if (state !== "failed") return null;
  switch (refund.failure_reason) {
    case "insufficient_funds":
      return "balance_too_low";
    case "declined":
    case "lost_or_stolen_card":
    case "expired_or_canceled_card":
      return "bank_refused";
    default:
      return "other";
  }
}

/** https://docs.stripe.com/api/disputes/object */
function disputeOf(dispute: Stripe.Dispute): Dispute {
  const { state, toAnswer } = disputeState(dispute.status);
  const dueBy = dispute.evidence_details.due_by;
  const moved = (sign: 1 | -1) => {
    const all = dispute.balance_transactions.filter(
      ({ amount }) => amount * sign > 0,
    );
    if (all.length === 0) return null;
    if (all.some(({ currency }) => currency !== dispute.currency))
      hole("a chargeback in another currency");
    return {
      amount: all.reduce((sum, { amount }) => sum + amount * sign, 0),
      at: iso(Math.min(...all.map(({ created }) => created)), "created"),
    };
  };
  return {
    ...money(dispute.amount, dispute.currency),
    ref: dispute.id,
    state,
    openedAt: iso(dispute.created, "created"),
    answerBy: toAnswer && dueBy ? iso(dueBy, "due_by") : null,
    withdrawn: moved(-1),
    returned: moved(1),
  };
}

/**
 * The last card that was refused, in our three words. Without the
 * customer's yes (3-D Secure) there may be no charge, only the payment's
 * last error. https://docs.stripe.com/declines/codes
 */
function lastRefusalOf(
  intent: Stripe.PaymentIntent | null,
  charges: Stripe.Charge[],
): Facts["lastRefusal"] {
  const charge = charges.findLast(({ status }) => status === "failed");
  const fromCharge = charge && {
    at: charge.created,
    reason: reasonOf(charge.outcome?.reason, charge.failure_code),
  };
  const error = intent?.last_payment_error;
  const notConfirmed = error?.code ===
    "payment_intent_authentication_failure" &&
    error.payment_method && {
      at: error.payment_method.created,
      reason: "not_confirmed" as const,
    };
  const last =
    notConfirmed && notConfirmed.at >= (fromCharge?.at ?? 0)
      ? notConfirmed
      : fromCharge;
  return last ? { at: iso(last.at, "created"), reason: last.reason } : null;
}

function reasonOf(...codes: (string | null | undefined)[]): RefusalReason {
  if (codes.includes("insufficient_funds")) return "not_enough_money";
  if (codes.includes("authentication_required")) return "not_confirmed";
  return "declined";
}
