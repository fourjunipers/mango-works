/**
 * What the suite for every provider doesn't ask: what exactly is sent, how
 * Stripe's faults read, and the states only Stripe has.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { standInBench } from "../../tests/stripe/bench";
import type { OpenPage, Standing } from "../types";
import { API_VERSION } from "./calls";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CREATE = "POST /v1/checkout/sessions";
const READ = "GET /v1/checkout/sessions/:id";
const CLOSE = "POST /v1/checkout/sessions/:id/expire";
const TAKE = "POST /v1/payment_intents/:id/capture";
const LET_GO = "POST /v1/payment_intents/:id/cancel";

let at: ReturnType<typeof standInBench>;
let stripe: (typeof at)["stripe"];
let payments: (typeof at)["bench"]["payments"];
let count = 0;
beforeEach(() => {
  at = standInBench();
  stripe = at.stripe;
  payments = at.bench.payments;
});

const refusal = (code: string) => ({ ok: false, code });
const pageFor = (over: Partial<OpenPage> = {}): OpenPage => ({
  key: `row-${++count}`,
  reference: `row-${count}`,
  kind: "payment",
  amount: 105000,
  currency: "THB",
  methods: over.kind === "hold" ? ["card"] : ["card", "promptpay"],
  closesAt: new Date(stripe.clock.now() + 31 * MINUTE).toISOString(),
  title: "Booking K7Q4AB",
  returnTo: "https://shop.example/done",
  backTo: "https://shop.example/back",
  locale: "th",
  ...over,
});
async function open(over: Partial<OpenPage> = {}): Promise<Standing> {
  const answer = await payments.openPage(pageFor(over));
  if (!answer.ok) throw new Error(answer.code);
  return answer.standing;
}
async function ask(ref: string): Promise<Standing> {
  const answer = await payments.standing(ref);
  if (!answer.ok) throw new Error(answer.code);
  return answer.standing;
}
async function paid(method: "card" | "promptpay" = "card") {
  const { ref } = await open();
  stripe.customer.pays(ref, method);
  return { ref, payment: (await ask(ref)).payments[0].ref };
}
async function held() {
  const { ref } = await open({ kind: "hold", amount: 500000 });
  stripe.customer.pays(ref, "card");
  return ref;
}
const session = (ref: string) =>
  stripe.find("checkout.session", ref).thing as {
    status: string;
    payment_intent: string;
    payment_status: string;
  };
/** Odd now, and when it is asked once more. */
const spoilt = (
  call: string,
  spoil: (said: Record<string, unknown>) => void,
) => {
  stripe.faults.next(call, { spoil });
  stripe.faults.next(call, { spoil });
};
const sent = (call: string) =>
  stripe.requests.filter((request) => request.call === call);

describe("what is sent", () => {
  it("a payment page", async () => {
    const page = pageFor();
    await payments.openPage(page);
    const [{ headers, params }] = sent(CREATE);
    expect(headers.get("stripe-version")).toBe(API_VERSION);
    expect(headers.get("idempotency-key")).toBe(page.key);
    const mark = { mango_reference: page.reference, mango_kind: "payment" };
    expect(params).toEqual({
      mode: "payment",
      client_reference_id: page.reference,
      metadata: mark,
      payment_intent_data: { metadata: mark, capture_method: "automatic" },
      line_items: {
        0: {
          quantity: "1",
          price_data: {
            currency: "thb",
            unit_amount: "105000",
            product_data: { name: "Booking K7Q4AB" },
          },
        },
      },
      allowed_payment_method_types: { 0: "card", 1: "promptpay" },
      adaptive_pricing: { enabled: "false" },
      expires_at: String(Date.parse(page.closesAt) / 1000),
      success_url: page.returnTo,
      cancel_url: page.backTo,
      locale: "th",
    });
  });

  it("a hold: by card only, and nothing is taken by itself", async () => {
    await open({ kind: "hold" });
    expect(sent(CREATE)[0].params).toMatchObject({
      payment_intent_data: { capture_method: "manual" },
      allowed_payment_method_types: { 0: "card" },
    });
  });

  it.each([
    ["th", "th"],
    ["th-TH", "th"],
    ["en-GB", "en"],
    ["de", "auto"],
  ])("the page's language: %s is %s", async (ours, theirs) => {
    await open({ locale: ours });
    expect(sent(CREATE)[0].params.locale).toBe(theirs);
  });

  it("the methods in another order are the same page", async () => {
    const page = pageFor();
    const first = await payments.openPage(page);
    const again = await payments.openPage({
      ...page,
      methods: ["promptpay", "card"],
    });
    expect(again).toEqual(first);
  });

  it("a waiting page costs one question", async () => {
    const { ref } = await open();
    stripe.requests.length = 0;
    await ask(ref);
    expect(stripe.requests.map(({ call }) => call)).toEqual([READ]);
  });

  it("a number that can't be a page's costs none", async () => {
    for (const ref of ["pi_1", "cs", "made_up", "cs_1:2"])
      expect(await payments.standing(ref)).toEqual(refusal("not_found"));
    expect(stripe.requests).toEqual([]);
  });

  it("a refund is never asked for", async () => {
    const { payment } = await paid();
    stripe.requests.length = 0;
    expect(
      await payments.refund({ key: "k", reference: "r", payment, amount: 1 }),
    ).toEqual(refusal("not_supported"));
    expect(stripe.requests).toEqual([]);
  });
});

describe("Stripe's faults", () => {
  it.each([
    ["limit", "busy"],
    ["key_unknown", "not_allowed"],
    ["key_may_not", "not_allowed"],
    ["breaks_after", "no_answer"],
    ["error_500_after", "no_answer"],
    [{ slow: 700 }, "no_answer"],
  ] as const)("opening a page, %j: %s", async (fault, code) => {
    stripe.faults.next(CREATE, fault);
    expect(await payments.openPage(pageFor())).toEqual(refusal(code));
  });

  it("opened, but the question after it fails: never 'nothing happened'", async () => {
    for (const fault of ["limit", "key_may_not", "breaks_after"] as const) {
      stripe.faults.next(READ, fault);
      const page = pageFor();
      expect(await payments.openPage(page)).toEqual(refusal("no_answer"));
      expect((await payments.openPage(page)).ok).toBe(true);
    }
  });

  it("taken, but the question after it fails: no_answer, then the truth", async () => {
    const ref = await held();
    const take = { key: "take-1", ref, amount: 290000 };
    // The first question is the one before; the second comes after the act.
    stripe.faults.next(TAKE, {
      meanwhile: () => stripe.faults.next(READ, "limit"),
    });
    expect(await payments.takeFromHold(take)).toEqual(refusal("no_answer"));
    expect(await payments.takeFromHold(take)).toMatchObject({
      ok: true,
      standing: { state: "taken" },
    });
    expect(stripe.faults.left()).toBe(0);
  });

  it("the limit before a hold is taken: busy, and still held", async () => {
    const ref = await held();
    for (const call of [READ, TAKE]) {
      stripe.faults.next(call, "limit");
      expect(
        await payments.takeFromHold({ key: "take-2", ref, amount: 1000 }),
      ).toEqual(refusal("busy"));
    }
    expect((await ask(ref)).state).toBe("held");
  });

  it("the key was used for another page: key_reused", async () => {
    const page = pageFor();
    await payments.openPage(page);
    const closesAt = new Date(stripe.clock.now() + 40 * MINUTE).toISOString();
    expect(await payments.openPage({ ...page, closesAt })).toEqual(
      refusal("key_reused"),
    );
  });

  it("too little for Stripe: invalid_request", async () => {
    expect(await payments.openPage(pageFor({ amount: 999 }))).toEqual(
      refusal("invalid_request"),
    );
  });

  it.each([
    ["the page's address", "url"],
    ["when it closes", "expires_at"],
    ["the amount", "amount_total"],
    ["the state", "status"],
    ["the currency", "currency"],
  ])("a hole: %s", async (_, field) => {
    const { ref } = await open();
    spoilt(READ, (said) => delete said[field]);
    expect(await payments.standing(ref)).toEqual(refusal("not_understood"));
  });

  it("a word nobody knows: not_understood", async () => {
    const { ref } = await open();
    spoilt(READ, (said) => (said.status = "paused"));
    expect(await payments.standing(ref)).toEqual(refusal("not_understood"));
  });

  it("a list that misses the charge: not_understood, not 'unpaid'", async () => {
    const { ref } = await paid();
    spoilt("GET /v1/charges", (said) => (said.data = []));
    expect(await payments.standing(ref)).toEqual(refusal("not_understood"));
  });

  it("a list that misses the refused card: not_understood, not 'never tried'", async () => {
    const { ref } = await open();
    stripe.customer.isRefused(ref, "declined");
    spoilt("GET /v1/charges", (said) => (said.data = []));
    expect(await payments.standing(ref)).toEqual(refusal("not_understood"));
  });

  it("paid in a way we don't know: not_understood, not left out", async () => {
    const { ref } = await paid();
    spoilt("GET /v1/charges", (said) => {
      const [charge] = said.data as Record<string, unknown>[];
      charge.payment_method_details = { type: "crypto" };
    });
    expect(await payments.standing(ref)).toEqual(refusal("not_understood"));
  });

  it("a hold that doesn't say until when: not_understood, never reckoned", async () => {
    const ref = await held();
    spoilt("GET /v1/charges", (said) => {
      const [charge] = said.data as Record<string, unknown>[];
      charge.payment_method_details = { type: "card", card: {} };
    });
    expect(await payments.standing(ref)).toEqual(refusal("not_understood"));
  });

  it("odd for a moment only, between two questions: asked once more", async () => {
    const { ref } = await open({ kind: "hold" });
    stripe.customer.isRefused(ref, "declined");
    // The page is read; then the customer's next card is held.
    stripe.faults.next("GET /v1/charges", {
      meanwhile: () => stripe.customer.pays(ref, "card"),
    });
    expect((await ask(ref)).state).toBe("held");
  });

  it("opened, but the answer names no page: not_understood", async () => {
    stripe.faults.next(CREATE, { spoil: (said) => delete said.id });
    expect(await payments.openPage(pageFor())).toEqual(
      refusal("not_understood"),
    );
  });
});

describe("closing a page", () => {
  it("paid in the moment before: already_paid", async () => {
    const { ref } = await open();
    stripe.faults.next(CLOSE, {
      meanwhile: () => stripe.customer.pays(ref, "card"),
    });
    expect(await payments.closePage(ref)).toEqual(refusal("already_paid"));
  });

  it("closed by the clock in the moment before: fine", async () => {
    const { ref } = await open();
    stripe.faults.next(CLOSE, {
      meanwhile: () => stripe.clock.pass(31 * MINUTE),
    });
    expect(await payments.closePage(ref)).toMatchObject({
      ok: true,
      standing: { state: "expired" },
    });
  });

  it("Stripe has one word: after its time, a page we closed reads expired", async () => {
    const { ref } = await open();
    await payments.closePage(ref);
    expect((await ask(ref)).state).toBe("canceled");
    stripe.clock.pass(31 * MINUTE);
    expect((await ask(ref)).state).toBe("expired");
  });

  it("a page with a hold: already_paid", async () => {
    expect(await payments.closePage(await held())).toEqual(
      refusal("already_paid"),
    );
  });
});

describe("holds", () => {
  it("until when is what Stripe says", async () => {
    const ref = await held();
    const says = Math.floor(stripe.clock.now() / 1000) + 12345;
    stripe.faults.next("GET /v1/charges", {
      spoil: (said) => {
        const [charge] = said.data as Record<string, unknown>[];
        charge.payment_method_details = {
          type: "card",
          card: { capture_before: says },
        };
      },
    });
    expect((await ask(ref)).hold?.endsAt).toBe(
      new Date(says * 1000).toISOString(),
    );
  });

  it("the rest let go is no refund; a real one after it is", async () => {
    const ref = await held();
    await payments.takeFromHold({ key: "take-3", ref, amount: 290000 });
    const [payment] = (await ask(ref)).payments;
    expect(payment).toMatchObject({ refunds: [], leftToRefund: 290000 });
    // The stand-in counts the released part as given back: set it right.
    const { thing } = stripe.find("charge", payment.ref);
    (thing as { amount_refunded: number }).amount_refunded = 0;
    stripe.dashboard.refund(payment.ref, 90000);
    expect((await ask(ref)).payments[0]).toMatchObject({
      refunds: [{ amount: 90000 }],
      leftToRefund: 200000,
    });
  });

  it("the same take a day later, the key forgotten: already_taken", async () => {
    const ref = await held();
    const take = { key: "take-4", ref, amount: 290000 };
    await payments.takeFromHold(take);
    at.mine.account.keys.clear();
    expect(await payments.takeFromHold(take)).toEqual(refusal("already_taken"));
    expect((await ask(ref)).payments).toHaveLength(1);
  });

  it("let go by us while somebody takes it: one of the two", async () => {
    const ref = await held();
    const [taken, letGo] = await Promise.all([
      payments.takeFromHold({ key: "take-5", ref, amount: 290000 }),
      payments.letGoHold({ key: "let-go-5", ref }),
    ]);
    expect([taken.ok, letGo.ok].filter(Boolean)).toHaveLength(1);
  });

  it("runs out in the moment before it is let go: hold_ended", async () => {
    const ref = await held();
    stripe.faults.next(LET_GO, { meanwhile: () => stripe.clock.pass(7 * DAY) });
    expect(await payments.letGoHold({ key: "let-go-6", ref })).toEqual(
      refusal("hold_ended"),
    );
  });

  it("a PromptPay payment's page has nothing held", async () => {
    const { ref } = await paid("promptpay");
    expect(
      await payments.takeFromHold({ key: "take-7", ref, amount: 1 }),
    ).toEqual(refusal("nothing_held"));
  });
});

describe("status 402: the parameters were fine, the request failed", () => {
  it.each([
    ["taken by somebody else", "already_taken"],
    ["let go", "already_let_go"],
    ["ran out", "hold_ended"],
    ["still held", "invalid_request"],
  ])("%s: %s", async (how, code) => {
    const ref = await held();
    stripe.faults.next(TAKE, {
      failed: () => {
        const { payment_intent } = session(ref);
        if (how === "ran out") stripe.clock.pass(7 * DAY);
        if (how === "taken by somebody else")
          stripe.dashboard.takeFromHold(payment_intent, 1000);
        if (how === "let go") stripe.dashboard.letGoHold(payment_intent);
      },
    });
    const take = { key: `take-402-${how.length}`, ref, amount: 290000 };
    expect(await payments.takeFromHold(take)).toEqual(refusal(code));
    if (how !== "still held") return;
    // Stripe remembers the failure with the key: a new one tries again.
    expect(await payments.takeFromHold(take)).toEqual(refusal(code));
    const again = await payments.takeFromHold({ ...take, key: "another" });
    expect(again).toMatchObject({ ok: true, standing: { state: "taken" } });
  });

  it("opening a page: we don't know", async () => {
    stripe.faults.next(CREATE, { failed: () => {} });
    expect(await payments.openPage(pageFor())).toEqual(refusal("no_answer"));
  });
});

/** https://docs.stripe.com/payments/link/checkout-link */
describe("Link", () => {
  const byLink = (ref: string) => {
    const { charge } = chargeUnder(ref);
    charge.payment_method_details = { type: "link" };
  };
  const chargeUnder = (ref: string) => {
    const { latest_charge } = stripe.find(
      "payment_intent",
      session(ref).payment_intent,
    ).thing as unknown as { latest_charge: string };
    return {
      charge: stripe.find("charge", latest_charge).thing as unknown as {
        payment_method_details: object;
      },
    };
  };

  it("a payment: read as a card's, so that the money is written", async () => {
    const { ref } = await paid();
    byLink(ref);
    expect((await ask(ref)).payments).toMatchObject([
      { method: "card", amount: 105000 },
    ]);
  });

  it("a hold: not understood, held or taken", async () => {
    const ref = await held();
    byLink(ref);
    expect(await payments.standing(ref)).toEqual(refusal("not_understood"));
    stripe.dashboard.takeFromHold(session(ref).payment_intent, 1000);
    expect(await payments.standing(ref)).toEqual(refusal("not_understood"));
  });
});

describe("states only Stripe has", () => {
  it("a second payment that is being worked on doesn't hide the first", async () => {
    const { ref } = await paid();
    const { payment_intent } = session(ref);
    const intent = stripe.find("payment_intent", payment_intent)
      .thing as unknown as { status: string };
    intent.status = "processing";
    expect((await ask(ref)).state).toBe("paid");
  });

  it.each([
    ["declined", "declined"],
    ["not_enough_money", "not_enough_money"],
    ["not_confirmed", "not_confirmed"],
  ] as const)("a card refused, %s", async (act, reason) => {
    const { ref } = await open();
    stripe.customer.isRefused(ref, act);
    expect(await ask(ref)).toMatchObject({
      state: "awaiting_customer",
      lastRefusal: { reason },
    });
  });

  it("the last of two refusals", async () => {
    const { ref } = await open();
    stripe.customer.isRefused(ref, "not_enough_money");
    stripe.clock.pass(MINUTE);
    stripe.customer.isRefused(ref, "declined");
    expect((await ask(ref)).lastRefusal).toEqual({
      reason: "declined",
      at: new Date(stripe.clock.now()).toISOString(),
    });
  });

  it("a refund waits for the customer, comes back, fails later", async () => {
    const { ref, payment } = await paid("promptpay");
    const refund = stripe.dashboard.refund(payment, 105000);
    const now = async () => {
      const [{ refunds, leftToRefund }] = (await ask(ref)).payments;
      return [refunds[0].state, refunds[0].why, leftToRefund];
    };
    expect(await now()).toEqual(["pending", null, 0]);
    stripe.bank.refundIs(refund, "requires_action");
    expect(await now()).toEqual(["needs_customer", null, 0]);
    stripe.bank.refundIs(refund, "succeeded");
    expect(await now()).toEqual(["done", null, 0]);
    // Sent back by the bank: Stripe asks the customer again.
    stripe.bank.refundIs(refund, "requires_action");
    expect(await now()).toEqual(["needs_customer", null, 0]);
    stripe.bank.refundIs(refund, "failed", "unknown");
    expect(await now()).toEqual(["failed", "other", 105000]);
  });

  it("a refund called off", async () => {
    const { ref, payment } = await paid("promptpay");
    stripe.bank.refundIs(stripe.dashboard.refund(payment, 1000), "canceled");
    expect((await ask(ref)).payments[0]).toMatchObject({
      leftToRefund: 105000,
      refunds: [{ state: "canceled" }],
    });
  });

  it("a bank only asks: a warning, no money gone", async () => {
    const { ref, payment } = await paid();
    const dispute = stripe.bank.customerDisputes(payment, true);
    const s = await ask(ref);
    expect(s.payments[0]).toMatchObject({
      leftToRefund: 105000,
      disputes: [{ state: "warning", withdrawn: null, returned: null }],
    });
    expect(s.open).toMatchObject([{ what: "dispute_to_answer" }]);
    stripe.bank.disputeIs(dispute, "warning_closed");
    expect((await ask(ref)).open).toEqual([]);
  });

  it("answered: the bank decides", async () => {
    const { ref, payment } = await paid();
    stripe.bank.disputeIs(
      stripe.bank.customerDisputes(payment),
      "under_review",
    );
    expect((await ask(ref)).open).toMatchObject([
      { what: "dispute_to_be_decided", until: null },
    ]);
  });

  it("more than one page of a list is read to its end", async () => {
    const { ref, payment } = await paid();
    for (let i = 0; i < 105; i++) stripe.dashboard.refund(payment, 1000);
    expect((await ask(ref)).payments[0]).toMatchObject({ leftToRefund: 0 });
    expect((await ask(ref)).payments[0].refunds).toHaveLength(105);
  });
});
