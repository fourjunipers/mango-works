/**
 * The rules every provider gets from client.ts, tried against a provider of
 * a few lines that does what each test tells it.
 */
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientFor } from "./client";
import { PaymentsSetupError } from "./errors";
import { paymentsFor } from "./index";
import type { Facts, Provider } from "./provider";
import type { OpenPage, PaymentAccount } from "./types";

const account: PaymentAccount = { provider: "pretend", account: "acct_a" };

const facts: Facts = {
  ref: "page_1",
  reference: "row-1",
  account: "acct_a",
  live: false,
  kind: "payment",
  state: "awaiting_customer",
  hold: null,
  asked: { amount: 105000, currency: "THB" },
  openedAt: "2027-01-10T04:00:00.000Z",
  page: {
    address: "https://pay.example/1",
    closesAt: "2027-01-10T04:31:00.000Z",
  },
  lastRefusal: null,
  payments: [],
};

const page: OpenPage = {
  key: "row-1",
  reference: "row-1",
  kind: "payment",
  amount: 105000,
  currency: "THB",
  methods: ["card", "promptpay"],
  closesAt: "2027-01-10T04:31:00.000Z",
  title: "Booking K7Q4AB",
  returnTo: "https://shop.example/done",
  backTo: "https://shop.example/back",
  locale: "th",
};

function provider(over: Partial<Provider> = {}) {
  const fine = async () => ({ ok: true, facts }) as const;
  return {
    abilities: {
      card: true,
      promptpay: true,
      hold: true,
      takePart: true,
      refund: true,
    },
    openPage: vi.fn(fine),
    closePage: vi.fn(fine),
    standing: vi.fn(fine),
    takeFromHold: vi.fn(fine),
    letGoHold: vi.fn(fine),
    refund: vi.fn(fine),
    readMessage: vi.fn(async () => ({ ok: true, about: null }) as const),
    changedSince: vi.fn(async () => ({
      ok: true as const,
      refs: [] as string[],
      until: "x",
    })),
    ...over,
  } satisfies Provider;
}

const never = () => new Promise<never>(() => {});

/** Every call, with input that is right. */
const calls = {
  openPage: (p) => p.openPage(page),
  closePage: (p) => p.closePage("page_1"),
  standing: (p) => p.standing("page_1"),
  takeFromHold: (p) =>
    p.takeFromHold({ key: "k", ref: "page_1", amount: 290000 }),
  letGoHold: (p) => p.letGoHold({ key: "k", ref: "page_1" }),
  refund: (p) =>
    p.refund({ key: "k", reference: "wish-1", payment: "pay_1", amount: 1 }),
  readMessage: (p) => p.readMessage("{}", new Headers()),
  changedSince: (p) => p.changedSince("2027-01-10T04:00:00.000Z"),
} satisfies Record<
  string,
  (p: ReturnType<typeof clientFor>) => Promise<unknown>
>;
type Call = keyof typeof calls;
const every = Object.keys(calls) as Call[];

const said: unknown[] = [];
beforeEach(() => {
  said.length = 0;
  for (const how of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, how).mockImplementation((...args) => {
      said.push(args);
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(said).toEqual([]);
});

describe("no call without an account", () => {
  it("by type", () => {
    // Read by `npm run typecheck`: an unused @ts-expect-error fails it.
    const wrong = [
      // @ts-expect-error no account at all
      () => paymentsFor(),
      // @ts-expect-error an account with no id
      () => paymentsFor({ provider: "pretend" }),
      // @ts-expect-error a provider nobody knows
      () => paymentsFor({ provider: "bank", account: "acct_a" }),
    ];
    for (const call of wrong) expect(call).toThrow(PaymentsSetupError);
  });

  it.each([
    undefined,
    null,
    "acct_a",
    {},
    { provider: "pretend" },
    { provider: "pretend", account: "" },
    { provider: "pretend", account: "  " },
    { provider: "pretend", account: 7 },
  ])("at run time: %j", (wrong) => {
    expect(() => paymentsFor(wrong as PaymentAccount)).toThrow(
      expect.objectContaining({ code: "account_missing" }),
    );
    expect(() => clientFor(wrong as PaymentAccount, provider())).toThrow(
      expect.objectContaining({ code: "account_missing" }),
    );
  });

  it("a provider that isn't set up on this server says so", () => {
    expect(() =>
      paymentsFor({ provider: "stripe", account: "acct_a" }),
    ).toThrow(expect.objectContaining({ code: "stripe_not_set" }));
  });

  it("the account can't be changed afterwards", () => {
    const mine = { ...account };
    const payments = clientFor(mine, provider());
    mine.account = "acct_b";
    expect(payments.account.account).toBe("acct_a");
    expect(() => {
      (payments.account as PaymentAccount).account = "acct_b";
    }).toThrow(TypeError);
  });
});

describe("what a provider can't do", () => {
  it.each([
    ["promptpay", "openPage", page],
    ["card", "openPage", page],
    ["hold", "openPage", { ...page, kind: "hold", methods: ["card"] }],
  ] as const)("no %s: %s is not_supported", async (ability, call, input) => {
    const p = provider();
    p.abilities[ability] = false;
    expect(await clientFor(account, p)[call](input as OpenPage)).toEqual({
      ok: false,
      code: "not_supported",
    });
    expect(p[call]).not.toHaveBeenCalled();
  });

  it.each([
    ["hold", "takeFromHold"],
    ["hold", "letGoHold"],
    ["refund", "refund"],
  ] as const)("no %s: %s is not_supported", async (ability, call) => {
    const p = provider();
    p.abilities[ability] = false;
    expect(await calls[call](clientFor(account, p))).toEqual({
      ok: false,
      code: "not_supported",
    });
    expect(p[call]).not.toHaveBeenCalled();
  });
});

describe("input is checked before the provider is asked", () => {
  const bad: [string, Partial<Record<keyof OpenPage, unknown>>][] = [
    ["no key", { key: undefined }],
    ["an empty key", { key: "" }],
    ["a key with a customer in it", { key: "anna@example.com" }],
    ["no reference", { reference: "" }],
    ["half a satang", { amount: 0.5 }],
    ["nothing", { amount: 0 }],
    ["less than nothing", { amount: -1 }],
    ["not a number", { amount: NaN }],
    ["an amount as text", { amount: "105000" }],
    ["no currency", { currency: "" }],
    ["a currency in small letters", { currency: "thb" }],
    ["no method", { methods: [] }],
    ["an unknown method", { methods: ["cash"] }],
    ["an unknown kind", { kind: "gift" }],
    ["no closing time", { closesAt: "soon" }],
    ["a closing time without its zone", { closesAt: "2027-01-10T04:31" }],
    ["the same with seconds", { closesAt: "2027-01-10T04:31:00.000" }],
    ["a zone nobody can read", { closesAt: "2027-01-10T04:31:00 ICT" }],
    ["no title", { title: " " }],
    ["a script for an address", { returnTo: "javascript:alert(1)" }],
    ["an open line", { backTo: "http://shop.example/back" }],
    ["no language", { locale: "" }],
  ];
  it.each(bad)("openPage with %s", async (_, over) => {
    const p = provider();
    const answer = await clientFor(account, p).openPage({
      ...page,
      ...over,
    } as OpenPage);
    expect(answer).toEqual({ ok: false, code: "invalid_request" });
    expect(p.openPage).not.toHaveBeenCalled();
  });

  it.each([
    ["takeFromHold", { ref: "page_1", amount: 1 }],
    ["takeFromHold", { key: "k", ref: "page_1", amount: 0 }],
    ["takeFromHold", { key: "k", ref: "", amount: 1 }],
    ["letGoHold", { ref: "page_1" }],
    ["refund", { reference: "w", payment: "pay_1", amount: 1 }],
    ["refund", { key: "k", payment: "pay_1", amount: 1 }],
    ["refund", { key: "k", reference: "w", payment: "pay_1", amount: 1.5 }],
    ["closePage", ""],
    ["standing", undefined],
    ["changedSince", "yesterday"],
    ["changedSince", "2027-01-10T04:31"],
    ["changedSince", "2027-01-10"],
  ] as const)("%s with %j", async (call, input) => {
    const p = provider();
    const ask = clientFor(account, p)[call] as (x: unknown) => Promise<unknown>;
    expect(await ask(input)).toEqual({ ok: false, code: "invalid_request" });
    expect(p[call]).not.toHaveBeenCalled();
  });

  it.each([
    "2027-01-10T04:31Z",
    "2027-01-10T04:31:00Z",
    "2027-01-10T04:31:00.000Z",
    "2027-01-10T11:31:00+07:00",
  ])("a time with its zone is taken: %s", async (time) => {
    const payments = clientFor(account, provider());
    expect((await payments.openPage({ ...page, closesAt: time })).ok).toBe(
      true,
    );
    expect((await payments.changedSince(time)).ok).toBe(true);
  });

  it("an address on this computer may be an open line", async () => {
    const p = provider();
    const local = { ...page, returnTo: "http://localhost:3200/done" };
    expect((await clientFor(account, p).openPage(local)).ok).toBe(true);
  });

  it("a field nobody asked for goes no further", async () => {
    const p = provider();
    await clientFor(account, p).openPage({
      ...page,
      customer: "Anna Example",
    } as OpenPage);
    expect(p.openPage).toHaveBeenCalledWith(page);
  });
});

describe("no answer, and answers nobody should read", () => {
  // Made up, in the shapes a real one has.
  const secrets = [
    ["rk", "live", "51MadeUpForThisTest"].join("_"),
    "4242424242424242",
    "Anna Example",
  ];

  it.each(every)("%s: the line is dead: no_answer, in time", async (call) => {
    const p = provider({ [call]: never });
    const started = Date.now();
    expect(
      await calls[call](clientFor(account, p, { answerWithinMs: 30 })),
    ).toEqual({ ok: false, code: "no_answer" });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it.each(every)(
    "%s: an error is no_answer, without its text",
    async (call) => {
      const error = Object.assign(new Error(secrets.join(" ")), {
        raw: secrets,
        cause: new Error(secrets.join(" ")),
      });
      for (const fails of [
        async () => Promise.reject(error),
        () => {
          throw error;
        },
      ]) {
        const p = provider({ [call]: fails });
        expect(await calls[call](clientFor(account, p))).toEqual({
          ok: false,
          code: "no_answer",
        });
      }
    },
  );

  it.each(every)(
    "%s: a refusal keeps its code and nothing else",
    async (call) => {
      const refusal = { ok: false, code: "busy", message: secrets.join(" ") };
      const p = provider({ [call]: async () => refusal });
      expect(await calls[call](clientFor(account, p))).toEqual({
        ok: false,
        code: "busy",
      });
    },
  );

  describe("an answer that can't be read is not_understood, never thrown", () => {
    const arrived = {
      ref: "pay_1",
      amount: 290000,
      currency: "THB",
      method: "card",
      paidAt: "2027-01-10T04:05:00.000Z",
      fromHold: true,
      refunds: [],
      disputes: [],
    };
    const without = (hole: string) => {
      const rest = { ...arrived, [hole]: undefined };
      return { ...facts, state: "taken", kind: "hold", payments: [rest] };
    };
    const holes: [string, unknown][] = [
      ["a payment without its refunds", without("refunds")],
      ["a payment without its disputes", without("disputes")],
      ["a payment without its amount", without("amount")],
      ["a payment without its currency", without("currency")],
      [
        "a refund without its amount",
        {
          ...facts,
          payments: [{ ...arrived, refunds: [{ ref: "re_1", state: "done" }] }],
        },
      ],
      ["no list of payments", { ...facts, payments: undefined }],
      ["no page", { ...facts, state: "awaiting_customer", page: undefined }],
      ["no state", { ...facts, state: undefined }],
      ["nothing at all", undefined],
    ];

    it.each(holes)("%s", async (_, hole) => {
      const broken = async () => ({ ok: true, facts: hole as Facts }) as const;
      const payments = clientFor(
        account,
        provider({ takeFromHold: broken, standing: broken }),
      );
      for (const call of ["takeFromHold", "standing"] as const)
        expect(await calls[call](payments), call).toEqual({
          ok: false,
          code: "not_understood",
        });
    });
  });

  it("the two answers without a standing are copied too", async () => {
    const more = { email: secrets[2] };
    const payments = clientFor(
      account,
      provider({
        readMessage: async () => ({ ok: true, about: "page_1", ...more }),
        changedSince: async () => ({
          ok: true,
          refs: ["page_1"],
          until: "x",
          ...more,
        }),
      }),
    );
    expect(await calls.readMessage(payments)).toEqual({
      ok: true,
      about: "page_1",
    });
    expect(await calls.changedSince(payments)).toEqual({
      ok: true,
      refs: ["page_1"],
      until: "x",
    });
  });

  it("a refusal with a code nobody knows is no_answer", async () => {
    const p = provider({
      standing: (async () => ({
        ok: false,
        code: secrets[0],
      })) as unknown as Provider["standing"],
    });
    expect(await clientFor(account, p).standing("page_1")).toEqual({
      ok: false,
      code: "no_answer",
    });
  });

  it("printing the client shows nothing of the provider's", () => {
    const p = Object.assign(provider(), { secret: secrets[0] });
    const payments = clientFor(account, p);
    for (const text of [
      inspect(payments, { depth: 9, showHidden: true }),
      JSON.stringify(payments),
      String(payments),
    ])
      expect(text).not.toContain(secrets[0]);
  });

  it("a late answer after the time limit disturbs nobody", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const p = provider({
      standing: () =>
        new Promise((_, no) => setTimeout(() => no(new Error("late")), 40)),
    });
    await clientFor(account, p, { answerWithinMs: 10 }).standing("page_1");
    await new Promise((done) => setTimeout(done, 80));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("a setup error isn't hidden as no_answer", async () => {
    const p = provider({
      standing: async () => {
        throw new PaymentsSetupError("pretend_not_here");
      },
    });
    await expect(clientFor(account, p).standing("page_1")).rejects.toThrow(
      PaymentsSetupError,
    );
  });
});
