import { createHmac } from "node:crypto";
import { clientFor, namedAccount } from "../client";
import type { Facts, FactsAnswer, Provider } from "../provider";
import { refusePretendOnRealSite } from "../site";
import { standingOf } from "../standing";
import type {
  Abilities,
  Dispute,
  Method,
  Money,
  OpenPage,
  PageState,
  PaymentAccount,
  Payments,
  Refund,
  Refusal,
  RefusalCode,
  RefusalReason,
} from "../types";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** As Stripe's: a page's life, a key's, a hold's, and the list of changes. */
const PAGE_AT_LEAST = 30 * MINUTE;
const PAGE_AT_MOST = DAY;
const KEYS_KEPT = DAY;
const HOLD_LASTS = 7 * DAY;
const CHANGES_KEPT = 30 * DAY;
/** The most that one question about changes reads. */
const STRETCH = DAY / 4;
const DISPUTE_ANSWER = 7 * DAY;

/**
 * What goes wrong with the next call of a name. A test says which and when;
 * nothing here happens by chance.
 */
export type Fault =
  /** No answer ever comes; the provider never heard us, or it acted. */
  | "line_cut_before"
  | "line_cut_after"
  /** The same, as an error full of things nobody may read. */
  | "error_before"
  | "error_after"
  /** It acted, and what it answers can't be read. */
  | "unreadable"
  /** Refused, and nothing happened. */
  | { refuse: RefusalCode }
  /** This happens in the moment before the provider acts. */
  | { meanwhile: () => void }
  /** The provider has the call and its key, and takes this long to act. */
  | { whileOnItsWay: () => Promise<void> };

export type Call = Exclude<keyof Provider, "abilities">;

/** How the messages about the next change travel. */
export type Delivery = "twice" | "never" | { lateMinutes: number };

export type SentMessage = { account: string; body: string; headers: Headers };

type Paid = Facts["payments"][number];
type Page = {
  account: string;
  ref: string;
  /** Null: made by other software, without our mark. */
  reference: string | null;
  kind: "payment" | "hold";
  asked: Money;
  methods: Method[];
  openedAt: number;
  closesAt: number;
  closed: "canceled" | "expired" | "failed" | null;
  processing: Method | null;
  lastRefusal: Facts["lastRefusal"];
  payments: Paid[];
  hold: Facts["hold"];
};

const refused = (code: RefusalCode): Refusal => ({ ok: false, code });
const iso = (time: number) => new Date(time).toISOString();

/** What a real provider's error can hold. All of it made up. */
function dirtyError() {
  const text = `No such key: ${["rk", "live", "PretendOnly"].join("_")}; card 4242424242424242; Anna Example`;
  return Object.assign(new Error(text), { raw: { message: text } });
}

/** A mistake in a test, not a provider's answer. */
function wrongTest(why: string): never {
  throw new Error(`Pretend world: ${why}`);
}

export type WorldOptions = {
  /** Where its clock starts; it then stands still until a test moves it.
   *  Left out: the real time, which runs. */
  now?: string;
  abilities?: Partial<Abilities>;
  answerWithinMs?: number;
};

/**
 * A provider with its customers, its bank and its Dashboard, all in memory.
 * It keeps to a real one's rules (a page lives 30 minutes to a day, a key is
 * remembered for a day, a hold ends after seven) and goes wrong in every way
 * a real one can, when a test says so. Never real money: `live` is false.
 */
export function newPretendWorld(options: WorldOptions = {}) {
  refusePretendOnRealSite();

  const abilities: Abilities = {
    card: true,
    promptpay: true,
    hold: true,
    takePart: true,
    refund: true,
    ...options.abilities,
  };

  // The clock ---------------------------------------------------------------
  const standsStill = options.now !== undefined;
  let moved = standsStill ? Date.parse(options.now!) : 0;
  const now = () => (standsStill ? moved : Date.now() + moved);

  // What the provider remembers ----------------------------------------------
  const pages = new Map<string, Page>();
  const keys = new Map<
    string,
    { at: number; asked: string; refusal: Refusal | null; page: string }
  >();
  /** Keys of calls the provider is at right now. */
  const inUse = new Set<string>();
  const changes: { at: number; page: Page }[] = [];
  const post: { due: number; message: SentMessage }[] = [];
  const deliveries: Delivery[] = [];
  const faults = new Map<Call, Fault[]>();
  const emptyBalances = new Set<string>();
  let numbers = 0;

  /** Our own row's id is in it, so a new process makes no old number. */
  const number = (what: string, reference: string | null) =>
    `pretend_${what}_${++numbers}_${(reference ?? "other").slice(0, 100)}`;

  const signature = (account: string, body: string) =>
    createHmac("sha256", `pretend:${account}`).update(body).digest("hex");

  /** Something moved on this page: note it, and send a message. */
  function touch(page: Page, at = now()) {
    changes.push({ at, page });
    const body = JSON.stringify({ message: ++numbers, about: page.ref });
    const headers = { "pretend-signature": signature(page.account, body) };
    const delivery = deliveries.shift();
    const times =
      delivery === "never"
        ? []
        : delivery === "twice"
          ? [at, at]
          : [at + (delivery?.lateMinutes ?? 0) * MINUTE];
    for (const due of times)
      post.push({
        due,
        message: { account: page.account, body, headers: new Headers(headers) },
      });
  }

  // How a page stands ----------------------------------------------------------
  function pageState(page: Page): PageState {
    if (page.processing) return "processing";
    return page.closed ?? "awaiting_customer";
  }

  function holdState(page: Page) {
    const { hold } = page;
    if (!hold) return pageState(page);
    if (hold.taken) return "taken";
    if (!hold.letGo) return "held";
    return hold.letGo.why === "ran_out" ? "ran_out" : "let_go";
  }

  const isPayable = (page: Page) =>
    page.payments.length === 0 &&
    !page.hold &&
    pageState(page) === "awaiting_customer";

  function factsOf(page: Page): Facts {
    const common = {
      ref: page.ref,
      reference: page.reference ?? "",
      account: page.account,
      live: false,
      asked: page.asked,
      openedAt: iso(page.openedAt),
      page: {
        address: isPayable(page) ? `https://pretend.invalid/${page.ref}` : null,
        closesAt: iso(page.closesAt),
      },
      lastRefusal: page.lastRefusal,
      payments: page.payments,
    };
    // A copy: nobody outside can change what the provider remembers.
    return structuredClone<Facts>(
      page.kind === "hold"
        ? { ...common, kind: "hold", state: holdState(page), hold: page.hold }
        : {
            ...common,
            kind: "payment",
            state: page.payments.length > 0 ? "paid" : pageState(page),
            hold: null,
          },
    );
  }

  const stands = (page: Page): FactsAnswer => ({
    ok: true,
    facts: factsOf(page),
  });

  /** Pages close and holds end by themselves, at their own time. */
  function timeTells() {
    for (const page of pages.values()) {
      if (isPayable(page) && now() >= page.closesAt) {
        page.closed = "expired";
        touch(page, page.closesAt);
      }
      if (page.hold && holdState(page) === "held") {
        const ends = Date.parse(page.hold.endsAt);
        if (now() >= ends) {
          page.hold.letGo = {
            amount: page.hold.amount,
            at: iso(ends),
            why: "ran_out",
          };
          touch(page, ends);
        }
      }
    }
  }

  // What moves money ------------------------------------------------------------
  function moneyArrives(page: Page, method: Method, money: Money) {
    page.processing = null;
    page.payments.push({
      ...money,
      ref: number("payment", page.reference),
      method,
      paidAt: iso(now()),
      fromHold: false,
      refunds: [],
      disputes: [],
    });
  }

  function take(page: Page, amount: number): Refusal | null {
    const ended = notHeld(page);
    if (ended) return ended;
    const hold = page.hold!;
    if (amount > hold.amount) return refused("too_much");
    if (amount < hold.amount && !abilities.takePart)
      return refused("not_supported");
    const at = iso(now());
    hold.taken = { amount, at };
    const rest = hold.amount - amount;
    if (rest > 0) hold.letGo = { amount: rest, at, why: "rest" };
    page.payments.push({
      amount,
      currency: hold.currency,
      ref: hold.ref,
      method: "card",
      paidAt: at,
      fromHold: true,
      refunds: [],
      disputes: [],
    });
    touch(page);
    return null;
  }

  function letGo(page: Page): Refusal | null {
    const ended = notHeld(page);
    if (ended) return ended;
    page.hold!.letGo = {
      amount: page.hold!.amount,
      at: iso(now()),
      why: "released",
    };
    touch(page);
    return null;
  }

  function notHeld(page: Page): Refusal | null {
    if (!page.hold) return refused("nothing_held");
    if (page.hold.taken) return refused("already_taken");
    if (page.hold.letGo?.why === "ran_out") return refused("hold_ended");
    if (page.hold.letGo) return refused("already_let_go");
    return null;
  }

  function giveBack(
    page: Page,
    payment: Paid,
    amount: number,
    reference: string | null,
  ): Refusal | null {
    if (payment.disputes.some(({ state }) => state === "open"))
      return refused("dispute_open");
    const { leftToRefund } = standingOf(factsOf(page)).payments.find(
      ({ ref }) => ref === payment.ref,
    )!;
    if (amount > leftToRefund) return refused("too_much");
    const at = iso(now());
    const empty = emptyBalances.has(page.account);
    const card = payment.method === "card";
    const refund: Refund = {
      ref: number("refund", reference ?? page.reference),
      reference,
      amount,
      currency: payment.currency,
      askedAt: at,
      // A card's is done at once; PromptPay's takes its way through a bank.
      state: card && !empty ? "done" : !card && empty ? "failed" : "pending",
      doneAt: card && !empty ? at : null,
      why: !empty ? null : card ? "waiting_for_balance" : "balance_too_low",
    };
    payment.refunds.push(refund);
    touch(page);
    return null;
  }

  // The eight calls --------------------------------------------------------------
  /** One call: the site is asked, time has passed, and a fault may be due. */
  async function call<T>(name: Call, act: () => T | Refusal, key?: string) {
    refusePretendOnRealSite();
    // Not `busy`: the first call with this key may be moving the money.
    if (key && inUse.has(key)) return refused("no_answer");
    const fault = faults.get(name)?.shift();
    if (fault === "line_cut_before") return new Promise<never>(() => {});
    if (fault === "error_before") throw dirtyError();
    if (typeof fault === "object" && "refuse" in fault)
      return refused(fault.refuse);
    if (typeof fault === "object" && "meanwhile" in fault) fault.meanwhile();
    if (typeof fault === "object" && "whileOnItsWay" in fault) {
      if (key) inUse.add(key);
      await fault.whileOnItsWay().finally(() => key && inUse.delete(key));
    }
    timeTells();
    const answer = act();
    if (fault === "line_cut_after") return new Promise<never>(() => {});
    if (fault === "error_after") throw dirtyError();
    if (fault === "unreadable") return refused("not_understood");
    return answer;
  }

  function providerFor(account: string): Provider {
    /** This account's page, or why not. Another account's doesn't exist. */
    function found(ref: string): Page | Refusal {
      const page = pages.get(ref);
      if (page?.account !== account) return refused("not_found");
      return page.reference === null ? refused("not_ours") : page;
    }

    const keyOf = (key: string) => JSON.stringify([account, key]);

    /**
     * The same key: what was answered the first time, a refusal too. The
     * page itself is told as it stands now.
     */
    function once(
      name: Call,
      { key, ...asked }: { key: string },
      act: () => Page | Refusal,
    ): FactsAnswer {
      const id = keyOf(key);
      const text = JSON.stringify([name, asked]);
      const before = keys.get(id);
      if (before && now() - before.at < KEYS_KEPT) {
        if (before.asked !== text) return refused("key_reused");
        return before.refusal ?? stands(pages.get(before.page)!);
      }
      const page = act();
      const refusal = "ok" in page ? page : null;
      keys.set(id, {
        at: now(),
        asked: text,
        refusal,
        page: "ok" in page ? "" : page.ref,
      });
      return "ok" in page ? page : stands(page);
    }

    const onPage = (ref: string, act: (page: Page) => Refusal | null) => () => {
      const page = found(ref);
      return "ok" in page ? page : (act(page) ?? page);
    };

    return {
      abilities,

      openPage: (input) =>
        call(
          "openPage",
          () => once("openPage", input, () => open(input)),
          keyOf(input.key),
        ),

      closePage: (ref) =>
        call("closePage", (): FactsAnswer => {
          const page = found(ref);
          if ("ok" in page) return page;
          if (page.payments.length > 0 || page.hold)
            return refused("already_paid");
          if (page.processing) return refused("being_paid");
          if (!page.closed) {
            page.closed = "canceled";
            touch(page);
          }
          return stands(page);
        }),

      standing: (ref) =>
        call("standing", (): FactsAnswer => {
          const page = found(ref);
          return "ok" in page ? page : stands(page);
        }),

      takeFromHold: (input) =>
        call(
          "takeFromHold",
          () =>
            once(
              "takeFromHold",
              input,
              onPage(input.ref, (page) => take(page, input.amount)),
            ),
          keyOf(input.key),
        ),

      letGoHold: (input) =>
        call(
          "letGoHold",
          () => once("letGoHold", input, onPage(input.ref, letGo)),
          keyOf(input.key),
        ),

      refund: (input) =>
        call(
          "refund",
          () =>
            once("refund", input, () => {
              const at = find(({ ref }) => ref === input.payment);
              if (at?.page.account !== account) return refused("not_found");
              if (at.page.reference === null) return refused("not_ours");
              return (
                giveBack(at.page, at.payment, input.amount, input.reference) ??
                at.page
              );
            }),
          keyOf(input.key),
        ),

      readMessage: (body, headers) =>
        call("readMessage", () => {
          if (headers.get("pretend-signature") !== signature(account, body))
            return refused("not_genuine");
          const page = found((JSON.parse(body) as { about: string }).about);
          return { ok: true as const, about: "ok" in page ? null : page.ref };
        }),

      changedSince: (since) =>
        call("changedSince", () => {
          const from = Date.parse(since);
          if (from < now() - CHANGES_KEPT) return refused("too_long_ago");
          const until = Math.min(from + STRETCH, now());
          const refs = changes
            .filter(({ at }) => at >= from && at <= until)
            .filter(({ page }) => page.account === account)
            .filter(({ page }) => page.reference !== null)
            .map(({ page }) => page.ref);
          return {
            ok: true as const,
            refs: [...new Set(refs)],
            until: iso(until),
          };
        }),
    };

    function open(input: OpenPage): Page | Refusal {
      const { kind, amount, currency, methods, reference } = input;
      if (
        methods.includes("promptpay") &&
        (kind === "hold" || currency !== "THB")
      )
        return refused("not_supported");
      const closesAt = Date.parse(input.closesAt);
      if (closesAt < now() + PAGE_AT_LEAST) return refused("closes_too_soon");
      if (closesAt > now() + PAGE_AT_MOST) return refused("closes_too_late");
      return newPage({
        account,
        reference,
        kind,
        asked: { amount, currency },
        methods,
        closesAt,
      });
    }
  }

  function newPage(
    given: Pick<
      Page,
      "account" | "reference" | "kind" | "asked" | "methods" | "closesAt"
    >,
  ): Page {
    const page: Page = {
      ...given,
      ref: number("page", given.reference),
      openedAt: now(),
      closed: null,
      processing: null,
      lastRefusal: null,
      payments: [],
      hold: null,
    };
    pages.set(page.ref, page);
    touch(page);
    return page;
  }

  // The world outside ------------------------------------------------------------
  function find(so: (payment: Paid) => boolean) {
    for (const page of pages.values())
      for (const payment of page.payments)
        if (so(payment)) return { page, payment };
  }

  function thePage(ref: string): Page {
    timeTells();
    return pages.get(ref) ?? wrongTest(`no page ${ref}`);
  }

  function payablePage(ref: string): Page {
    const page = thePage(ref);
    if (!isPayable(page)) wrongTest("nobody can pay on this page any more");
    return page;
  }

  function mustWork(refusal: Refusal | null) {
    if (refusal) wrongTest(`the Dashboard refuses: ${refusal.code}`);
  }

  return {
    /** The provider, for one account of this world. */
    paymentsFor(account: PaymentAccount): Payments {
      refusePretendOnRealSite();
      const named = namedAccount(account);
      return clientFor(named, providerFor(named.account), options);
    },

    clock: {
      now,
      minutesPass(minutes: number) {
        moved += minutes * MINUTE;
        timeTells();
      },
    },

    faults: {
      next(name: Call, ...inTurn: Fault[]) {
        faults.set(name, [...(faults.get(name) ?? []), ...inTurn]);
      },
      /** Faults that never came: a test that expected them is wrong. */
      left: () => [...faults.values()].flat().length + deliveries.length,
    },

    messages: {
      /** How the messages about the next changes travel, one each. */
      next(...inTurn: Delivery[]) {
        deliveries.push(...inTurn);
      },
      /** What has arrived since the last time, in the order it arrived. */
      arrived(): SentMessage[] {
        timeTells();
        post.sort((a, b) => a.due - b.due);
        const due = post.filter((p) => p.due <= now()).length;
        return post.splice(0, due).map(({ message }) => message);
      },
    },

    customer: {
      /**
       * Pays, or places the hold. `allTheSame`: the bank takes the money
       * though the page is paid or closed. `amount`, `currency`: other money
       * than was asked for.
       */
      pays(
        ref: string,
        how: { method: Method; allTheSame?: true } & Partial<Money>,
      ) {
        const page = how.allTheSame ? thePage(ref) : payablePage(ref);
        const { method, amount, currency } = how;
        if (!page.methods.includes(method)) wrongTest(`no ${method} here`);
        const money = {
          amount: amount ?? page.asked.amount,
          currency: currency ?? page.asked.currency,
        };
        if (page.kind === "hold") {
          if (page.hold) wrongTest("this page has its hold already");
          page.hold = {
            ...money,
            ref: number("hold", page.reference),
            placedAt: iso(now()),
            endsAt: iso(now() + HOLD_LASTS),
            taken: null,
            letGo: null,
          };
        } else moneyArrives(page, method, money);
        touch(page);
      },
      isRefused(ref: string, reason: RefusalReason) {
        const page = payablePage(ref);
        page.lastRefusal = { at: iso(now()), reason };
        touch(page);
      },
      paysSlowly(ref: string, method: Method) {
        const page = payablePage(ref);
        page.processing = method;
        touch(page);
      },
    },

    bank: {
      confirms(ref: string) {
        const page = thePage(ref);
        moneyArrives(
          page,
          page.processing ?? wrongTest("nothing to confirm"),
          page.asked,
        );
        touch(page);
      },
      refuses(ref: string) {
        const page = thePage(ref);
        if (!page.processing) wrongTest("nothing to refuse");
        page.processing = null;
        page.closed = "failed";
        touch(page);
      },
      balance(account: string, is: "empty" | "fine") {
        if (is === "empty") emptyBalances.add(account);
        else emptyBalances.delete(account);
      },
      /** A refund goes on, or fails: also one that was done. */
      refund(
        ref: string,
        state: Exclude<Refund["state"], "pending">,
        why: Refund["why"] = null,
      ) {
        const at = find(({ refunds }) => refunds.some((r) => r.ref === ref));
        const refund = at?.payment.refunds.find((r) => r.ref === ref);
        if (!at || !refund) return wrongTest(`no refund ${ref}`);
        refund.state = state;
        refund.why = why;
        // As with Stripe, a failed refund no longer says it had been done.
        refund.doneAt = state === "done" ? iso(now()) : null;
        touch(at.page);
      },
      /** The customer's bank takes the money back; a warning takes nothing. */
      dispute(
        ref: string,
        {
          amount,
          warning = false,
        }: { amount?: number; warning?: boolean } = {},
      ): string {
        const at = find((payment) => payment.ref === ref);
        if (!at) return wrongTest(`no payment ${ref}`);
        const time = iso(now());
        const sum = amount ?? at.payment.amount;
        const dispute: Dispute = {
          ref: number("dispute", at.page.reference),
          amount: sum,
          currency: at.payment.currency,
          state: warning ? "warning" : "open",
          openedAt: time,
          answerBy: iso(now() + DISPUTE_ANSWER),
          withdrawn: warning ? null : { amount: sum, at: time },
          returned: null,
        };
        at.payment.disputes.push(dispute);
        touch(at.page);
        return dispute.ref;
      },
      disputeIsAnswered: (ref: string) =>
        onDispute(ref, (dispute) => {
          dispute.answerBy = null;
        }),
      disputeEnds: (ref: string, state: "won" | "lost") =>
        onDispute(ref, (dispute) => {
          dispute.state = state;
          dispute.answerBy = null;
          if (state === "won" && dispute.withdrawn)
            dispute.returned = {
              amount: dispute.withdrawn.amount,
              at: iso(now()),
            };
        }),
    },

    /** The shop's own people, on the provider's site. */
    dashboard: {
      refund(ref: string, amount: number) {
        const at = find((payment) => payment.ref === ref);
        if (!at) return wrongTest(`no payment ${ref}`);
        mustWork(giveBack(at.page, at.payment, amount, null));
      },
      takeFromHold: (ref: string, amount: number) =>
        mustWork(take(thePage(ref), amount)),
      letGoHold: (ref: string) => mustWork(letGo(thePage(ref))),
    },

    /** Other software on the same account: payments without our mark. */
    otherSoftware: {
      isPaid(account: string, money: Money): string {
        const page = newPage({
          account,
          reference: null,
          kind: "payment",
          asked: money,
          methods: ["card"],
          closesAt: now() + DAY,
        });
        moneyArrives(page, "card", money);
        touch(page);
        return page.ref;
      },
    },
  };

  function onDispute(ref: string, change: (dispute: Dispute) => void) {
    const at = find(({ disputes }) => disputes.some((d) => d.ref === ref));
    const dispute = at?.payment.disputes.find((d) => d.ref === ref);
    if (!at || !dispute) return wrongTest(`no dispute ${ref}`);
    change(dispute);
    touch(at.page);
  }
}

export type PretendWorld = ReturnType<typeof newPretendWorld>;
