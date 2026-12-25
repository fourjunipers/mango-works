import Stripe from "stripe";
import { clientFor } from "../client";
import type { FactsAnswer, Provider } from "../provider";
import type {
  LetGoHold,
  OpenPage,
  PaymentAccount,
  Payments,
  RefusalCode,
  TakeFromHold,
} from "../types";
import {
  afterwards,
  connect,
  orRefusal,
  refusalOf,
  refused,
  sendOnce,
} from "./calls";
import { stripeSettings, type StripeSettings } from "./key";
import { messagesOf } from "./messages";
import { KIND, MARK, readStanding } from "./standing";

/**
 * Stripe: its own page for cards and PromptPay, and holds on a card. Every
 * address below was read on 25 December 2026.
 */
export const stripePaymentsFor = (account: PaymentAccount): Payments =>
  stripePayments(stripeSettings(account.account));

type Line = {
  /** Another line than the net, for tests. */
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  answerWithinMs?: number;
};

export function stripePayments(
  settings: StripeSettings,
  { fetch, now = Date.now, answerWithinMs }: Line = {},
): Payments {
  const stripe = connect(settings.key, fetch);
  return clientFor(
    { provider: "stripe", account: settings.account },
    providerOf(stripe, settings, now),
    { answerWithinMs },
  );
}

/** Stripe's page speaks these two for us; else the browser's language. */
const localeOf = (locale: string) => {
  const language = locale.toLowerCase().split(/[-_]/)[0];
  return language === "th" || language === "en" ? language : "auto";
};

function providerOf(
  stripe: Stripe,
  settings: StripeSettings,
  now: () => number,
): Provider {
  const read = (ref: string) =>
    orRefusal(() => readStanding(stripe, settings.account, now, ref));

  /** https://docs.stripe.com/api/checkout/sessions/create */
  function send(page: OpenPage) {
    const { key, reference, kind, amount, currency } = page;
    // On the page, and on its payment for the messages about that.
    const metadata = { [MARK]: reference, [KIND]: kind };
    return stripe.checkout.sessions.create(
      {
        mode: "payment",
        client_reference_id: reference,
        metadata,
        payment_intent_data: {
          metadata,
          // Said aloud: Stripe's default takes the money a little later.
          capture_method: kind === "hold" ? "manual" : "automatic",
        },
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: currency.toLowerCase(),
              unit_amount: amount,
              product_data: { name: page.title },
            },
          },
        ],
        // Out of what is switched on in the Dashboard, only these.
        allowed_payment_method_types: [...page.methods].sort(),
        // The customer pays what the page asks, in our currency.
        adaptive_pricing: { enabled: false },
        expires_at: Math.floor(Date.parse(page.closesAt) / 1000),
        success_url: page.returnTo,
        cancel_url: page.backTo,
        locale: localeOf(page.locale),
      },
      { idempotencyKey: key },
    );
  }

  /** Why Stripe didn't open it. Its own bounds: 30 minutes and 24 hours. */
  function notOpened(error: unknown, page: OpenPage): RefusalCode {
    const code = refusalOf(error);
    if (
      code !== "invalid_request" ||
      !(error instanceof Stripe.errors.StripeError)
    )
      return code;
    if (error.param === "expires_at")
      return Date.parse(page.closesAt) - now() < 12 * 60 * 60 * 1000
        ? "closes_too_soon"
        : "closes_too_late";
    return error.param?.startsWith("allowed_payment_method_types")
      ? "not_supported"
      : code;
  }

  /**
   * Takes from a hold, or lets it go. Sent also when it has ended already:
   * the same key again must hear what it heard the first time.
   */
  async function settle(
    ref: string,
    amount: number | null,
    act: (intent: string) => Promise<unknown>,
  ): Promise<FactsAnswer> {
    const before = await read(ref);
    if (!before.ok) return before;
    const { hold } = before.facts;
    if (!hold || !before.intent) return refused("nothing_held");
    if (
      before.facts.state === "held" &&
      amount !== null &&
      amount > hold.amount
    )
      return refused("too_much");
    const { intent } = before;
    try {
      await sendOnce(() => act(intent));
    } catch (error) {
      const code = isFailed(error) ? "invalid_request" : refusalOf(error);
      if (code !== "invalid_request") return refused(code);
      // Surely nothing happened now; how it stands says why. Still held: a
      // new key may try again, for Stripe remembers this no with the old one.
      const standing = await read(ref);
      if (!standing.ok) return standing;
      switch (standing.facts.state) {
        case "taken":
          return refused("already_taken");
        case "let_go":
          return refused("already_let_go");
        case "ran_out":
          return refused("hold_ended");
        default:
          // https://docs.stripe.com/error-codes
          return refused(
            error instanceof Stripe.errors.StripeError &&
              error.code === "capture_charge_authorization_expired"
              ? "hold_ended"
              : code,
          );
      }
    }
    return afterwards(() => read(ref));
  }

  return {
    abilities: {
      card: true,
      promptpay: true,
      hold: true,
      takePart: true,
      // The restricted key has no such right.
      refund: false,
    },

    async openPage(page) {
      // https://docs.stripe.com/payments/promptpay : no hold, baht only
      if (
        page.methods.includes("promptpay") &&
        (page.kind === "hold" || page.currency !== "THB")
      )
        return refused("not_supported");
      let ref: string;
      try {
        ({ id: ref } = await sendOnce(() => send(page)));
      } catch (error) {
        return refused(notOpened(error, page));
      }
      if (!ref) return refused("not_understood");
      // The same key hears the first answer again, however old: ask anew.
      return afterwards(() => read(ref));
    },

    /** https://docs.stripe.com/api/checkout/sessions/expire */
    async closePage(ref) {
      const before = await read(ref);
      if (!before.ok) return before;
      if (before.facts.state !== "awaiting_customer") return closed(before);
      try {
        await stripe.checkout.sessions.expire(ref);
      } catch (error) {
        const code = refusalOf(error);
        if (code !== "invalid_request") return refused(code);
        // Somebody was faster: the customer, or the clock.
        const standing = await read(ref);
        return standing.ok ? closed(standing) : standing;
      }
      return afterwards(async () => {
        const standing = await read(ref);
        return standing.ok ? closed(standing) : standing;
      });
    },

    standing: read,

    /** https://docs.stripe.com/api/payment_intents/capture */
    takeFromHold: ({ key, ref, amount }: TakeFromHold) =>
      settle(ref, amount, (intent) =>
        stripe.paymentIntents.capture(
          intent,
          { amount_to_capture: amount },
          { idempotencyKey: key },
        ),
      ),

    /** https://docs.stripe.com/api/payment_intents/cancel */
    letGoHold: ({ key, ref }: LetGoHold) =>
      settle(ref, null, (intent) =>
        stripe.paymentIntents.cancel(
          intent,
          { cancellation_reason: "requested_by_customer" },
          { idempotencyKey: key },
        ),
      ),

    refund: async () => refused("not_supported"),

    ...messagesOf(stripe, settings, now),
  };
}

/**
 * 402: "The parameters were valid but the request failed." A no, like 400;
 * nothing there says that money may have moved, as it does for the 500s.
 * https://docs.stripe.com/error-low-level (read again 25 December 2026)
 */
const isFailed = (error: unknown) =>
  error instanceof Stripe.errors.StripeError && error.statusCode === 402;

/** Is the page closed, for whoever wanted it closed? */
function closed(standing: Extract<FactsAnswer, { ok: true }>): FactsAnswer {
  switch (standing.facts.state) {
    case "canceled":
    case "expired":
    case "failed":
      return standing;
    case "processing":
      return refused("being_paid");
    case "awaiting_customer":
      return refused("no_answer");
    default:
      return refused("already_paid");
  }
}
