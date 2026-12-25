/** Stripe's messages: whose they are, which page, and never what they say. */
import { beforeEach, describe, expect, it } from "vitest";
import { standInBench } from "../../tests/stripe/bench";
import { stripePayments } from "./index";
import { EVENTS } from "./messages";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SECRET = "secret of acct_a";
const LOOK = "GET /v1/checkout/sessions";

let at: ReturnType<typeof standInBench>;
let stripe: (typeof at)["stripe"];
let payments: (typeof at)["bench"]["payments"];
beforeEach(() => {
  at = standInBench();
  stripe = at.stripe;
  payments = at.bench.payments;
});

const refusal = (code: string) => ({ ok: false, code });
let count = 0;
async function paid(kind: "payment" | "hold" = "payment") {
  const row = `row-${++count}`;
  const answer = await payments.openPage({
    key: row,
    reference: row,
    kind,
    amount: 105000,
    currency: "THB",
    methods: ["card"],
    closesAt: new Date(stripe.clock.now() + 31 * MINUTE).toISOString(),
    title: "Booking K7Q4AB",
    returnTo: "https://shop.example/done",
    backTo: "https://shop.example/back",
    locale: "en",
  });
  if (!answer.ok) throw new Error(answer.code);
  const { ref } = answer.standing;
  stripe.customer.pays(ref, "card");
  return ref;
}
const post = () => at.mine.account.post.splice(0);
const hears = ({ body, headers }: { body: string; headers: Headers }) =>
  payments.readMessage(body, headers);
/** Our provider with other settings, on the same line. */
const withSecrets = (messageSecrets: string[], live = false) =>
  stripePayments(
    { ...at.mine.settings, messageSecrets, live },
    { fetch: stripe.fetch, now: stripe.clock.now, answerWithinMs: 500 },
  );
const signed = (event: object, secret = SECRET) => {
  const body = JSON.stringify(event);
  return {
    body,
    headers: new Headers({ "stripe-signature": stripe.sign(body, [secret]) }),
  };
};

describe("is it Stripe's?", () => {
  it("the untouched text: one space more, or written anew, is another", async () => {
    await paid();
    const [message] = post();
    expect((await hears(message)).ok).toBe(true);
    for (const body of [
      `${message.body} `,
      JSON.stringify(JSON.parse(message.body)),
      message.body.replace("105000", "105001"),
    ])
      expect(await hears({ ...message, body })).toEqual(refusal("not_genuine"));
  });

  it("no signature, half a one, or another secret's", async () => {
    await paid();
    const [{ body, headers }] = post();
    const whole = headers.get("stripe-signature")!;
    for (const signature of [
      "",
      "nonsense",
      whole.split(",")[0],
      whole.split(",")[1],
      stripe.sign(body, ["another secret"]),
    ])
      expect(
        await hears({
          body,
          headers: new Headers({ "stripe-signature": signature }),
        }),
      ).toEqual(refusal("not_genuine"));
  });

  it("five minutes old is fine, older is not", async () => {
    await paid();
    const [message] = post();
    stripe.clock.pass(5 * MINUTE);
    expect((await hears(message)).ok).toBe(true);
    stripe.clock.pass(1000);
    expect(await hears(message)).toEqual(refusal("not_genuine"));
  });

  it("in the days of a change either secret will do, a third never", async () => {
    const ref = await paid();
    const changing = withSecrets([SECRET, "the new one"]);
    at.mine.account.messageSecrets = [SECRET, "the new one"];
    stripe.dashboard.refund(await chargeOf(ref), 1000);
    const both = post().at(-1)!;
    expect(both.headers.get("stripe-signature")?.match(/v1=/g)).toHaveLength(2);
    for (const provider of [
      changing,
      withSecrets([SECRET]),
      withSecrets(["the new one"]),
    ])
      expect(await provider.readMessage(both.body, both.headers)).toEqual({
        ok: true,
        about: ref,
      });
    const event = JSON.parse(both.body) as object;
    for (const [secret, ok] of [
      [SECRET, true],
      ["the new one", true],
      ["a third", false],
    ] as const) {
      const { body, headers } = signed(event, secret);
      expect((await changing.readMessage(body, headers)).ok).toBe(ok);
    }
  });

  it("no secret set: the site is set up wrongly, not a bad message", async () => {
    await paid();
    const [{ body, headers }] = post();
    await expect(withSecrets([]).readMessage(body, headers)).rejects.toThrow(
      expect.objectContaining({ code: "stripe_message_secret_missing" }),
    );
  });

  it("genuine, but no event: no_answer, and nothing gets out", async () => {
    const body = "not json, with Anna Example in it";
    const headers = new Headers({
      "stripe-signature": stripe.sign(body, [SECRET]),
    });
    expect(await hears({ body, headers })).toEqual(refusal("no_answer"));
  });
});

const chargeOf = async (ref: string) => {
  const answer = await payments.standing(ref);
  return (answer.ok && answer.standing.payments[0].ref) || "";
};

describe("which page is it about?", () => {
  it("every message about a page of ours names it", async () => {
    const ref = await paid();
    const charge = await chargeOf(ref);
    const refund = stripe.dashboard.refund(charge, 1000);
    stripe.bank.refundIs(refund, "failed", "unknown");
    stripe.bank.disputeIs(stripe.bank.customerDisputes(charge), "lost");
    const messages = post();
    const types = messages.map(
      ({ body }) => (JSON.parse(body) as { type: string }).type,
    );
    expect(types).toEqual([
      "charge.succeeded",
      "payment_intent.succeeded",
      "checkout.session.completed",
      "refund.created",
      "refund.failed",
      "charge.dispute.created",
      "charge.dispute.closed",
    ]);
    for (const message of messages)
      expect(await hears(message)).toEqual({ ok: true, about: ref });
  });

  it("what it says is never believed: 'paid' is only a knock", async () => {
    const ref = await paid();
    const [message] = post();
    const event = JSON.parse(message.body) as {
      data: { object: Record<string, unknown> };
    };
    Object.assign(event.data.object, { amount: 1, status: "failed" });
    expect(await hears(signed(event))).toEqual({ ok: true, about: ref });
    const answer = await payments.standing(ref);
    expect(answer.ok && answer.standing.payments[0].amount).toBe(105000);
  });

  it("Booqable's: nothing to us, all of them, and no error", async () => {
    const ref = stripe.otherSoftwareIsPaid(at.mine.settings.key);
    const { payment_intent } = stripe.find("checkout.session", ref)
      .thing as unknown as { payment_intent: string };
    const { latest_charge } = stripe.find("payment_intent", payment_intent)
      .thing as unknown as { latest_charge: string };
    stripe.dashboard.refund(latest_charge, 1000);
    stripe.bank.customerDisputes(latest_charge);
    const messages = post();
    expect(messages).toHaveLength(5);
    stripe.requests.length = 0;
    for (const message of messages)
      expect(await hears(message)).toEqual({ ok: true, about: null });
    // Only a refund and a chargeback don't say themselves whose they are.
    expect(stripe.requests.map(({ call }) => call)).toEqual([LOOK, LOOK]);
    const changed = await payments.changedSince(
      new Date(stripe.clock.now() - MINUTE).toISOString(),
    );
    expect(changed).toMatchObject({ ok: true, refs: [] });
  });

  it("a payment that has no page at all, or something else: nothing to us", async () => {
    for (const object of [
      { object: "refund", id: "re_1", payment_intent: "pi_nobody" },
      { object: "refund", id: "re_2", payment_intent: null },
      { object: "payout", id: "po_1" },
      { object: "customer", id: "cus_1", metadata: { mango_reference: "x" } },
    ])
      expect(
        await hears(
          signed({ object: "event", livemode: false, data: { object } }),
        ),
      ).toEqual({ ok: true, about: null });
  });

  it("a test's message where money is real: nothing to us", async () => {
    await paid();
    const [{ body, headers }] = post();
    expect(
      await withSecrets([SECRET], true).readMessage(body, headers),
    ).toEqual({ ok: true, about: null });
  });

  it("Stripe can't be asked: no_answer, so that it is sent again", async () => {
    const ref = await paid();
    const charge = await chargeOf(ref);
    post();
    stripe.dashboard.refund(charge, 1000);
    const [message] = post();
    stripe.faults.next(LOOK, "breaks_after");
    expect(await hears(message)).toEqual(refusal("no_answer"));
    stripe.faults.next(LOOK, "limit");
    expect(await hears(message)).toEqual(refusal("busy"));
    expect(await hears(message)).toEqual({ ok: true, about: ref });
  });
});

describe("what changed since", () => {
  const ago = (ms: number) => new Date(stripe.clock.now() - ms).toISOString();

  it("asks for at most 20 kinds, and never the same twice", () => {
    expect(EVENTS.length).toBeLessThanOrEqual(20);
    expect(new Set(EVENTS).size).toBe(EVENTS.length);
  });

  it("30 days back, not a moment more", async () => {
    expect((await payments.changedSince(ago(30 * DAY))).ok).toBe(true);
    expect(await payments.changedSince(ago(30 * DAY + 1))).toEqual(
      refusal("too_long_ago"),
    );
  });

  it("a page's own event names its payment: no question for it", async () => {
    const ref = await paid();
    stripe.requests.length = 0;
    expect(await payments.changedSince(ago(MINUTE))).toMatchObject({
      refs: [ref],
    });
    expect(stripe.requests.map(({ call }) => call)).toEqual(["GET /v1/events"]);
  });

  it("a hold that ran out, and a page that closed by itself", async () => {
    const held = await paid("hold");
    stripe.clock.pass(7 * DAY);
    expect(await payments.changedSince(ago(MINUTE))).toMatchObject({
      refs: [held],
    });
  });

  it("more than one page of events is read to its end", async () => {
    const refs: string[] = [];
    for (let i = 0; i < 40; i++) refs.push(await paid());
    const answer = await payments.changedSince(ago(MINUTE));
    expect(answer.ok && [...answer.refs].sort()).toEqual(refs.sort());
  });

  it("one question fails: no half list", async () => {
    const ref = await paid();
    const charge = await chargeOf(ref);
    stripe.clock.pass(DAY);
    stripe.dashboard.refund(charge, 1000);
    stripe.faults.next(LOOK, "breaks_after");
    expect(await payments.changedSince(ago(MINUTE))).toEqual(
      refusal("no_answer"),
    );
    expect(await payments.changedSince(ago(MINUTE))).toMatchObject({
      refs: [ref],
    });
  });
});
