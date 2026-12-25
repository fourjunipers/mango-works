/**
 * What only the pretend provider is asked: that it goes wrong exactly when
 * told to, in each of the ways of the plan's chapter 7, and that it never
 * runs where money is real. What every provider must do is in the suite
 * (suite.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Books } from "../../tests/books";
import { compare, paymentsFor } from "../index";
import type { Answer, OpenPage, Payments } from "../types";
import { newPretendWorld, pretendWorld, type PretendWorld } from "./index";
import type { Call } from "./world";

const NOW = "2027-01-10T04:00:00.000Z";
const at = (minutes: number) =>
  new Date(Date.parse(NOW) + minutes * 60_000).toISOString();
const mine = { provider: "pretend", account: "acct_a" } as const;

const page: OpenPage = {
  key: "row-1",
  reference: "row-1",
  kind: "payment",
  amount: 105000,
  currency: "THB",
  methods: ["card", "promptpay"],
  closesAt: at(31),
  title: "Booking K7Q4AB",
  returnTo: "https://shop.example/done",
  backTo: "https://shop.example/back",
  locale: "en",
};
/** Our own row of that page. */
const row = {
  account: "acct_a",
  reference: "row-1",
  live: false,
  kind: "payment",
  amount: 105000,
  currency: "THB",
} as const;
const holdPage: OpenPage = {
  ...page,
  kind: "hold",
  amount: 500000,
  methods: ["card"],
};

let world: PretendWorld;
let payments: Payments;
beforeEach(() => {
  world = newPretendWorld({ now: NOW, answerWithinMs: 20 });
  payments = world.paymentsFor(mine);
});
afterEach(() => {
  vi.unstubAllEnvs();
  // A fault that never came would be a test that proves nothing.
  expect(world.faults.left()).toBe(0);
});

const good = (answer: Answer) => {
  if (!answer.ok) throw new Error(`refused: ${answer.code}`);
  return answer.standing;
};
const refusal = (code: string) => ({ ok: false, code });
const ask = async (ref: string) => good(await payments.standing(ref));

async function paid(method: "card" | "promptpay" = "card") {
  const { ref } = good(await payments.openPage(page));
  world.customer.pays(ref, { method });
  return { ref, payment: (await ask(ref)).payments[0].ref };
}
async function held() {
  const { ref } = good(await payments.openPage(holdPage));
  world.customer.pays(ref, { method: "card" });
  return ref;
}

describe("never where the real provider is meant", () => {
  const real = [
    ["nothing is set", { PAYMENTS_ENVIRONMENT: undefined }],
    ["the site is live", { PAYMENTS_ENVIRONMENT: "live" }],
    ["its papers are real", { PAPERS_ENVIRONMENT: "live" }],
    ["a real key lies there", { ANY_NAME: "rk_live_MadeUp" }],
  ] as [string, Record<string, string | undefined>][];
  const stub = (env: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  };
  const notHere = expect.objectContaining({ code: "pretend_not_here" });

  it.each(real)("%s: no way to one", (_, env) => {
    stub(env);
    expect(() => paymentsFor(mine)).toThrow(notHere);
    expect(() => newPretendWorld()).toThrow(notHere);
    expect(() => pretendWorld()).toThrow(notHere);
    expect(() => world.paymentsFor(mine)).toThrow(notHere);
  });

  it.each(real)("%s: one made before refuses every call", async (_, env) => {
    const { ref } = await paid();
    stub(env);
    for (const call of [
      () => payments.openPage(page),
      () => payments.closePage(ref),
      () => payments.standing(ref),
      () => payments.takeFromHold({ key: "k", ref, amount: 1 }),
      () => payments.letGoHold({ key: "k", ref }),
      () =>
        payments.refund({ key: "k", reference: "w", payment: ref, amount: 1 }),
      () => payments.readMessage("{}", new Headers()),
      () => payments.changedSince(NOW),
    ])
      await expect(call()).rejects.toThrow(notHere);
  });

  it("and its money reads as a test's: wrong_site", async () => {
    const { ref } = await paid();
    expect(compare(await ask(ref), { ...row, live: true })).toEqual({
      write: false,
      wrong: ["wrong_site"],
    });
  });
});

describe("paymentsFor()", () => {
  it("reaches the shared world, by the real time", async () => {
    const shared = paymentsFor({ provider: "pretend", account: "acct_shared" });
    const closesAt = new Date(Date.now() + 31 * 60_000).toISOString();
    const { ref } = good(await shared.openPage({ ...page, closesAt }));
    pretendWorld().customer.pays(ref, { method: "card" });
    expect(good(await shared.standing(ref)).state).toBe("paid");
  });
});

describe("nothing by chance", () => {
  it("the same steps twice give the same answers, numbers and all", async () => {
    const run = async () => {
      world = newPretendWorld({ now: NOW, answerWithinMs: 20 });
      payments = world.paymentsFor(mine);
      const { ref, payment } = await paid();
      world.dashboard.refund(payment, 1);
      return [await ask(ref), world.messages.arrived().map(({ body }) => body)];
    };
    expect(await run()).toEqual(await run());
  });

  it("what a caller does to an answer changes nothing at the provider", async () => {
    const { ref } = await paid();
    const before = structuredClone(await ask(ref));
    const mineToSpoil = await ask(ref);
    mineToSpoil.payments[0].amount = 1;
    mineToSpoil.asked.amount = 1;
    expect(await ask(ref)).toEqual(before);
  });
});

describe("§7.2 paid at the last moment", () => {
  it.each([
    [30.99, "paid"],
    [31, "expired"],
  ])("after %d minutes: %s", async (minutes, state) => {
    const { ref } = good(await payments.openPage(page));
    world.clock.minutesPass(minutes);
    const pay = () => world.customer.pays(ref, { method: "card" });
    if (state === "paid") pay();
    else expect(pay).toThrow();
    expect((await ask(ref)).state).toBe(state);
  });

  it("paid in the moment we close it: already_paid", async () => {
    const { ref } = good(await payments.openPage(page));
    world.faults.next("closePage", {
      meanwhile: () => world.customer.pays(ref, { method: "promptpay" }),
    });
    expect(await payments.closePage(ref)).toEqual(refusal("already_paid"));
    expect((await ask(ref)).payments).toHaveLength(1);
  });

  it("paid after we closed it", async () => {
    const { ref } = good(await payments.openPage(page));
    good(await payments.closePage(ref));
    world.customer.pays(ref, { method: "promptpay", allTheSame: true });
    expect(await ask(ref)).toMatchObject({ state: "paid", open: [] });
  });
});

describe("§7.3 messages late, twice, in the wrong order, never", () => {
  /** Opened, paid, given back, and the refund fails: four messages. */
  async function story(books: Books | null) {
    const { ref } = good(await payments.openPage(page));
    const step = async (act: () => void) => {
      act();
      if (books) await hear(books);
    };
    await step(() => world.customer.pays(ref, { method: "card" }));
    const [{ ref: payment }] = (await ask(ref)).payments;
    await step(() => world.dashboard.refund(payment, 105000));
    const [{ refunds }] = (await ask(ref)).payments;
    await step(() =>
      world.bank.refund(refunds[0].ref, "failed", "bank_refused"),
    );
    return ref;
  }
  /** What our site does with a knock: it asks. */
  async function hear(books: Books) {
    let heard = 0;
    for (const { body, headers } of world.messages.arrived()) {
      const read = await payments.readMessage(body, headers);
      if (!read.ok || !read.about) throw new Error("not read");
      books.level(await ask(read.about));
      heard++;
    }
    return heard;
  }
  const all = [
    ["payment", 105000],
    ["refund", 105000],
    ["reversal", 105000],
  ];

  it("in time", async () => {
    const books = new Books(row);
    await story(books);
    expect(books.plain).toEqual(all);
  });

  it("each twice: the same books", async () => {
    world.messages.next("twice", "twice", "twice", "twice");
    const books = new Books(row);
    await story(books);
    expect(books.plain).toEqual(all);
  });

  it("twice means the same message, two times", async () => {
    world.messages.next("twice");
    good(await payments.openPage(page));
    const [first, second, ...rest] = world.messages.arrived();
    expect(second).toEqual(first);
    expect(rest).toEqual([]);
  });

  it("the first one last: heard in the wrong order, the same books", async () => {
    world.messages.next({ lateMinutes: 3 }, { lateMinutes: 2 });
    const { ref } = await paid();
    expect(world.messages.arrived()).toEqual([]);
    world.dashboard.refund((await ask(ref)).payments[0].ref, 105000);
    world.clock.minutesPass(3);
    const arrived = world.messages.arrived();
    const order = arrived.map(({ body }) => JSON.parse(body).message as number);
    expect(order).toHaveLength(3);
    expect(order).toEqual([...order].sort((a, b) => b - a));
    const books = new Books(row);
    for (const { body, headers } of arrived) {
      const read = await payments.readMessage(body, headers);
      books.level(await ask(read.ok ? read.about! : ""));
      // Right from the first one on, whichever it was.
      expect(books.plain).toEqual(all.slice(0, 2));
    }
  });

  it("late: nothing, then all of it", async () => {
    world.messages.next({ lateMinutes: 5 }, { lateMinutes: 5 });
    await paid();
    const books = new Books(row);
    world.clock.minutesPass(4);
    expect(await hear(books)).toBe(0);
    world.clock.minutesPass(1);
    expect(await hear(books)).toBe(2);
    expect(books.plain).toEqual([["payment", 105000]]);
  });

  it("never: the timer's question finds the page", async () => {
    world.messages.next("never", "never", "never", "never");
    const books = new Books(row);
    const ref = await story(books);
    expect(books.rows).toEqual([]);
    const changed = await payments.changedSince(NOW);
    expect(changed).toMatchObject({ ok: true, refs: [ref] });
    books.level(await ask(ref));
    // The refund came and went unseen: our books never had it.
    expect(books.plain).toEqual([["payment", 105000]]);
  });
});

describe("§7.4 no answer, and refusals", () => {
  const calls = {
    openPage: () => payments.openPage({ ...page, key: "k", reference: "r2" }),
    closePage: (ref) => payments.closePage(ref),
    standing: (ref) => payments.standing(ref),
    takeFromHold: (ref) =>
      payments.takeFromHold({ key: "k", ref, amount: 290000 }),
    letGoHold: (ref) => payments.letGoHold({ key: "k", ref }),
    refund: (payment) =>
      payments.refund({ key: "k", reference: "w", payment, amount: 1 }),
    readMessage: () => payments.readMessage("{}", new Headers()),
    changedSince: () => payments.changedSince(NOW),
  } satisfies Record<Call, (ref: string) => Promise<{ ok: boolean }>>;
  const moving = ["openPage", "takeFromHold", "letGoHold", "refund"] as const;

  /** What the call is about, made ready. */
  const readyFor = async (call: Call) => {
    if (call === "takeFromHold" || call === "letGoHold") return held();
    if (call === "refund") return (await paid()).payment;
    return good(await payments.openPage(page)).ref;
  };

  it.each(Object.keys(calls) as Call[])(
    "%s: a time-out, and an error full of secrets: no_answer",
    async (call) => {
      const ref = await readyFor(call);
      world.faults.next(
        call,
        "line_cut_before",
        "error_before",
        "line_cut_after",
        "error_after",
      );
      for (let i = 0; i < 4; i++)
        expect(await calls[call](ref)).toEqual(refusal("no_answer"));
    },
  );

  it.each(Object.keys(calls) as Call[])(
    "%s: a refusal, then it works or is refused for its own reason",
    async (call) => {
      const ref = await readyFor(call);
      world.faults.next(call, { refuse: "busy" }, { refuse: "not_allowed" });
      expect(await calls[call](ref)).toEqual(refusal("busy"));
      expect(await calls[call](ref)).toEqual(refusal("not_allowed"));
      expect(await calls[call](ref)).toMatchObject(
        call === "readMessage" ? refusal("not_genuine") : { ok: true },
      );
    },
  );

  it.each(moving)(
    "%s: cut before, nothing moved; cut after, it did",
    async (call) => {
      const ref = await readyFor(call);
      const moved = async () => {
        const answer = await payments.changedSince(at(1));
        if (!answer.ok) throw new Error(answer.code);
        return answer.refs.length;
      };
      world.clock.minutesPass(1);
      world.faults.next(call, "line_cut_before", "line_cut_after");
      await calls[call](ref);
      expect(await moved()).toBe(0);
      await calls[call](ref);
      expect(await moved()).toBe(1);
    },
  );

  it.each(moving)(
    "%s: it acted, and its answer can't be read: once, all the same",
    async (call) => {
      const ref = await readyFor(call);
      world.faults.next(call, "unreadable");
      expect(await calls[call](ref)).toEqual(refusal("not_understood"));
      expect((await calls[call](ref)).ok).toBe(true);
    },
  );

  it("a real no is remembered under its key; a new key asks again", async () => {
    const ref = await held();
    const take = (key: string, amount: number) =>
      payments.takeFromHold({ key, ref, amount });
    expect(await take("k", 500001)).toEqual(refusal("too_much"));
    expect(await take("k", 500001)).toEqual(refusal("too_much"));
    expect(await take("k", 500000)).toEqual(refusal("key_reused"));
    expect((await take("k2", 500000)).ok).toBe(true);
  });

  it("pressed again while the first is on its way: no_answer, never busy", async () => {
    const ref = await held();
    const take = { key: "k", ref, amount: 290000 };
    let second: Answer | undefined;
    world.faults.next("takeFromHold", {
      whileOnItsWay: async () => {
        second = await payments.takeFromHold(take);
      },
    });
    const first = await payments.takeFromHold(take);
    expect(second).toEqual(refusal("no_answer"));
    expect(good(first).hold?.taken?.amount).toBe(290000);
    const again = good(await payments.takeFromHold(take));
    expect(again.payments).toHaveLength(1);
  });

  it("after a day the key is forgotten: ask first, the wish is there", async () => {
    const { ref, payment } = await paid();
    const refund = { key: "k", reference: "wish-1", payment, amount: 40000 };
    world.faults.next("refund", "line_cut_after");
    expect(await payments.refund(refund)).toEqual(refusal("no_answer"));
    world.clock.minutesPass(24 * 60);
    expect((await ask(ref)).payments[0].refunds).toMatchObject([
      { reference: "wish-1", state: "done" },
    ]);
    // Sent blind, it gives back twice, as a real one would.
    const twice = good(await payments.refund(refund));
    expect(twice.payments[0].refunds).toHaveLength(2);
  });
});

describe("§7.6 given back twice", () => {
  it("in the Dashboard, while we ask for the same: too_much", async () => {
    const { payment } = await paid();
    world.faults.next("refund", {
      meanwhile: () => world.dashboard.refund(payment, 105000),
    });
    expect(
      await payments.refund({
        key: "k",
        reference: "w",
        payment,
        amount: 105000,
      }),
    ).toEqual(refusal("too_much"));
  });
});

describe("§7.7 the hold", () => {
  it.each([
    [7 * 24 * 60 - 1, true],
    [7 * 24 * 60, false],
  ])("after %d minutes, taken: %s", async (minutes, ok) => {
    const ref = await held();
    world.clock.minutesPass(minutes);
    expect(
      await payments.takeFromHold({ key: "k", ref, amount: 1 }),
    ).toMatchObject(ok ? { ok } : refusal("hold_ended"));
  });

  it("it ends during the tap: hold_ended, nothing taken", async () => {
    const ref = await held();
    world.faults.next("takeFromHold", {
      meanwhile: () => world.clock.minutesPass(7 * 24 * 60),
    });
    expect(await payments.takeFromHold({ key: "k", ref, amount: 1 })).toEqual(
      refusal("hold_ended"),
    );
    expect((await ask(ref)).payments).toEqual([]);
  });

  it.each(["taken", "let_go"])("%s in the Dashboard is told", async (state) => {
    const ref = await held();
    if (state === "taken") world.dashboard.takeFromHold(ref, 290000);
    else world.dashboard.letGoHold(ref);
    expect((await ask(ref)).state).toBe(state);
  });

  it("an account that can't take a part: not_supported, still held", async () => {
    world = newPretendWorld({ now: NOW, abilities: { takePart: false } });
    payments = world.paymentsFor(mine);
    const ref = await held();
    expect(await payments.takeFromHold({ key: "k", ref, amount: 1 })).toEqual(
      refusal("not_supported"),
    );
    expect((await ask(ref)).state).toBe("held");
    expect(
      (await payments.takeFromHold({ key: "k2", ref, amount: 500000 })).ok,
    ).toBe(true);
  });
});

describe("§7.8 a chargeback", () => {
  it("over a part, answered, then won", async () => {
    const { ref, payment } = await paid();
    const dispute = world.bank.dispute(payment, { amount: 40000 });
    expect((await ask(ref)).open[0].what).toBe("dispute_to_answer");
    world.bank.disputeIsAnswered(dispute);
    expect((await ask(ref)).open[0].what).toBe("dispute_to_be_decided");
    world.bank.disputeEnds(dispute, "won");
    expect((await ask(ref)).payments[0].disputes).toMatchObject([
      { withdrawn: { amount: 40000 }, returned: { amount: 40000 } },
    ]);
  });

  it("only a warning: no money has left, and a refund is still possible", async () => {
    const { ref, payment } = await paid();
    world.bank.dispute(payment, { warning: true });
    expect((await ask(ref)).payments[0]).toMatchObject({
      leftToRefund: 105000,
      disputes: [{ state: "warning", withdrawn: null }],
    });
  });
});

describe("§7.9 another amount", () => {
  it.each([
    [{}, [["payment", 105000]], []],
    [{ amount: 10500 }, [["payment", 10500]], ["wrong_amount"]],
    [{ currency: "USD" }, [], ["wrong_currency"]],
  ])("what came is told as it came: %j", async (money, rows, wrong) => {
    const { ref } = good(await payments.openPage(page));
    world.customer.pays(ref, { method: "card", ...money });
    const s = await ask(ref);
    expect(s.payments[0]).toMatchObject({
      amount: 105000,
      currency: "THB",
      ...money,
    });
    const books = new Books(row);
    books.level(s);
    expect(books.plain).toEqual(rows);
    expect([...books.redLines]).toEqual(wrong);
  });
});

describe("§7.10 a refund without balance", () => {
  it("a card's goes on once there is balance again", async () => {
    const { ref, payment } = await paid();
    world.bank.balance("acct_a", "empty");
    world.dashboard.refund(payment, 105000);
    const [{ refunds }] = (await ask(ref)).payments;
    expect(refunds[0].state).toBe("pending");
    world.bank.balance("acct_a", "fine");
    world.bank.refund(refunds[0].ref, "done");
    expect((await ask(ref)).open).toEqual([]);
  });
});
