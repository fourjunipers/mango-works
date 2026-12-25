/**
 * Stands in for Stripe on this computer: a `fetch` behind Stripe's own
 * library, so what is sent and read is what would go over the line. Its
 * answers have the shape Stripe's pages show (read 25 December 2026); the
 * address is beside each. ASSUMED marks what no page says: only the trial in
 * Stripe's test mode can show it.
 *
 * It plays the customer, the bank, the Dashboard, other software in the same
 * account, and what goes wrong on the line. Nothing happens by chance.
 */
import Stripe from "stripe";
import { API_VERSION } from "../../src/stripe/calls";
import type { Method, RefusalReason } from "../../src/types";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Fields a test looks at are checked against the library's own types. */
type Session = Pick<
  Stripe.Checkout.Session,
  | "id"
  | "object"
  | "created"
  | "expires_at"
  | "livemode"
  | "mode"
  | "status"
  | "payment_status"
  | "url"
  | "amount_total"
  | "currency"
  | "client_reference_id"
  | "metadata"
  | "payment_method_types"
  | "locale"
> & { payment_intent: string | null };
type Intent = Pick<
  Stripe.PaymentIntent,
  | "id"
  | "object"
  | "created"
  | "livemode"
  | "amount"
  | "amount_capturable"
  | "amount_received"
  | "currency"
  | "capture_method"
  | "status"
  | "canceled_at"
  | "cancellation_reason"
  | "metadata"
> & {
  latest_charge: string | null;
  last_payment_error: {
    type: string;
    code: string;
    charge?: string;
    payment_method: { created: number };
  } | null;
};
type Charge = Pick<
  Stripe.Charge,
  | "id"
  | "object"
  | "created"
  | "livemode"
  | "amount"
  | "amount_captured"
  | "amount_refunded"
  | "captured"
  | "currency"
  | "disputed"
  | "failure_code"
  | "metadata"
  | "paid"
  | "refunded"
  | "status"
> & {
  payment_intent: string;
  balance_transaction: string | null;
  outcome: { type: string; reason: string | null } | null;
  payment_method_details: {
    type: string;
    card?: { capture_before?: number };
    promptpay?: { reference: string | null };
  };
};
type Refund = Pick<
  Stripe.Refund,
  | "id"
  | "object"
  | "created"
  | "amount"
  | "currency"
  | "failure_reason"
  | "metadata"
  | "pending_reason"
  | "reason"
  | "status"
> & {
  charge: string;
  payment_intent: string;
  balance_transaction: string | null;
};
type BalanceTransaction = Pick<
  Stripe.BalanceTransaction,
  "id" | "object" | "created" | "amount" | "currency" | "type"
>;
type Dispute = Pick<
  Stripe.Dispute,
  "id" | "object" | "created" | "amount" | "currency" | "livemode" | "status"
> & {
  charge: string;
  payment_intent: string;
  evidence_details: { due_by: number | null };
  balance_transactions: BalanceTransaction[];
};
type Thing = Session | Intent | Charge | Refund | Dispute | BalanceTransaction;
type Event = {
  id: string;
  object: "event";
  api_version: string;
  created: number;
  livemode: boolean;
  type: string;
  data: { object: Thing };
};
type Params = { [name: string]: string | Params };

/** What goes wrong with the next request to an address. */
export type Fault =
  /** No answer ever comes; Stripe never heard us, or it acted. */
  | "cut_before"
  | "cut_after"
  /** The line breaks with an error. */
  | "breaks_after"
  /** https://docs.stripe.com/rate-limits : 429, nothing done */
  | "limit"
  /** https://docs.stripe.com/error-low-level : a 500, acted or not */
  | "error_500_after"
  /** 401 and 403: https://docs.stripe.com/api/errors */
  | "key_unknown"
  | "key_may_not"
  /** 402, "the parameters were valid but the request failed" (the same
   *  pages); what happened just before it may be the reason. */
  | { failed: () => void }
  | { slow: number }
  /** Something happens in the moment before Stripe acts. */
  | { meanwhile: () => void }
  /** The answer comes with a hole, or a word nobody knows. */
  | { spoil: (answer: Record<string, unknown>) => void };

export type StandInMessage = { body: string; headers: Headers };

class Refused extends Error {
  constructor(
    readonly status: number,
    readonly error: Record<string, unknown>,
    /** https://docs.stripe.com/api/idempotent_requests */
    readonly remembered = false,
  ) {
    super(String(error.message ?? error.code));
  }
}

const invalid = (code: string, param?: string, remembered = false) =>
  new Refused(
    400,
    {
      type: "invalid_request_error",
      code,
      param,
      message: "Full of things nobody may read: Anna Example",
    },
    remembered,
  );

/** What `openPage` may send: https://docs.stripe.com/api/checkout/sessions/create */
const CREATE = [
  "adaptive_pricing",
  "allowed_payment_method_types",
  "cancel_url",
  "client_reference_id",
  "expires_at",
  "line_items",
  "locale",
  "metadata",
  "mode",
  "payment_intent_data",
  "success_url",
];

function wrongTest(why: string): never {
  throw new Error(`Stand-in for Stripe: ${why}`);
}

/** `a[b][0]=c`, as Stripe's library writes it. */
function read(text: string): Params {
  const all: Params = {};
  for (const [name, value] of new URLSearchParams(text)) {
    const path = name.split(/[[\]]+/).filter(Boolean);
    let at = all;
    for (const step of path.slice(0, -1)) at = (at[step] ??= {}) as Params;
    at[path.at(-1)!] = value;
  }
  return all;
}

const list = (value: string | Params | undefined) =>
  Object.values((value ?? {}) as Record<string, string>);

export function newStandIn({ now: start }: { now: string }) {
  let now = Date.parse(start);
  const seconds = (time = now) => Math.floor(time / 1000);
  let numbers = 0;
  const number = (kind: string) =>
    `${kind}_standin${String(++numbers).padStart(6, "0")}`;

  /** One Stripe account. Nothing in it can be seen with another's key. */
  function newAccount(key: string, messageSecret: string) {
    return {
      key,
      messageSecrets: [messageSecret],
      balanceIsEmpty: false,
      things: new Map<string, Thing>(),
      events: [] as Event[],
      post: [] as StandInMessage[],
      keys: new Map<
        string,
        { asked: string; status: number; body: string } | "in use"
      >(),
    };
  }
  type Account = ReturnType<typeof newAccount>;
  const accounts: Account[] = [];
  const faults: { call: string; fault: Fault }[] = [];
  const requests: {
    call: string;
    headers: Headers;
    params: Params;
  }[] = [];

  const all = <T extends Thing>(account: Account, kind: T["object"]) =>
    // Newest first, as every list of Stripe's.
    [...account.things.values()]
      .filter((thing): thing is T => thing.object === kind)
      .reverse();

  function get<T extends Thing>(
    account: Account,
    kind: T["object"],
    id: string,
  ): T {
    const thing = account.things.get(id);
    if (thing?.object !== kind)
      throw new Refused(404, {
        type: "invalid_request_error",
        code: "resource_missing",
        param: "id",
        message: `No such ${kind}: '${id}'`,
      });
    return thing as T;
  }

  function add<T extends Thing>(account: Account, thing: T): T {
    account.things.set(thing.id, thing);
    return thing;
  }

  /** https://docs.stripe.com/api/events/object and /webhooks/signature */
  function tell(account: Account, type: string, thing: Thing, at = now) {
    const event: Event = {
      id: number("evt"),
      object: "event",
      api_version: API_VERSION,
      created: seconds(at),
      livemode: false,
      type,
      data: { object: structuredClone(thing) },
    };
    account.events.unshift(event);
    const body = JSON.stringify(event, null, 2);
    account.post.push({
      body,
      headers: new Headers({
        "stripe-signature": sign(body, account.messageSecrets),
      }),
    });
  }

  /** While a secret is changed, one signature for each of the two. */
  const sign = (payload: string, secrets: string[]) =>
    secrets
      .map((secret) =>
        Stripe.webhooks.generateTestHeaderString({
          payload,
          secret,
          timestamp: seconds(),
        }),
      )
      .reduce((header, next) => `${header},${next.split(",")[1]}`);

  const moves = (amount: number, type: string, at = now): BalanceTransaction =>
    ({
      id: number("txn"),
      object: "balance_transaction",
      created: seconds(at),
      amount,
      currency: "thb",
      type: type as BalanceTransaction["type"],
    }) satisfies BalanceTransaction;

  // Time --------------------------------------------------------------------
  function timeTells() {
    for (const account of accounts) {
      for (const session of all<Session>(account, "checkout.session"))
        if (session.status === "open" && seconds() >= session.expires_at)
          expire(account, session, session.expires_at * 1000);
      for (const charge of all<Charge>(account, "charge")) {
        const ends = charge.payment_method_details.card?.capture_before;
        const intent = get<Intent>(
          account,
          "payment_intent",
          charge.payment_intent,
        );
        if (intent.status === "requires_capture" && ends && seconds() >= ends)
          release(account, intent, "expired", ends * 1000);
      }
    }
  }

  function expire(account: Account, session: Session, at = now) {
    session.status = "expired";
    session.url = null;
    tell(account, "checkout.session.expired", session, at);
  }

  /** https://docs.stripe.com/payments/place-a-hold-on-a-payment-method */
  function release(
    account: Account,
    intent: Intent,
    reason: Intent["cancellation_reason"],
    at = now,
  ) {
    const charge = get<Charge>(account, "charge", intent.latest_charge!);
    Object.assign(intent, {
      status: "canceled",
      cancellation_reason: reason,
      canceled_at: seconds(at),
      amount_capturable: 0,
    } satisfies Partial<Intent>);
    releasePart(account, charge, charge.amount, reason === "expired", at);
    tell(account, "payment_intent.canceled", intent, at);
  }

  /**
   * ASSUMED: what a hold lets go stands on the charge as a refund without a
   * movement of money. Stripe's pages name the reason
   * `expired_uncaptured_charge` and say no more.
   */
  function releasePart(
    account: Account,
    charge: Charge,
    amount: number,
    ranOut: boolean,
    at = now,
  ) {
    charge.amount_refunded += amount;
    charge.refunded = charge.amount_refunded === charge.amount;
    add<Refund>(account, {
      id: number("re"),
      object: "refund",
      created: seconds(at),
      amount,
      currency: charge.currency,
      charge: charge.id,
      payment_intent: charge.payment_intent,
      balance_transaction: null,
      failure_reason: undefined,
      metadata: {},
      pending_reason: undefined,
      reason: ranOut ? "expired_uncaptured_charge" : null,
      status: "succeeded",
    });
  }

  // The addresses we call ------------------------------------------------------
  function createSession(account: Account, params: Params): Session {
    const strange = Object.keys(params).find((name) => !CREATE.includes(name));
    if (strange) throw invalid("parameter_unknown", strange);
    const expiresAt = Number(params.expires_at);
    // "It can be anywhere from 30 minutes to 24 hours after creation."
    if (expiresAt < seconds() + 30 * 60 || expiresAt > seconds() + 24 * 3600)
      throw invalid("", "expires_at");
    const { payment_intent_data: payment, line_items: items } = params as {
      payment_intent_data: Params;
      line_items: Params;
    };
    const price = (items[0] as Params).price_data as Params;
    const methods = list(params.allowed_payment_method_types);
    if (
      methods.includes("promptpay") &&
      (payment.capture_method === "manual" || price.currency !== "thb")
    )
      throw invalid("", "allowed_payment_method_types");
    if (!price.product_data) throw invalid("parameter_missing", "line_items");
    // https://docs.stripe.com/currencies : 10 baht at least
    if (Number(price.unit_amount) < 1000) throw invalid("amount_too_small");
    const id = number("cs_test");
    const session = add<Session>(account, {
      id,
      object: "checkout.session",
      created: seconds(),
      expires_at: expiresAt,
      livemode: false,
      mode: "payment",
      status: "open",
      payment_status: "unpaid",
      url: `https://checkout.stripe.com/c/pay/${id}`,
      amount_total: Number(price.unit_amount),
      currency: String(price.currency),
      client_reference_id: (params.client_reference_id as string) ?? null,
      metadata: (params.metadata as Record<string, string>) ?? {},
      payment_method_types: methods,
      locale: params.locale as Session["locale"],
      // Made when the customer begins to pay:
      // https://docs.stripe.com/payments/checkout/how-checkout-works
      payment_intent: null,
    });
    plans.set(id, {
      manual: payment.capture_method === "manual",
      metadata: (payment.metadata as Record<string, string>) ?? {},
    });
    return session;
  }
  const plans = new Map<
    string,
    { manual: boolean; metadata: Record<string, string> }
  >();

  /** https://docs.stripe.com/api/payment_intents/capture */
  function capture(account: Account, intent: Intent, params: Params) {
    if (intent.status !== "requires_capture")
      throw invalid("payment_intent_unexpected_state", undefined, true);
    const amount = Number(params.amount_to_capture ?? intent.amount);
    if (amount > intent.amount_capturable)
      throw invalid("amount_too_large", "amount_to_capture");
    const charge = get<Charge>(account, "charge", intent.latest_charge!);
    Object.assign(intent, {
      status: "succeeded",
      amount_received: amount,
      amount_capturable: 0,
    } satisfies Partial<Intent>);
    Object.assign(charge, {
      captured: true,
      amount_captured: amount,
      balance_transaction: add(account, moves(amount, "charge")).id,
    } satisfies Partial<Charge>);
    const rest = charge.amount - amount;
    if (rest > 0) releasePart(account, charge, rest, false);
    tell(account, "charge.captured", charge);
    tell(account, "payment_intent.succeeded", intent);
    return intent;
  }

  /** https://docs.stripe.com/api/payment_intents/cancel */
  function cancel(account: Account, intent: Intent, params: Params) {
    if (intent.status !== "requires_capture")
      throw invalid("payment_intent_unexpected_state", undefined, true);
    release(
      account,
      intent,
      params.cancellation_reason as Intent["cancellation_reason"],
    );
    return intent;
  }

  /** https://docs.stripe.com/expand */
  function expanded(account: Account, thing: Thing, names: string[]) {
    const copy = structuredClone(thing) as unknown as Record<string, unknown>;
    for (const name of names)
      if (typeof copy[name] === "string")
        copy[name] = structuredClone(account.things.get(copy[name]));
    return copy;
  }

  /** https://docs.stripe.com/api/pagination */
  function paged(
    account: Account,
    url: string,
    things: (Thing | Event)[],
    params: Params,
  ) {
    const after = things.findIndex(({ id }) => id === params.starting_after);
    const rest = things.slice(after + 1);
    const limit = Number(params.limit ?? 10);
    const names = list(params.expand).map((name) => name.replace("data.", ""));
    return {
      object: "list",
      url,
      has_more: rest.length > limit,
      data: rest
        .slice(0, limit)
        .map((thing) =>
          thing.object === "event"
            ? thing
            : expanded(account, thing as Thing, names),
        ),
    };
  }

  function answer(
    account: Account,
    method: string,
    path: string,
    params: Params,
  ): unknown {
    timeTells();
    const [, name, id, verb] =
      /^\/v1\/(checkout\/sessions|payment_intents|charges|refunds|disputes|events)(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(
        path,
      ) ?? wrongTest(`nobody may call ${method} ${path}`);
    const call = [method, name, id && "one", verb].filter(Boolean).join(" ");
    const ofPayment = (thing: { payment_intent: string | null }) =>
      params.payment_intent === undefined ||
      thing.payment_intent === params.payment_intent;
    const lists = (things: (Thing | Event)[]) =>
      paged(account, path, things, params);

    switch (call) {
      case "POST checkout/sessions":
        return createSession(account, params);
      case "GET checkout/sessions":
        return lists(
          all<Session>(account, "checkout.session").filter(ofPayment),
        );
      case "GET checkout/sessions one":
        return expanded(
          account,
          get<Session>(account, "checkout.session", id),
          list(params.expand),
        );
      case "POST checkout/sessions one expire": {
        const session = get<Session>(account, "checkout.session", id);
        if (session.status !== "open") throw invalid("");
        expire(account, session);
        return session;
      }
      case "POST payment_intents one capture":
        return capture(
          account,
          get<Intent>(account, "payment_intent", id),
          params,
        );
      case "POST payment_intents one cancel":
        return cancel(
          account,
          get<Intent>(account, "payment_intent", id),
          params,
        );
      case "GET charges":
        return lists(all<Charge>(account, "charge").filter(ofPayment));
      case "GET refunds":
        return lists(all<Refund>(account, "refund").filter(ofPayment));
      case "GET disputes":
        return lists(all<Dispute>(account, "dispute").filter(ofPayment));
      case "GET events": {
        const types = list(params.types);
        // "You may pass up to 20 types", for 30 days back.
        if (types.length > 20) throw invalid("", "types");
        const { gte, lte } = (params.created ?? {}) as Params;
        const from = Math.max(Number(gte ?? 0), seconds(now - 30 * DAY));
        return lists(
          account.events.filter(
            ({ type, created }) =>
              types.includes(type) &&
              created >= from &&
              created <= Number(lte ?? Infinity),
          ),
        );
      }
      default:
        // Refunds and payouts too: our key has no such right.
        throw new Refused(403, {
          type: "invalid_request_error",
          code: "more_permissions_required_for_application",
          message: `The provided key does not have the rights for ${call}`,
        });
    }
  }

  // The line -----------------------------------------------------------------------
  const never = () => new Promise<never>(() => {});
  const json = (status: number, body: string, headers = {}) =>
    new Response(body, {
      status,
      headers: {
        "content-type": "application/json",
        "request-id": number("req"),
        ...headers,
      },
    });
  const errorOf = (status: number, error: Record<string, unknown>) =>
    json(status, JSON.stringify({ error }));

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.host !== "api.stripe.com") wrongTest(`a call to ${url.host}`);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const params = read(method === "GET" ? url.search : String(init?.body));
    const call = `${method} ${url.pathname.replace(/\/(cs|pi)_[^/]+/, "/:id")}`;
    requests.push({ call, headers, params });
    const at = faults.findIndex((fault) => fault.call === call);
    const fault = at < 0 ? undefined : faults.splice(at, 1)[0].fault;

    const account = accounts.find(
      ({ key }) => headers.get("authorization") === `Bearer ${key}`,
    );
    if (!account || fault === "key_unknown")
      return errorOf(401, {
        type: "invalid_request_error",
        message: `Invalid API Key provided: ${headers.get("authorization")}`,
      });
    if (fault === "key_may_not")
      return errorOf(403, {
        type: "invalid_request_error",
        code: "more_permissions_required_for_application",
      });
    if (fault === "limit")
      return errorOf(429, {
        type: "invalid_request_error",
        code: "rate_limit",
      });
    if (fault === "cut_before") return never();
    if (typeof fault === "object" && "meanwhile" in fault) fault.meanwhile();

    // https://docs.stripe.com/api/idempotent_requests
    const key = method === "POST" ? headers.get("idempotency-key") : null;
    const asked = JSON.stringify([url.pathname, params]);
    const before = key ? account.keys.get(key) : undefined;
    if (before === "in use")
      return errorOf(409, {
        type: "idempotency_error",
        code: "idempotency_key_in_use",
      });
    if (before) {
      if (before.asked !== asked)
        return errorOf(400, { type: "idempotency_error" });
      return json(before.status, before.body, {
        "idempotent-replayed": "true",
      });
    }
    if (key) account.keys.set(key, "in use");
    const remember = (status: number, body: string) =>
      key && account.keys.set(key, { asked, status, body });

    // Never at once: a second press can come while the first is on its way.
    await new Promise<void>((done) =>
      typeof fault === "object" && "slow" in fault
        ? void setTimeout(done, fault.slow)
        : void setImmediate(done),
    );
    try {
      if (typeof fault === "object" && "failed" in fault) {
        fault.failed();
        throw new Refused(402, { type: "card_error" }, true);
      }
      const said = structuredClone(
        answer(account, method, url.pathname, params),
      ) as Record<string, unknown>;
      if (fault === "error_500_after") {
        // The 500 itself is remembered with the key.
        const body = JSON.stringify({ error: { type: "api_error" } });
        remember(500, body);
        return json(500, body);
      }
      if (typeof fault === "object" && "spoil" in fault) fault.spoil(said);
      const body = JSON.stringify(said);
      remember(200, body);
      if (fault === "cut_after") return never();
      if (fault === "breaks_after") throw new TypeError("fetch failed");
      return json(200, body);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (key) account.keys.delete(key);
      if (error.remembered)
        remember(error.status, JSON.stringify({ error: error.error }));
      return errorOf(error.status, error.error);
    }
  };

  // The world outside --------------------------------------------------------------
  function find<T extends Thing>(kind: T["object"], id: string) {
    timeTells();
    for (const account of accounts) {
      const thing = account.things.get(id);
      if (thing?.object === kind) return { account, thing: thing as T };
    }
    return wrongTest(`no ${kind} ${id}`);
  }

  const intentOf = (account: Account, session: Session): Intent => {
    if (session.payment_intent)
      return get<Intent>(account, "payment_intent", session.payment_intent);
    const { manual, metadata } = plans.get(session.id)!;
    const intent = add<Intent>(account, {
      id: number("pi"),
      object: "payment_intent",
      created: seconds(),
      livemode: false,
      amount: session.amount_total!,
      amount_capturable: 0,
      amount_received: 0,
      currency: session.currency!,
      capture_method: manual ? "manual" : "automatic",
      status: "requires_payment_method",
      canceled_at: null,
      cancellation_reason: null,
      latest_charge: null,
      last_payment_error: null,
      metadata,
    });
    session.payment_intent = intent.id;
    return intent;
  };

  /** https://docs.stripe.com/api/charges/object */
  function newCharge(
    account: Account,
    intent: Intent,
    method: Method,
    over: Partial<Charge>,
  ): Charge {
    const charge = add<Charge>(account, {
      id: number("ch"),
      object: "charge",
      created: seconds(),
      livemode: false,
      amount: intent.amount,
      amount_captured: 0,
      amount_refunded: 0,
      captured: false,
      currency: intent.currency,
      disputed: false,
      failure_code: null,
      // A copy of the payment's: https://docs.stripe.com/metadata
      metadata: { ...intent.metadata },
      paid: false,
      refunded: false,
      status: "pending",
      payment_intent: intent.id,
      balance_transaction: null,
      outcome: null,
      payment_method_details:
        method === "card"
          ? { type: "card", card: {} }
          : { type: "promptpay", promptpay: { reference: null } },
      ...over,
    });
    intent.latest_charge = charge.id;
    return charge;
  }

  const arrived = (account: Account, amount: number): Partial<Charge> => ({
    status: "succeeded",
    paid: true,
    captured: true,
    amount_captured: amount,
    balance_transaction: add(account, moves(amount, "charge")).id,
    outcome: { type: "authorized", reason: null },
  });

  function pays(ref: string, method: Method, allTheSame = false) {
    const { account, thing: session } = find<Session>("checkout.session", ref);
    if (session.status !== "open" && !allTheSame)
      wrongTest("nobody can pay on this page any more");
    const intent = intentOf(account, session);
    if (intent.capture_method === "manual") {
      // The hold's end: https://docs.stripe.com/api/charges/object
      // (payment_method_details.card.capture_before)
      const charge = newCharge(account, intent, "card", {
        status: "succeeded",
        paid: true,
        outcome: { type: "authorized", reason: null },
        payment_method_details: {
          type: "card",
          card: { capture_before: seconds(now + 7 * DAY) },
        },
      });
      intent.status = "requires_capture";
      intent.amount_capturable = intent.amount;
      session.status = "complete";
      session.url = null;
      tell(account, "charge.succeeded", charge);
      tell(account, "payment_intent.amount_capturable_updated", intent);
      tell(account, "checkout.session.completed", session);
      return;
    }
    const charge = newCharge(
      account,
      intent,
      method,
      arrived(account, intent.amount),
    );
    intent.status = "succeeded";
    intent.amount_received += intent.amount;
    tell(account, "charge.succeeded", charge);
    tell(account, "payment_intent.succeeded", intent);
    // ASSUMED, with `allTheSame`: that a second or a late payment stands as
    // one more charge under the same payment, and that an expired page stays
    // expired. Stripe's pages don't say.
    if (session.status !== "open") return;
    session.status = "complete";
    session.payment_status = "paid";
    session.url = null;
    tell(account, "checkout.session.completed", session);
  }

  function isRefused(ref: string, reason: RefusalReason) {
    const { account, thing: session } = find<Session>("checkout.session", ref);
    const intent = intentOf(account, session);
    const code =
      reason === "not_confirmed"
        ? "payment_intent_authentication_failure"
        : "card_declined";
    const declined = reason === "declined" ? "stolen_card" : reason;
    // https://docs.stripe.com/declines/codes ; without the customer's yes
    // there is no charge at all.
    const charge =
      reason === "not_confirmed"
        ? null
        : newCharge(account, intent, "card", {
            status: "failed",
            failure_code: "card_declined",
            outcome: {
              type: "issuer_declined",
              reason:
                declined === "not_enough_money"
                  ? "insufficient_funds"
                  : declined,
            },
          });
    intent.last_payment_error = {
      type: charge ? "card_error" : "invalid_request_error",
      code,
      ...(charge && { charge: charge.id }),
      payment_method: { created: seconds() },
    };
    tell(account, "payment_intent.payment_failed", intent);
  }

  /** https://docs.stripe.com/payments/checkout/fulfillment, "delayed" */
  function paysSlowly(ref: string, method: Method) {
    const { account, thing: session } = find<Session>("checkout.session", ref);
    const intent = intentOf(account, session);
    newCharge(account, intent, method, {});
    intent.status = "processing";
    session.status = "complete";
    session.url = null;
    tell(account, "payment_intent.processing", intent);
    tell(account, "checkout.session.completed", session);
  }

  function bankSays(ref: string, yes: boolean) {
    const { account, thing: session } = find<Session>("checkout.session", ref);
    const intent = intentOf(account, session);
    const charge = get<Charge>(account, "charge", intent.latest_charge!);
    Object.assign(
      charge,
      yes
        ? arrived(account, intent.amount)
        : ({
            status: "failed",
            failure_code: "generic_decline",
          } satisfies Partial<Charge>),
    );
    intent.status = yes ? "succeeded" : "requires_payment_method";
    if (yes) session.payment_status = "paid";
    tell(
      account,
      `payment_intent.${yes ? "succeeded" : "payment_failed"}`,
      intent,
    );
    tell(
      account,
      `checkout.session.async_payment_${yes ? "succeeded" : "failed"}`,
      session,
    );
  }

  /** https://docs.stripe.com/refunds */
  function dashboardRefund(ref: string, amount: number): string {
    const { account, thing: charge } = find<Charge>("charge", ref);
    if (amount > charge.amount_captured - charge.amount_refunded)
      wrongTest("the Dashboard refuses: too much");
    const card = charge.payment_method_details.type === "card";
    const empty = account.balanceIsEmpty;
    const refund = add<Refund>(account, {
      id: number("re"),
      object: "refund",
      created: seconds(),
      amount,
      currency: charge.currency,
      charge: charge.id,
      payment_intent: charge.payment_intent,
      balance_transaction: empty
        ? null
        : add(account, moves(-amount, "refund")).id,
      metadata: {},
      reason: "requested_by_customer",
      status:
        card && !empty ? "succeeded" : !card && empty ? "failed" : "pending",
      ...(card && empty && { pending_reason: "insufficient_funds" }),
      ...(!card && empty && { failure_reason: "insufficient_funds" }),
      ...(!card && !empty && { pending_reason: "processing" }),
    } as Refund);
    if (refund.status !== "failed") charge.amount_refunded += amount;
    charge.refunded = charge.amount_refunded === charge.amount;
    tell(account, "refund.created", refund);
    return refund.id;
  }

  function refundIs(
    ref: string,
    status: "requires_action" | "succeeded" | "failed" | "canceled",
    failure_reason?: string,
  ) {
    const { account, thing: refund } = find<Refund>("refund", ref);
    refund.status = status;
    delete refund.pending_reason;
    if (failure_reason) refund.failure_reason = failure_reason;
    if (status === "failed" || status === "canceled")
      get<Charge>(account, "charge", refund.charge).amount_refunded -=
        refund.amount;
    tell(
      account,
      status === "failed" ? "refund.failed" : "refund.updated",
      refund,
    );
  }

  /** https://docs.stripe.com/disputes/how-disputes-work */
  function customerDisputes(ref: string, warning = false): string {
    const { account, thing: charge } = find<Charge>("charge", ref);
    const dispute = add<Dispute>(account, {
      id: number("du"),
      object: "dispute",
      created: seconds(),
      livemode: false,
      amount: charge.amount_captured,
      currency: charge.currency,
      status: warning ? "warning_needs_response" : "needs_response",
      charge: charge.id,
      payment_intent: charge.payment_intent,
      evidence_details: { due_by: seconds(now + 7 * DAY) },
      balance_transactions: warning
        ? []
        : [moves(-charge.amount_captured, "adjustment")],
    });
    charge.disputed = true;
    tell(account, "charge.dispute.created", dispute);
    return dispute.id;
  }

  function disputeIs(ref: string, status: Dispute["status"]) {
    const { account, thing: dispute } = find<Dispute>("dispute", ref);
    dispute.status = status;
    if (status === "won")
      dispute.balance_transactions.push(moves(dispute.amount, "adjustment"));
    const ended = ["won", "lost", "warning_closed"].includes(status);
    tell(account, `charge.dispute.${ended ? "closed" : "updated"}`, dispute);
  }

  /** Booqable, say: a payment in the same account without our mark. */
  function otherSoftwareIsPaid(key: string): string {
    const account = accounts.find((one) => one.key === key)!;
    const session = createSession(account, {
      mode: "payment",
      expires_at: String(seconds(now + DAY)),
      allowed_payment_method_types: { 0: "card" },
      payment_intent_data: { metadata: { order: "4711" } },
      metadata: { order: "4711" },
      client_reference_id: "4711",
      line_items: {
        0: {
          price_data: {
            currency: "thb",
            unit_amount: "99900",
            product_data: { name: "Not ours" },
          },
        },
      },
    });
    pays(session.id, "card");
    return session.id;
  }

  return {
    fetch,
    addAccount(key: string, messageSecret: string) {
      const account = newAccount(key, messageSecret);
      accounts.push(account);
      return account;
    },
    clock: {
      now: () => now,
      pass(milliseconds: number) {
        now += milliseconds;
        timeTells();
      },
    },
    faults: {
      /** `call` as "POST /v1/checkout/sessions/:id/expire". */
      next: (call: string, fault: Fault) => void faults.push({ call, fault }),
      left: () => faults.length,
    },
    requests,
    find,
    sign,
    customer: { pays, isRefused, paysSlowly },
    bank: { says: bankSays, refundIs, customerDisputes, disputeIs },
    dashboard: {
      refund: dashboardRefund,
      takeFromHold(ref: string, amount: number) {
        const { account, thing } = find<Intent>("payment_intent", ref);
        capture(account, thing, { amount_to_capture: String(amount) });
      },
      letGoHold(ref: string) {
        const { account, thing } = find<Intent>("payment_intent", ref);
        release(account, thing, "requested_by_customer");
      },
    },
    otherSoftwareIsPaid,
  };
}

export type StandIn = ReturnType<typeof newStandIn>;
