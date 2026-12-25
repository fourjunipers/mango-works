/**
 * One suite for every provider: the pretend one here, Stripe in its test
 * mode with part 5. A provider's test file says how its bench brings about
 * what a customer, a bank or the Dashboard does, and names what it can't
 * bring about, with the reason. Those tests are then skipped by name, never
 * silently passed.
 *
 * The numbers (§7.1 to §7.10) are the ten ways it goes wrong with real money,
 * in the plan for card payments.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type {
  Answer,
  Method,
  OpenPage,
  Payments,
  RefusalCode,
  RefusalReason,
  Standing,
} from "../src/types";
import { Books } from "./books";

export type MovingCall = "openPage" | "takeFromHold" | "letGoHold" | "refund";
export type Message = { body: string; headers: Headers };

/** What happens outside our program. */
export type Acts = {
  pays(page: string, method: Method): Promise<void>;
  /** Money arrives on a page that is paid or closed already. */
  paysAllTheSame(page: string, method: Method): Promise<void>;
  isRefused(page: string, reason: RefusalReason): Promise<void>;
  /** The customer has paid, the bank hasn't confirmed; then it does or not. */
  paysSlowly(page: string, method: Method): Promise<void>;
  bankConfirms(page: string): Promise<void>;
  bankRefuses(page: string): Promise<void>;
  minutesPass(minutes: number): Promise<void>;
  holdRunsOut(page: string): Promise<void>;
  dashboardRefund(payment: string, amount: number): Promise<void>;
  /** Card refunds wait, PromptPay ones fail at once. */
  balanceIsEmpty(): Promise<void>;
  refundNeedsCustomer(refund: string): Promise<void>;
  refundIsDone(refund: string): Promise<void>;
  refundFails(refund: string): Promise<void>;
  customerDisputes(payment: string): Promise<void>;
  disputeIsWon(dispute: string): Promise<void>;
  disputeIsLost(dispute: string): Promise<void>;
  /** The next such call gets no answer; the provider acted, or never did. */
  lineIsCut(call: MovingCall, when: "before" | "after"): Promise<void>;
  /** The next such call: the provider acts, and its answer makes no sense. */
  answerIsUnreadable(call: MovingCall): Promise<void>;
  /** A payment in our account that other software made. */
  otherSoftwareIsPaid(): Promise<string>;
  /** Every message sent since the last time, in the order sent. */
  messages(): Promise<Message[]>;
};

/**
 * Refunding by our own call: a key may not have that right (yet). Another
 * account: where there is only one, `bench.other` is never touched.
 */
export type Need = keyof Acts | "refundByCall" | "anotherAccount";

export type Bench = {
  payments: Payments;
  /** Another account at the same provider. */
  other: Payments;
  now(): number;
  /** How long a change may take to show, in milliseconds. */
  patience: number;
  acts: Acts;
};

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export function providerSuite(
  name: string,
  makeBench: () => Promise<Bench>,
  cannot: Partial<Record<Need, string>> = {},
) {
  let bench: Bench;
  let payments: Payments;
  let acts: Acts;
  let count = 0;

  /** A test that needs these acts, or a skip that says why. */
  function when(needs: Need[], title: string, run: () => Promise<void>) {
    const missing = needs.find((need) => cannot[need]);
    if (missing) it.skip(`${title} (${missing}: ${cannot[missing]})`, run);
    else it(title, run);
  }

  const id = (what: string) => `suite-${bench.now()}-${what}-${++count}`;

  function pageFor(over: Partial<OpenPage> = {}): OpenPage {
    const row = id("row");
    return {
      key: row,
      reference: row,
      kind: "payment",
      amount: 105000,
      currency: "THB",
      methods: over.kind === "hold" ? ["card"] : ["card", "promptpay"],
      closesAt: new Date(bench.now() + 31 * MINUTE).toISOString(),
      title: "Booking K7Q4AB",
      returnTo: "https://shop.example/done",
      backTo: "https://shop.example/back",
      locale: "th",
      ...over,
    };
  }

  /** The answer's standing, held to what must be true of every one. */
  function good(answer: Answer): Standing {
    if (!answer.ok) throw new Error(`refused: ${answer.code}`);
    const s = answer.standing;
    const sums = [s.asked, s.hold, s.hold?.taken, s.hold?.letGo];
    for (const p of s.payments) sums.push(p, ...p.refunds, ...p.disputes);
    for (const sum of sums)
      if (sum) expect(Number.isSafeInteger(sum.amount)).toBe(true);
    expect(s.account).toBe(payments.account.account);
    expect(s.live).toBe(false);
    expect(new Set(s.payments.map((p) => p.ref)).size).toBe(s.payments.length);
    if (s.kind === "payment") {
      expect(s.state === "paid").toBe(s.payments.length > 0);
      expect(s.payments.some((p) => p.fromHold)).toBe(false);
    } else {
      expect(s.hold !== null).toBe(
        ["held", "taken", "let_go", "ran_out"].includes(s.state),
      );
      const { hold } = s;
      // Held = taken + let go, once it has ended; and one arrival if taken.
      if (hold && s.state !== "held")
        expect((hold.taken?.amount ?? 0) + (hold.letGo?.amount ?? 0)).toBe(
          hold.amount,
        );
      expect(s.payments.map((p) => [p.fromHold, p.amount])).toEqual(
        hold?.taken ? [[true, hold.taken.amount]] : [],
      );
    }
    expect(s.page.address === null).toBe(s.state !== "awaiting_customer");
    return s;
  }

  const refusal = (code: RefusalCode) => ({ ok: false, code });
  const ask = async (page: string) => good(await payments.standing(page));

  /** Asks until it is so, as long as the bench has patience. */
  async function until(page: string, so: (s: Standing) => boolean) {
    const end = Date.now() + bench.patience;
    for (;;) {
      const s = await ask(page);
      if (so(s)) return s;
      if (Date.now() >= end)
        throw new Error(`still ${s.state}: ${JSON.stringify(s)}`);
      await new Promise((done) => setTimeout(done, 1000));
    }
  }

  const open = async (over: Partial<OpenPage> = {}) =>
    good(await payments.openPage(pageFor(over)));

  async function paid(method: Method = "card") {
    const { ref } = await open();
    await acts.pays(ref, method);
    const s = await until(ref, ({ state }) => state === "paid");
    return { ref, payment: s.payments[0] };
  }

  const smallRefund = (payment: string) => ({
    key: id("refund"),
    reference: id("wish"),
    payment,
    amount: 1,
  });

  async function held(amount = 500000) {
    const { ref } = await open({ kind: "hold", amount });
    await acts.pays(ref, "card");
    await until(ref, ({ state }) => state === "held");
    return ref;
  }

  describe(`${name}: the suite for every provider`, () => {
    beforeEach(async () => {
      bench = await makeBench();
      ({ payments, acts } = bench);
    });

    describe("paying", () => {
      it("a new page waits for the customer and names our row", async () => {
        const page = pageFor();
        const s = good(await payments.openPage(page));
        expect(s).toMatchObject({
          reference: page.reference,
          kind: "payment",
          state: "awaiting_customer",
          asked: { amount: 105000, currency: "THB" },
          payments: [],
          hold: null,
          lastRefusal: null,
        });
        expect(s.page.address).toMatch(/^https?:\/\//);
        // A provider may keep whole seconds only.
        expect(
          Math.abs(Date.parse(s.page.closesAt) - Date.parse(page.closesAt)),
        ).toBeLessThan(1000);
        expect(s.open).toEqual([
          { what: "customer_to_pay", ref: s.ref, until: s.page.closesAt },
        ]);
        expect(await ask(s.ref)).toEqual(s);
      });

      for (const method of ["card", "promptpay"] as const)
        when(["pays"], `paid once by ${method}`, async () => {
          const { ref, payment } = await paid(method);
          expect(payment).toMatchObject({
            amount: 105000,
            currency: "THB",
            method,
            fromHold: false,
            leftToRefund: 105000,
            refunds: [],
            disputes: [],
          });
          expect(payment.ref).not.toBe(ref);
          expect(Date.parse(payment.paidAt)).not.toBeNaN();
          expect((await ask(ref)).open).toEqual([]);
        });

      when(["pays", "isRefused"], "a refused card, then another", async () => {
        const { ref } = await open();
        await acts.isRefused(ref, "not_enough_money");
        const s = await until(ref, ({ lastRefusal }) => lastRefusal !== null);
        expect(s.state).toBe("awaiting_customer");
        expect(s.lastRefusal?.reason).toBe("not_enough_money");
        await acts.pays(ref, "card");
        expect(
          (await until(ref, ({ state }) => state === "paid")).payments,
        ).toHaveLength(1);
      });

      when(
        ["paysSlowly", "bankConfirms"],
        "the bank takes its time",
        async () => {
          const { ref } = await open();
          await acts.paysSlowly(ref, "promptpay");
          const s = await until(ref, ({ state }) => state === "processing");
          expect(s.open.map(({ what }) => what)).toEqual(["bank_to_confirm"]);
          expect(await payments.closePage(ref)).toEqual(refusal("being_paid"));
          await acts.bankConfirms(ref);
          await until(ref, ({ state }) => state === "paid");
        },
      );

      when(
        ["paysSlowly", "bankRefuses"],
        "the bank says no at the end",
        async () => {
          const { ref } = await open();
          await acts.paysSlowly(ref, "promptpay");
          await acts.bankRefuses(ref);
          const s = await until(ref, ({ state }) => state === "failed");
          expect(s.open).toEqual([]);
        },
      );
    });

    describe("§7.1 paid twice", () => {
      it("two tabs, one row: one page", async () => {
        const page = pageFor();
        const both = await Promise.all([
          payments.openPage(page),
          payments.openPage(page),
        ]);
        const [a, b] = both.map(good);
        expect(b.ref).toBe(a.ref);
        expect(b.page).toEqual(a.page);
      });

      when(
        ["pays"],
        "opened again after it was paid: still that page",
        async () => {
          const page = pageFor();
          const { ref } = good(await payments.openPage(page));
          await acts.pays(ref, "card");
          await until(ref, ({ state }) => state === "paid");
          const again = good(await payments.openPage(page));
          expect(again).toMatchObject({ ref, state: "paid" });
        },
      );

      it("the key for another amount: refused", async () => {
        const page = pageFor();
        good(await payments.openPage(page));
        expect(await payments.openPage({ ...page, amount: 1 })).toEqual(
          refusal("key_reused"),
        );
      });

      when(
        ["pays", "paysAllTheSame"],
        "the bank takes it twice: both are told",
        async () => {
          const { ref } = await paid("promptpay");
          await acts.paysAllTheSame(ref, "promptpay");
          const s = await until(ref, (now) => now.payments.length === 2);
          expect(s.state).toBe("paid");
          expect(s.payments.map(({ amount }) => amount)).toEqual([
            105000, 105000,
          ]);
        },
      );
    });

    describe("§7.2 closing, and paying too late", () => {
      it("closed by us: nobody can pay, and closing again is fine", async () => {
        const { ref } = await open();
        for (let i = 0; i < 2; i++)
          expect(good(await payments.closePage(ref))).toMatchObject({
            state: "canceled",
            open: [],
          });
      });

      when(["pays"], "closing a paid page: already_paid", async () => {
        const { ref } = await paid();
        expect(await payments.closePage(ref)).toEqual(refusal("already_paid"));
      });

      it("a page must live half an hour, and at most a day", async () => {
        const closing = (ms: number) =>
          payments.openPage(
            pageFor({ closesAt: new Date(bench.now() + ms).toISOString() }),
          );
        expect(await closing(20 * MINUTE)).toEqual(refusal("closes_too_soon"));
        expect(await closing(2 * DAY)).toEqual(refusal("closes_too_late"));
      });

      when(["minutesPass"], "the page closes by itself", async () => {
        const { ref } = await open();
        await acts.minutesPass(30);
        expect((await ask(ref)).state).toBe("awaiting_customer");
        await acts.minutesPass(1);
        expect(
          await until(ref, ({ state }) => state === "expired"),
        ).toMatchObject({ open: [], payments: [] });
      });

      when(
        ["minutesPass", "paysAllTheSame"],
        "money after the end is told, with its time",
        async () => {
          const { ref } = await open();
          await acts.minutesPass(40);
          expect((await ask(ref)).state).toBe("expired");
          await acts.paysAllTheSame(ref, "promptpay");
          const s = await until(ref, ({ state }) => state === "paid");
          expect(Date.parse(s.payments[0].paidAt)).toBeGreaterThan(
            Date.parse(s.page.closesAt),
          );
        },
      );
    });

    describe("§7.4 no answer: the same key, and it happened once", () => {
      for (const cut of ["before", "after"] as const) {
        when(
          ["lineIsCut"],
          `openPage, cut ${cut} the provider acted`,
          async () => {
            const page = pageFor();
            await acts.lineIsCut("openPage", cut);
            expect(await payments.openPage(page)).toEqual(refusal("no_answer"));
            const s = good(await payments.openPage(page));
            expect(good(await payments.openPage(page)).ref).toBe(s.ref);
          },
        );

        when(["lineIsCut", "pays"], `takeFromHold, cut ${cut}`, async () => {
          const ref = await held();
          const take = { key: id("take"), ref, amount: 290000 };
          await acts.lineIsCut("takeFromHold", cut);
          expect(await payments.takeFromHold(take)).toEqual(
            refusal("no_answer"),
          );
          expect((await ask(ref)).state).toBe(
            cut === "after" ? "taken" : "held",
          );
          const s = good(await payments.takeFromHold(take));
          expect(s.hold?.taken?.amount).toBe(290000);
          expect(s.payments).toHaveLength(1);
        });

        when(["lineIsCut", "pays"], `letGoHold, cut ${cut}`, async () => {
          const ref = await held();
          const letGo = { key: id("let-go"), ref };
          await acts.lineIsCut("letGoHold", cut);
          expect(await payments.letGoHold(letGo)).toEqual(refusal("no_answer"));
          expect(good(await payments.letGoHold(letGo)).state).toBe("let_go");
        });

        when(
          ["lineIsCut", "pays", "refundByCall"],
          `refund, cut ${cut}`,
          async () => {
            const { payment } = await paid();
            const refund = {
              key: id("refund"),
              reference: id("wish"),
              payment: payment.ref,
              amount: 40000,
            };
            await acts.lineIsCut("refund", cut);
            expect(await payments.refund(refund)).toEqual(refusal("no_answer"));
            const s = good(await payments.refund(refund));
            expect(s.payments[0].refunds).toHaveLength(1);
            expect(s.payments[0].leftToRefund).toBe(65000);
          },
        );
      }
    });

    describe("an answer nobody can read: not_understood, and it happened once", () => {
      when(["answerIsUnreadable"], "openPage", async () => {
        const page = pageFor();
        await acts.answerIsUnreadable("openPage");
        expect(await payments.openPage(page)).toEqual(
          refusal("not_understood"),
        );
        const s = good(await payments.openPage(page));
        expect(good(await payments.openPage(page)).ref).toBe(s.ref);
      });

      when(["answerIsUnreadable", "pays"], "takeFromHold", async () => {
        const ref = await held();
        const take = { key: id("take"), ref, amount: 290000 };
        await acts.answerIsUnreadable("takeFromHold");
        expect(await payments.takeFromHold(take)).toEqual(
          refusal("not_understood"),
        );
        expect((await ask(ref)).state).toBe("taken");
        expect(good(await payments.takeFromHold(take)).payments).toHaveLength(
          1,
        );
      });
    });

    describe("a hold", () => {
      when(["pays"], "held: no money, and a time it ends", async () => {
        const s = await ask(await held());
        expect(s).toMatchObject({
          state: "held",
          payments: [],
          hold: { amount: 500000, currency: "THB", taken: null, letGo: null },
        });
        expect(Date.parse(s.hold!.endsAt)).toBeGreaterThan(bench.now() + DAY);
        expect(s.open).toEqual([
          { what: "hold_to_settle", ref: s.hold!.ref, until: s.hold!.endsAt },
        ]);
      });

      when(["pays"], "a part taken: the rest is let go at once", async () => {
        const ref = await held();
        const s = good(
          await payments.takeFromHold({ key: id("take"), ref, amount: 290000 }),
        );
        expect(s).toMatchObject({
          state: "taken",
          hold: {
            taken: { amount: 290000 },
            letGo: { amount: 210000, why: "rest" },
          },
          payments: [{ amount: 290000, fromHold: true, method: "card" }],
          open: [],
        });
        expect(
          await payments.takeFromHold({ key: id("take"), ref, amount: 1 }),
        ).toEqual(refusal("already_taken"));
        expect(await payments.letGoHold({ key: id("let-go"), ref })).toEqual(
          refusal("already_taken"),
        );
      });

      when(["pays"], "all taken: nothing to let go", async () => {
        const ref = await held();
        const s = good(
          await payments.takeFromHold({ key: id("take"), ref, amount: 500000 }),
        );
        expect(s.hold).toMatchObject({
          taken: { amount: 500000 },
          letGo: null,
        });
      });

      when(["pays"], "more than is held: refused, and still held", async () => {
        const ref = await held();
        expect(
          await payments.takeFromHold({ key: id("take"), ref, amount: 500001 }),
        ).toEqual(refusal("too_much"));
        expect((await ask(ref)).state).toBe("held");
      });

      when(["pays"], "let go", async () => {
        const ref = await held();
        const s = good(await payments.letGoHold({ key: id("let-go"), ref }));
        expect(s).toMatchObject({
          state: "let_go",
          payments: [],
          hold: { taken: null, letGo: { amount: 500000, why: "released" } },
          open: [],
        });
        expect(
          await payments.takeFromHold({ key: id("take"), ref, amount: 1 }),
        ).toEqual(refusal("already_let_go"));
      });

      when(
        ["pays"],
        "pressed twice at once, one key: taken once, and neither hears no",
        async () => {
          const ref = await held();
          const take = { key: id("take"), ref, amount: 290000 };
          const answers = await Promise.all([
            payments.takeFromHold(take),
            payments.takeFromHold(take),
          ]);
          // The key is in use right now: that is "we don't know yet".
          for (const answer of answers)
            if (!answer.ok) expect(answer).toEqual(refusal("no_answer"));
          const s = good(await payments.takeFromHold(take));
          expect(s.hold?.taken?.amount).toBe(290000);
          expect(s.payments).toHaveLength(1);
        },
      );

      when(["pays"], "taken by two at once: once", async () => {
        const ref = await held();
        const answers = await Promise.all(
          [100000, 200000].map((amount) =>
            payments.takeFromHold({ key: id("take"), ref, amount }),
          ),
        );
        expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
        expect((await ask(ref)).payments).toHaveLength(1);
      });

      when(["pays", "holdRunsOut"], "§7.7 gone when it is needed", async () => {
        const ref = await held();
        await acts.holdRunsOut(ref);
        const s = await until(ref, ({ state }) => state === "ran_out");
        expect(s).toMatchObject({
          payments: [],
          hold: { taken: null, letGo: { amount: 500000, why: "ran_out" } },
          open: [],
        });
        for (const answer of [
          await payments.takeFromHold({ key: id("take"), ref, amount: 1 }),
          await payments.letGoHold({ key: id("let-go"), ref }),
        ])
          expect(answer).toEqual(refusal("hold_ended"));
      });

      it("nothing held, nothing to take or let go", async () => {
        const { ref } = await open();
        for (const answer of [
          await payments.takeFromHold({ key: id("take"), ref, amount: 1 }),
          await payments.letGoHold({ key: id("let-go"), ref }),
        ])
          expect(answer).toEqual(refusal("nothing_held"));
      });

      it("PromptPay can't hold: not_supported", async () => {
        expect(
          await payments.openPage(
            pageFor({ kind: "hold", methods: ["promptpay"] }),
          ),
        ).toEqual(refusal("not_supported"));
      });

      it("PromptPay takes no yen: not_supported", async () => {
        expect(
          await payments.openPage(
            pageFor({ currency: "JPY", methods: ["promptpay"] }),
          ),
        ).toEqual(refusal("not_supported"));
      });
    });

    describe("refunds", () => {
      when(
        ["pays", "dashboardRefund"],
        "one made in the Dashboard is told",
        async () => {
          const { ref, payment } = await paid();
          await acts.dashboardRefund(payment.ref, 40000);
          const s = await until(
            ref,
            (now) => now.payments[0].refunds[0]?.state === "done",
          );
          expect(s.state).toBe("paid");
          expect(s.payments[0]).toMatchObject({
            leftToRefund: 65000,
            refunds: [{ amount: 40000, currency: "THB", reference: null }],
          });
        },
      );

      when(
        ["pays", "refundByCall"],
        "by our own call, in parts, never more than was paid",
        async () => {
          const { payment } = await paid();
          const refund = (amount: number, reference = id("wish")) =>
            payments.refund({
              key: reference,
              reference,
              payment: payment.ref,
              amount,
            });
          const reference = id("wish");
          const s = good(await refund(40000, reference));
          expect(s.payments[0].refunds).toMatchObject([{ reference }]);
          expect(await refund(65001)).toEqual(refusal("too_much"));
          expect(good(await refund(65000)).payments[0].leftToRefund).toBe(0);
          expect(await refund(1)).toEqual(refusal("too_much"));
        },
      );

      when(
        ["pays", "dashboardRefund", "refundNeedsCustomer", "refundIsDone"],
        "§7.10 a PromptPay refund waits for the customer",
        async () => {
          const { ref, payment } = await paid("promptpay");
          await acts.dashboardRefund(payment.ref, 105000);
          const state = async (is: string) =>
            (await until(ref, (s) => s.payments[0].refunds[0]?.state === is))
              .open;
          const [first] = await state("pending");
          expect(first.what).toBe("refund_on_its_way");
          await acts.refundNeedsCustomer(first.ref);
          expect(await state("needs_customer")).toEqual([
            { what: "refund_needs_customer", ref: first.ref, until: null },
          ]);
          await acts.refundIsDone(first.ref);
          expect(await state("done")).toEqual([]);
        },
      );

      when(
        ["pays", "dashboardRefund", "balanceIsEmpty"],
        "§7.10 the balance is too low: a card's waits, PromptPay's fails",
        async () => {
          const card = await paid("card");
          const promptpay = await paid("promptpay");
          await acts.balanceIsEmpty();
          for (const [{ ref, payment }, state, why, left] of [
            [card, "pending", "waiting_for_balance", 65000],
            [promptpay, "failed", "balance_too_low", 105000],
          ] as const) {
            await acts.dashboardRefund(payment.ref, 40000);
            const s = await until(ref, (n) => n.payments[0].refunds.length > 0);
            expect(s.payments[0]).toMatchObject({
              leftToRefund: left,
              refunds: [{ state, why, doneAt: null }],
            });
          }
        },
      );

      when(
        ["pays", "dashboardRefund", "refundFails"],
        "§7.5 a refund fails after it was done",
        async () => {
          const { ref, payment } = await paid();
          await acts.dashboardRefund(payment.ref, 105000);
          const before = await until(
            ref,
            (s) => s.payments[0].refunds[0]?.state === "done",
          );
          const refund = before.payments[0].refunds[0].ref;
          await acts.refundFails(refund);
          const s = await until(
            ref,
            (now) => now.payments[0].refunds[0].state === "failed",
          );
          expect(s.payments[0].refunds[0].ref).toBe(refund);
          expect(s.payments[0].leftToRefund).toBe(105000);
        },
      );
    });

    it(`can${cannot.refundByCall ? "not" : ""} refund by our own call, and says so`, async () => {
      expect(payments.abilities.refund).toBe(!cannot.refundByCall);
      expect(await payments.refund(smallRefund("made_up_number"))).toEqual(
        refusal(cannot.refundByCall ? "not_supported" : "not_found"),
      );
    });

    describe("§7.8 a chargeback", () => {
      when(
        ["pays", "customerDisputes"],
        "open: the money is gone, no refund",
        async () => {
          const { ref, payment } = await paid();
          await acts.customerDisputes(payment.ref);
          const s = await until(ref, (n) => n.payments[0].disputes.length > 0);
          expect(s.payments[0]).toMatchObject({
            leftToRefund: 0,
            disputes: [
              { state: "open", withdrawn: { amount: 105000 }, returned: null },
            ],
          });
          expect(s.open).toMatchObject([{ what: "dispute_to_answer" }]);
          expect(Date.parse(s.open[0].until!)).toBeGreaterThan(bench.now());
        },
      );

      when(
        ["pays", "customerDisputes", "refundByCall"],
        "open: our refund is refused",
        async () => {
          const { ref, payment } = await paid();
          await acts.customerDisputes(payment.ref);
          await until(ref, (n) => n.payments[0].disputes.length > 0);
          expect(await payments.refund(smallRefund(payment.ref))).toEqual(
            refusal("dispute_open"),
          );
        },
      );

      for (const [end, act, returned] of [
        ["won", "disputeIsWon", { amount: 105000 }],
        ["lost", "disputeIsLost", null],
      ] as const)
        when(["pays", "customerDisputes", act], end, async () => {
          const { ref, payment } = await paid();
          await acts.customerDisputes(payment.ref);
          const { payments: now } = await until(
            ref,
            (s) => s.payments[0].disputes.length > 0,
          );
          await acts[act](now[0].disputes[0].ref);
          const s = await until(
            ref,
            (n) => n.payments[0].disputes[0].state === end,
          );
          expect(s.payments[0].disputes).toMatchObject([{ returned }]);
          expect(s.open).toEqual([]);
        });
    });

    describe("§7.9 somebody else's", () => {
      when(
        ["pays", "anotherAccount"],
        "another account's page and hold: not_found",
        async () => {
          const { ref } = await paid();
          const hold = await held();
          const { other } = bench;
          for (const answer of [
            await other.standing(ref),
            await other.closePage(ref),
            await other.takeFromHold({ key: id("x"), ref: hold, amount: 1 }),
            await other.letGoHold({ key: id("x"), ref: hold }),
          ])
            expect(answer).toEqual(refusal("not_found"));
          expect((await ask(hold)).state).toBe("held");
        },
      );

      when(
        ["pays", "refundByCall", "anotherAccount"],
        "another account's payment: not_found",
        async () => {
          const { ref, payment } = await paid();
          expect(await bench.other.refund(smallRefund(payment.ref))).toEqual(
            refusal("not_found"),
          );
          expect((await ask(ref)).payments[0].refunds).toEqual([]);
        },
      );

      when(
        ["anotherAccount"],
        "two accounts may use the same key",
        async () => {
          const page = pageFor();
          const mine = good(await payments.openPage(page));
          const theirs = await bench.other.openPage(page);
          expect(theirs.ok && theirs.standing.ref).not.toBe(mine.ref);
        },
      );

      it("a number that doesn't exist: not_found", async () => {
        expect(await payments.standing("made_up_number")).toEqual(
          refusal("not_found"),
        );
      });

      when(
        ["otherSoftwareIsPaid"],
        "other software's payment: not_ours",
        async () => {
          const ref = await acts.otherSoftwareIsPaid();
          expect(await payments.standing(ref)).toEqual(refusal("not_ours"));
        },
      );
    });

    describe("messages: a knock on the door", () => {
      when(["pays", "messages"], "one comes, and says which page", async () => {
        const { ref } = await paid();
        const about = await Promise.all(
          (await acts.messages()).map(({ body, headers }) =>
            payments.readMessage(body, headers),
          ),
        );
        expect(about).toContainEqual({ ok: true, about: ref });
      });

      when(
        ["pays", "messages", "anotherAccount"],
        "changed, unsigned or another account's: not_genuine",
        async () => {
          await paid();
          const [{ body, headers }] = await acts.messages();
          for (const answer of [
            await payments.readMessage(`${body} `, headers),
            await payments.readMessage(body, new Headers()),
            await bench.other.readMessage(body, headers),
          ])
            expect(answer).toEqual(refusal("not_genuine"));
        },
      );

      when(
        ["otherSoftwareIsPaid", "messages"],
        "about other software's payment: nothing to us",
        async () => {
          await acts.otherSoftwareIsPaid();
          for (const { body, headers } of await acts.messages())
            expect(await payments.readMessage(body, headers)).toEqual({
              ok: true,
              about: null,
            });
        },
      );
    });

    describe("what no message told us", () => {
      when(
        ["pays", "dashboardRefund", "anotherAccount"],
        "changedSince() finds the page",
        async () => {
          const { ref, payment } = await paid();
          const quiet = await paid();
          const first = await payments.changedSince(
            new Date(bench.now() - MINUTE).toISOString(),
          );
          if (!first.ok) throw new Error(first.code);
          expect(first.refs).toEqual(expect.arrayContaining([ref, quiet.ref]));
          expect(new Set(first.refs).size).toBe(first.refs.length);
          await acts.dashboardRefund(payment.ref, 40000);
          await until(ref, (s) => s.payments[0].refunds.length > 0);
          const second = await payments.changedSince(first.until);
          expect(second.ok && second.refs).toContain(ref);
          const other = await bench.other.changedSince(
            new Date(bench.now() - MINUTE).toISOString(),
          );
          expect(other.ok && other.refs).not.toContain(ref);
        },
      );

      when(
        ["pays", "minutesPass"],
        "after days without asking: stretch by stretch, nothing left out",
        async () => {
          const start = new Date(bench.now()).toISOString();
          const refs: string[] = [];
          for (const minutes of [0, 5 * 60, 60, 26 * 60, 3]) {
            await acts.minutesPass(minutes);
            refs.push((await paid()).ref);
          }
          await acts.minutesPass(7 * 60);
          const found = new Set<string>();
          let since = start;
          let calls = 0;
          while (Date.parse(since) < bench.now()) {
            const answer = await payments.changedSince(since);
            if (!answer.ok) throw new Error(answer.code);
            const read = Date.parse(answer.until) - Date.parse(since);
            expect(read).toBeGreaterThan(0);
            expect(read).toBeLessThanOrEqual(6 * 60 * MINUTE);
            answer.refs.forEach((ref) => found.add(ref));
            since = answer.until;
            calls++;
          }
          expect(calls).toBeGreaterThan(5);
          expect([...found]).toEqual(expect.arrayContaining(refs));
        },
      );

      it("a year back: too_long_ago", async () => {
        expect(
          await payments.changedSince(
            new Date(bench.now() - 365 * DAY).toISOString(),
          ),
        ).toEqual(refusal("too_long_ago"));
      });
    });

    /**
     * The eight cases of the page of states, each written into the smallest
     * books, by asking after every step and by asking only at the end.
     */
    describe("the answer is enough for the books", () => {
      type Step = (page: string) => Promise<unknown>;
      const payment = async (page: string) => (await ask(page)).payments[0];

      const refundAll: Step = async (page) => {
        await acts.dashboardRefund((await payment(page)).ref, 105000);
        await until(page, (s) => s.payments[0].refunds.length > 0);
      };
      const onRefund =
        (act: "refundNeedsCustomer" | "refundIsDone" | "refundFails"): Step =>
        async (page) =>
          acts[act]((await payment(page)).refunds[0].ref);
      const onDispute =
        (act: "disputeIsWon" | "disputeIsLost"): Step =>
        async (page) =>
          acts[act]((await payment(page)).disputes[0].ref);
      const pays =
        (method: Method): Step =>
        (page) =>
          acts.pays(page, method);
      const disputes: Step = async (page) =>
        acts.customerDisputes((await payment(page)).ref);

      const cases: {
        title: string;
        needs: (keyof Acts)[];
        hold?: true;
        steps: Step[];
        rows: [string, number][];
        /** When asking only at the end tells less: the reversal of a refund
         *  the books never had is no row at all. */
        atTheEnd?: [string, number][];
      }[] = [
        {
          title: "paid once",
          needs: ["pays"],
          steps: [pays("card")],
          rows: [["payment", 105000]],
        },
        {
          title: "paid twice",
          needs: ["pays", "paysAllTheSame"],
          steps: [
            pays("promptpay"),
            (page) => acts.paysAllTheSame(page, "promptpay"),
          ],
          rows: [
            ["payment", 105000],
            ["payment", 105000],
          ],
        },
        {
          title: "paid after the bike's hold ran out",
          needs: ["minutesPass", "paysAllTheSame"],
          steps: [
            () => acts.minutesPass(41),
            (page) => acts.paysAllTheSame(page, "promptpay"),
          ],
          rows: [["payment", 105000]],
        },
        {
          title: "a PromptPay refund that waits for the customer",
          needs: [
            "pays",
            "dashboardRefund",
            "refundNeedsCustomer",
            "refundIsDone",
          ],
          steps: [
            pays("promptpay"),
            refundAll,
            onRefund("refundNeedsCustomer"),
            onRefund("refundIsDone"),
          ],
          rows: [
            ["payment", 105000],
            ["refund", 105000],
          ],
        },
        {
          title: "a hold taken in part",
          needs: ["pays"],
          hold: true,
          steps: [
            pays("card"),
            (ref) =>
              payments.takeFromHold({ key: id("take"), ref, amount: 290000 }),
          ],
          rows: [
            ["deposit_hold", 500000],
            ["deposit_capture", 290000],
            ["deposit_release", 210000],
            ["payment", 290000],
          ],
        },
        {
          title: "a hold that ran out",
          needs: ["pays", "holdRunsOut"],
          hold: true,
          steps: [pays("card"), (page) => acts.holdRunsOut(page)],
          rows: [
            ["deposit_hold", 500000],
            ["deposit_release", 500000],
          ],
        },
        {
          title: "a refund that failed after it was recorded",
          needs: ["pays", "dashboardRefund", "refundFails"],
          steps: [pays("card"), refundAll, onRefund("refundFails")],
          rows: [
            ["payment", 105000],
            ["refund", 105000],
            ["reversal", 105000],
          ],
          atTheEnd: [["payment", 105000]],
        },
        {
          title: "a chargeback, lost",
          needs: ["pays", "customerDisputes", "disputeIsLost"],
          steps: [pays("card"), disputes, onDispute("disputeIsLost")],
          rows: [
            ["payment", 105000],
            ["chargeback", 105000],
          ],
        },
        {
          title: "a chargeback, won",
          needs: ["pays", "customerDisputes", "disputeIsWon"],
          steps: [pays("card"), disputes, onDispute("disputeIsWon")],
          rows: [
            ["payment", 105000],
            ["chargeback", 105000],
            ["reversal", 105000],
          ],
        },
      ];

      for (const { title, needs, hold, steps, rows, atTheEnd } of cases)
        when(needs, title, async () => {
          const page = pageFor(hold ? { kind: "hold", amount: 500000 } : {});
          const { ref } = good(await payments.openPage(page));
          const { reference, kind, amount, currency } = page;
          const { account } = payments.account;
          const row = {
            account,
            reference,
            live: false,
            kind,
            amount,
            currency,
          };
          const watching = new Books(row);
          for (const step of steps) {
            const before = JSON.stringify(await ask(ref));
            await step(ref);
            const s = await until(ref, (now) => JSON.stringify(now) !== before);
            // Told twice, it writes once.
            watching.level(s);
            watching.level(s);
          }
          expect(watching.plain).toEqual(rows);

          const late = new Books(row);
          late.level(await ask(ref));
          expect(late.plain).toEqual(atTheEnd ?? rows);
          expect([...watching.redLines, ...late.redLines]).toEqual([]);
        });
    });
  });
}
