import Stripe from "stripe";
import { PaymentsSetupError } from "../errors";
import type { Payments } from "../types";
import { orRefusal, refused, whole } from "./calls";
import type { StripeSettings } from "./key";
import { MARK } from "./standing";

/**
 * What moves on a page of ours: the messages Stripe is asked to send, and
 * the list `changedSince()` reads. At most 20 in one question.
 * https://docs.stripe.com/api/events/types (read 25 December 2026)
 */
export const EVENTS = [
  "checkout.session.completed",
  "checkout.session.expired",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "payment_intent.succeeded",
  "payment_intent.processing",
  "payment_intent.payment_failed",
  "payment_intent.canceled",
  "payment_intent.amount_capturable_updated",
  "charge.succeeded",
  "refund.created",
  "refund.updated",
  "refund.failed",
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
] as const satisfies Stripe.Event.Type[];

/** https://docs.stripe.com/webhooks/signature : five minutes. */
const AGE_LIMIT_SECONDS = 300;
/** https://docs.stripe.com/api/events/list : "going back up to 30 days". */
const REMEMBERED_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * One call must be done in the client's eight seconds, however long nobody
 * asked and whatever other software does in the same account. So it reads
 * one stretch, halved while it holds more than one page of events or too
 * many payments to look up. Five minutes are always read whole.
 */
const STRETCH_AT_MOST = 6 * 60 * 60 * 1000;
const STRETCH_AT_LEAST = 5 * 60 * 1000;
const QUESTIONS_AT_MOST = 50;
/** Questions at once, far below https://docs.stripe.com/rate-limits */
const AT_ONCE = 10;

/**
 * Which page an event may be about: the page itself, or the payment it
 * belongs to. Null: surely nothing to us (no mark of ours).
 */
type About = { page: string; payment?: string } | { payment: string } | null;

const idOf = (thing: unknown): string | null =>
  typeof thing === "string"
    ? thing
    : ((thing as { id?: string } | null)?.id ?? null);

function aboutOf(event: Stripe.Event): About {
  const thing = event.data.object as { object?: string };
  switch (thing.object) {
    case "checkout.session": {
      const session = thing as Stripe.Checkout.Session;
      return session.metadata?.[MARK]
        ? {
            page: session.id,
            payment: idOf(session.payment_intent) ?? undefined,
          }
        : null;
    }
    case "payment_intent": {
      const intent = thing as Stripe.PaymentIntent;
      return intent.metadata?.[MARK] ? { payment: intent.id } : null;
    }
    case "charge": {
      // Carries a copy of its payment's: https://docs.stripe.com/metadata
      const charge = thing as Stripe.Charge;
      const payment = idOf(charge.payment_intent);
      return charge.metadata?.[MARK] && payment ? { payment } : null;
    }
    case "refund":
    case "dispute": {
      // Neither carries our mark: only the payment's page can tell.
      const payment = idOf(
        (thing as Stripe.Refund | Stripe.Dispute).payment_intent,
      );
      return payment ? { payment } : null;
    }
    default:
      return null;
  }
}

/** Our page over a payment, or null when it isn't ours. */
async function pageOver(stripe: Stripe, payment: string) {
  // https://docs.stripe.com/api/checkout/sessions/list
  const { data } = await stripe.checkout.sessions.list({
    payment_intent: payment,
    limit: 1,
  });
  return data[0]?.metadata?.[MARK] ? data[0].id : null;
}

export function messagesOf(
  stripe: Stripe,
  settings: StripeSettings,
  now: () => number,
): Pick<Payments, "readMessage" | "changedSince"> {
  /** The event, when one of our secrets signed exactly this text, lately. */
  function genuine(body: string, headers: Headers): Stripe.Event | null {
    const signature = headers.get("stripe-signature");
    if (!signature) return null;
    for (const secret of settings.messageSecrets)
      try {
        return stripe.webhooks.constructEvent(
          body,
          signature,
          secret,
          AGE_LIMIT_SECONDS,
          undefined,
          now(),
        );
      } catch (error) {
        // Signed, and yet no event: thrown, and not understood.
        if (!(error instanceof Stripe.errors.StripeSignatureVerificationError))
          throw error;
      }
    return null;
  }

  return {
    async readMessage(body, headers) {
      if (settings.messageSecrets.length === 0)
        throw new PaymentsSetupError("stripe_message_secret_missing");
      return orRefusal(async () => {
        const event = genuine(body, headers);
        if (!event) return refused("not_genuine");
        const about = aboutOf(event);
        // A test's message on the live site, or the other way round.
        if (!about || event.livemode !== settings.live)
          return { ok: true as const, about: null };
        return {
          ok: true as const,
          about:
            "page" in about
              ? about.page
              : await pageOver(stripe, about.payment),
        };
      });
    },

    async changedSince(since) {
      const until = now();
      const from = Math.min(Date.parse(since), until);
      if (from < until - REMEMBERED_MS) return refused("too_long_ago");
      return orRefusal(async () => {
        let length = Math.min(until - from, STRETCH_AT_MOST);
        for (;;) {
          const smallest = length / 2 < STRETCH_AT_LEAST;
          const read = await readStretch(from, from + length, until, smallest);
          if (read) return read;
          length /= 2;
        }
      });
    },
  };

  /**
   * One stretch, or null when it is too much for one call. Stripe's times
   * are whole seconds and both ends count, so the second in which one ends
   * and the next begins is read twice, never missed.
   */
  async function readStretch(
    from: number,
    end: number,
    current: number,
    smallest: boolean,
  ) {
    const upToNow = end >= current;
    const lte = Math.floor(end / 1000);
    // https://docs.stripe.com/api/events/list
    const list = stripe.events.list({
      types: [...EVENTS],
      created: { gte: Math.floor(from / 1000), ...(!upToNow && { lte }) },
      limit: 100,
    });
    // Newest first: half a list would leave out the oldest.
    if (!smallest && (await list).has_more) return null;

    const pages = new Set<string>();
    const payments = new Set<string>();
    const refs = new Set<string>();
    for (const event of await whole(list)) {
      const about = aboutOf(event);
      if (!about) continue;
      if (about.payment) payments.add(about.payment);
      if (!("page" in about)) continue;
      refs.add(about.page);
      // Named by its page's own event: no question needed.
      if (about.payment) pages.add(about.payment);
    }
    const unknown = [...payments].filter((payment) => !pages.has(payment));
    if (!smallest && unknown.length > QUESTIONS_AT_MOST) return null;
    for (let i = 0; i < unknown.length; i += AT_ONCE)
      for (const ref of await Promise.all(
        unknown
          .slice(i, i + AT_ONCE)
          .map((payment) => pageOver(stripe, payment)),
      ))
        if (ref) refs.add(ref);
    return {
      ok: true as const,
      refs: [...refs],
      until: new Date(upToNow ? current : lte * 1000).toISOString(),
    };
  }
}
