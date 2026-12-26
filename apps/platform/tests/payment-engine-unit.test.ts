/**
 * The payment engine without a database: its settings, its two addresses,
 * what a stranger learns, and a timer whose provider hangs. What it does to
 * the books is in tests/db/payment-engine*.test.ts.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as messagePost } from "@/app/api/payments/messages/[provider]/[account]/route";
import { POST as workPost } from "@/app/api/payments/work/route";
import { newPretendWorld } from "@mango/payments/pretend";
import { paymentsConfig, timerPassword } from "@/lib/payments/config";
import { DoorError, doorsOf, type PageRow, type PaymentsDb } from "@/lib/payments/doors";
import type { Engine } from "@/lib/payments/engine";
import { lookAtPage } from "@/lib/payments/look";
import { hearMessage, lookByRef, shortBody } from "@/lib/payments/message";
import { runPaymentWork } from "@/lib/payments/work";

const db = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@mango/db/public", () => ({ createPublicClient: () => ({ schema: () => db }) }));

const SECRET = randomBytes(32).toString("hex");
const ON = { PAYMENTS_DB_SECRET: SECRET, PAYMENTS_ENVIRONMENT: "test", MW_SITE_URL: "http://localhost:3200" };
const ACCOUNT = { provider: "pretend", account: "acct_unit" } as const;

beforeEach(() => {
  db.rpc.mockReset();
  for (const [name, value] of Object.entries(ON)) vi.stubEnv(name, value);
  vi.stubEnv("PAPERS_ENVIRONMENT", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("the settings", () => {
  it("all three, or it is off", () => {
    expect(paymentsConfig(ON)).toEqual({ dbSecret: SECRET, live: false, siteUrl: "http://localhost:3200" });
    expect(paymentsConfig({ ...ON, PAYMENTS_ENVIRONMENT: "live" })?.live).toBe(true);
    for (const wrong of [
      { PAYMENTS_DB_SECRET: undefined },
      { PAYMENTS_DB_SECRET: "x" },
      { PAYMENTS_DB_SECRET: SECRET.toUpperCase().replace(/^./, "A") },
      { PAYMENTS_ENVIRONMENT: undefined },
      { PAYMENTS_ENVIRONMENT: "Live" },
      { PAYMENTS_ENVIRONMENT: "production" },
      { MW_SITE_URL: undefined },
    ])
      expect(paymentsConfig({ ...ON, ...wrong }), JSON.stringify(Object.keys(wrong))).toBeNull();
  });
});

const work = (password?: string) => {
  return workPost(
    new Request("http://localhost:3200/api/payments/work", {
      method: "POST",
      headers: password ? { authorization: `Bearer ${password}` } : {},
    }),
  );
};
const message = (provider: string, account: string, body: BodyInit, headers: HeadersInit = {}) => {
  return messagePost(new Request("http://localhost:3200/x", { method: "POST", body, headers }), {
    params: Promise.resolve({ provider, account }),
  });
};
const seen = async (response: Response) => [response.status, await response.text(), [...response.headers]];

describe("the timer's address", () => {
  it("off: 404. On, without the password: 401. Neither asks the database", async () => {
    expect((await work("x")).status).toBe(401);
    expect((await work(SECRET)).status).toBe(401);
    vi.stubEnv("PAYMENTS_ENVIRONMENT", "");
    expect((await work(timerPassword({ dbSecret: SECRET }))).status).toBe(404);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("no shop has a payment account: 404", async () => {
    db.rpc.mockResolvedValue({ data: { ok: true, total: 0, accounts: [], pages: [] }, error: null });
    expect((await work(timerPassword({ dbSecret: SECRET }))).status).toBe(404);
  });

  it("the scheduled function sends exactly this password, and nothing while it is off", async () => {
    const sent = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response("{}"));
    vi.stubGlobal("fetch", sent);
    vi.stubEnv("URL", "https://shop.example");
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { default: run } = await import("../netlify/functions/payments-work.mts");
    await run();
    expect(sent.mock.calls[0]).toEqual([
      "https://shop.example/api/payments/work",
      { method: "POST", headers: { Authorization: `Bearer ${timerPassword({ dbSecret: SECRET })}` } },
    ]);
    vi.stubEnv("PAYMENTS_DB_SECRET", "");
    await run();
    expect(sent).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});

describe("a stranger's message", () => {
  it("every one gets the same 'nothing here', and nobody is asked anything", async () => {
    const off = async () => {
      vi.stubEnv("PAYMENTS_DB_SECRET", "");
      const response = await seen(await message("pretend", "acct_unit", "{}"));
      vi.stubEnv("PAYMENTS_DB_SECRET", SECRET);
      return response;
    };
    const nothing = await off();
    expect(nothing[0]).toBe(404);
    for (const [provider, account, body, headers] of [
      ["pretend", "acct_unit", "{}", {}],
      ["pretend", "acct_unit", '{"about":"pretend_page_1"}', { "pretend-signature": "0".repeat(64) }],
      ["pretend", "acct_nobody", "{}", { "pretend-signature": "x" }],
      ["stripe", "acct_unit", "{}", { "stripe-signature": "t=1,v1=0" }],
      ["paypal", "acct_unit", "{}", {}],
      ["pretend", "a b'; --", "{}", {}],
      ["pretend", "acct_unit", "", {}],
      ["pretend", "acct_unit", "x".repeat(300_000), {}],
    ] as const)
      expect(await seen(await message(provider, account, body, headers)), `${provider} ${account}`).toEqual(nothing);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("a body without an end is cut off, not read", async () => {
    let read = 0;
    const endless = new ReadableStream({
      pull(controller) {
        read += 1;
        controller.enqueue(new Uint8Array(64 * 1024));
      },
    });
    const request = new Request("http://localhost/x", { method: "POST", body: endless, duplex: "half" } as RequestInit);
    expect(await shortBody(request)).toBeNull();
    expect(read).toBeLessThan(10);
  });
});

// ------------------------------------------------------------- an engine with made-up doors
function engineWith(world: ReturnType<typeof newPretendWorld>, doors: Partial<Engine["doors"]>): Engine & { troubles: string[] } {
  const troubles: string[] = [];
  const none = () => {
    throw new Error("not in this test");
  };
  return {
    config: paymentsConfig(ON)!,
    paymentsFor: world.paymentsFor,
    report: ({ what, detail }) => void troubles.push([what, detail].filter(Boolean).join(":")),
    doors: {
      open: none, look: none, level: none, looked: none, nextPage: none, accounts: none, changesHeard: none,
      notUnderstood: none, staleLinkPages: async () => [],
      ...doors,
    } as Engine["doors"],
    troubles,
  };
}

const row = (n: number, more: Partial<PageRow> = {}): PageRow => ({
  page_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  tenant_id: "t", order_id: "o", ...ACCOUNT, live: false, kind: "payment", amount: 13000, currency: "THB",
  closes_at: "2027-01-05T10:31:00.000Z", provider_ref: null, state: null, asked_at: "2027-01-05T10:00:00.000Z",
  sent: null, lost: false, ...more,
});

describe("other software on the same account", () => {
  it("its payment is left alone: genuine, answered, and our books are not asked", async () => {
    const world = newPretendWorld();
    const engine = engineWith(world, {});
    world.otherSoftware.isPaid(ACCOUNT.account, { amount: 50000, currency: "THB" });
    for (const { body, headers } of world.messages.arrived())
      expect(await hearMessage(engine, ACCOUNT, body, headers)).toBe("done");
    expect(engine.troubles).toEqual([]);
  });
});

describe("other software that sets a reference of its own", () => {
  it("is left alone too: a reference that isn't an id of ours is never looked up", async () => {
    const world = newPretendWorld();
    const engine = engineWith(world, {});
    await world.paymentsFor(ACCOUNT).openPage({
      key: "their-key", reference: "booqable-4711", kind: "payment", amount: 50000, currency: "THB",
      methods: ["card"], closesAt: new Date(Date.now() + 31 * 60_000).toISOString(), title: "Theirs",
      returnTo: "https://other.example/a", backTo: "https://other.example/b", locale: "en",
    });
    const messages = world.messages.arrived();
    expect(messages).toHaveLength(1);
    for (const { body, headers } of messages)
      expect(await hearMessage(engine, ACCOUNT, body, headers)).toBe("done");
  });
});

describe("the timer, when a page hangs", () => {
  it("the others are looked at, and the run ends in time", async () => {
    const world = newPretendWorld({ answerWithinMs: 60_000 });
    const refs = new Map<string, string>();
    for (let n = 1; n <= 12; n += 1) {
      const opened = await world.paymentsFor(ACCOUNT).openPage({
        key: row(n).page_id, reference: row(n).page_id, kind: "payment", amount: 13000, currency: "THB",
        methods: ["card"], closesAt: new Date(Date.now() + 31 * 60_000).toISOString(), title: "Booking",
        returnTo: "https://shop.example/a", backTo: "https://shop.example/b", locale: "th",
      });
      if (!opened.ok) throw new Error(opened.code);
      refs.set(row(n).page_id, opened.standing.ref);
    }
    world.faults.next("standing", "line_cut_before", "line_cut_before");
    const queue = [...refs.keys()];
    const levelled: string[] = [];
    const engine = engineWith(world, {
      accounts: async () => ({ total: 1, due: [{ ...ACCOUNT, id: "a", live: false, since: new Date(Date.now() - 60_000).toISOString(), stuck_since: null, gap_from: null }] }),
      changesHeard: async () => [],
      nextPage: async () => queue.shift() ?? null,
      look: async (id) => ({ ok: true, ...row(1, { page_id: id, provider_ref: refs.get(id)! }) }),
      level: async (id) => {
        levelled.push(id);
        return { ok: true, page_id: id, order_id: "o", order_status: "new", state: "awaiting_customer", wrong: [] };
      },
    });
    const began = Date.now();
    const report = await runPaymentWork(engine, { budgetMs: 700, startWithinMs: 400 });
    expect(Date.now() - began).toBeLessThan(2000);
    expect(levelled).toHaveLength(10);
    expect(report).toMatchObject({ accounts: 1, looked: 10, stopped: false });
  });

  it("changes that can't be asked for don't keep the pages waiting, and are asked for again from the same moment", async () => {
    const world = newPretendWorld();
    world.faults.next("changedSince", "error_before");
    const heard = vi.fn(async () => []);
    const engine = engineWith(world, {
      accounts: async () => ({ total: 1, due: [{ ...ACCOUNT, id: "a", live: false, since: new Date().toISOString(), stuck_since: null, gap_from: null }] }),
      changesHeard: heard,
      nextPage: async () => null,
    });
    expect(await runPaymentWork(engine)).toMatchObject({ silent: 1, stopped: false });
    expect(heard).not.toHaveBeenCalled();
  });

  it("an account with real money on a test site is not asked at all, and is reported", async () => {
    const paymentsFor = vi.fn();
    const engine = {
      ...engineWith(newPretendWorld(), {
        accounts: async () => ({ total: 1, due: [{ ...ACCOUNT, id: "a", live: true, since: new Date().toISOString(), stuck_since: null, gap_from: null }] }),
        nextPage: async () => null,
      }),
      paymentsFor,
    };
    expect((await runPaymentWork(engine)).trouble).toBe(1);
    expect(paymentsFor).not.toHaveBeenCalled();
    expect(engine.troubles).toEqual(["wrong_site:account"]);
  });
});

const MINUTE = 60_000;
/** A provider that answers `changedSince` in stretches, and one refund `daysAgo`. */
function inStretches(world: ReturnType<typeof newPretendWorld>, hours: number, refundAt: number, ref: string, eachMs = 0) {
  const asked: { since: number; until: number }[] = [];
  const paymentsFor: Engine["paymentsFor"] = (account) => ({
    ...world.paymentsFor(account),
    changedSince: async (from) => {
      await new Promise((done) => setTimeout(done, eachMs));
      const since = Date.parse(from);
      const until = Math.min(since + hours * 60 * MINUTE, Date.now());
      asked.push({ since, until });
      return { ok: true, refs: since <= refundAt && refundAt < until ? [ref] : [], until: new Date(until).toISOString() };
    },
  });
  return { asked, paymentsFor };
}

describe("what changed, answered in stretches", () => {
  const start = () => Date.now() - 2 * 24 * 60 * MINUTE;
  const accounts = (since: number, stuck_since: string | null = null) => async () => ({
    total: 1,
    due: [{ ...ACCOUNT, id: "a", live: false, since: new Date(since).toISOString(), stuck_since, gap_from: null }],
  });

  it("one run goes on from exactly each 'until', until now", async () => {
    const since = start();
    const { asked, paymentsFor } = inStretches(newPretendWorld(), 6, 0, "x");
    const told: unknown[][] = [];
    const engine = engineWith(newPretendWorld(), {
      accounts: accounts(since),
      nextPage: async () => null,
      changesHeard: async (...args) => (told.push(args), []),
    });
    await runPaymentWork({ ...engine, paymentsFor });
    expect(asked[0].since).toBe(since);
    for (let i = 1; i < asked.length; i += 1) expect(asked[i].since).toBe(asked[i - 1].until);
    expect(asked.at(-1)!.until).toBeGreaterThan(Date.now() - MINUTE);
    const steps = told.map((t) => t[2]).filter(Boolean);
    expect(steps).toEqual([...Array.from({ length: asked.length - 1 }, () => "more"), "done"]);
  });

  it("a busy account, five minutes at a time: it gets on, and isn't done before it is now", async () => {
    const { asked, paymentsFor } = inStretches(newPretendWorld(), 5 / 60, 0, "x");
    const steps: unknown[] = [];
    const engine = engineWith(newPretendWorld(), {
      accounts: accounts(Date.now() - 23 * MINUTE),
      nextPage: async () => null,
      changesHeard: async (_id, _refs, then) => (then && steps.push(then), []),
    });
    await runPaymentWork({ ...engine, paymentsFor });
    expect(asked).toHaveLength(5);
    expect(steps).toEqual(["more", "more", "more", "more", "done"]);
    expect(engine.troubles).toEqual([]);
  });

  it("time is up: the run ends, and says that there is more", async () => {
    const { asked, paymentsFor } = inStretches(newPretendWorld(), 1, 0, "x", 60);
    const steps: unknown[] = [];
    const engine = engineWith(newPretendWorld(), {
      accounts: accounts(start()),
      nextPage: async () => null,
      changesHeard: async (_id, _refs, then) => (steps.push(then), []),
    });
    const began = Date.now();
    await runPaymentWork({ ...engine, paymentsFor }, { budgetMs: 2000, startWithinMs: 300 });
    expect(Date.now() - began).toBeLessThan(1000);
    expect(asked.length).toBeLessThan(10);
    expect(steps.at(-1)).toBe("more");
  });

  it("an 'until' that never moves on doesn't go round for ever, and is reported", async () => {
    let asked = 0;
    const since = start();
    const engine = engineWith(newPretendWorld(), {
      accounts: accounts(since),
      nextPage: async () => null,
      changesHeard: async () => [],
    });
    const paymentsFor: Engine["paymentsFor"] = (a) => ({
      ...newPretendWorld().paymentsFor(a),
      changedSince: async (from) => ((asked += 1), { ok: true, refs: [], until: from }),
    });
    await runPaymentWork({ ...engine, paymentsFor });
    expect(asked).toBe(1);
    expect(engine.troubles).toEqual(["changes_stand_still"]);
  });

  it("a number that stays unclear holds back one stretch for a day, however old the stretch is", async () => {
    const run = async (stuck: string | null) => {
      const world = newPretendWorld();
      world.faults.next("standing", "line_cut_before");
      const { asked, paymentsFor } = inStretches(world, 48, start(), "ref-1");
      const steps: unknown[] = [];
      const engine = engineWith(world, {
        accounts: accounts(start() - MINUTE, stuck),
        nextPage: async () => null,
        changesHeard: async (_id, refs, then) => (then && steps.push(then), refs),
      });
      const report = vi.fn();
      const fast = (a: Parameters<Engine["paymentsFor"]>[0]) => ({
        ...paymentsFor(a),
        standing: async () => ({ ok: false, code: "no_answer" }) as const,
      });
      await runPaymentWork({ ...engine, paymentsFor: fast, report });
      return { steps, first: asked[0], said: report.mock.calls.map(([t]) => t.what) };
    };
    expect(await run(null)).toMatchObject({ steps: ["soon"], said: [] });
    const later = await run(new Date(Date.now() - 25 * 60 * MINUTE).toISOString());
    expect(later.said).toEqual(["change_not_clear"]);
    expect(later.steps.at(-1)).toBe("done");
  });
});

describe("an answer that can't be read", () => {
  const unread = async () => ({ ok: false, code: "not_understood" }) as never;
  const reading = (first: boolean) => {
    const told: unknown[][] = [];
    const engine = engineWith(newPretendWorld(), {
      look: async () => ({ ok: true, ...row(1, { provider_ref: "ref-1", state: "awaiting_customer" }) }),
      notUnderstood: async (...args) => (told.push(args), { ok: true, first }),
    });
    const paymentsFor: Engine["paymentsFor"] = (a) => ({
      ...newPretendWorld().paymentsFor(a),
      standing: unread,
      openPage: unread,
      changedSince: unread,
    });
    return { told, engine: { ...engine, paymentsFor } };
  };

  it("the page gets its line; the mail goes the first time only", async () => {
    for (const first of [true, false]) {
      const { told, engine } = reading(first);
      expect(await lookAtPage(engine, row(1).page_id)).toMatchObject({ ok: false, reason: "not_understood" });
      expect(told).toEqual([[{ pageId: row(1).page_id, askedAt: row(1).asked_at }]]);
      expect(engine.troubles).toEqual(first ? ["not_understood"] : []);
    }
  });

  it("the very first answer: never taken for 'never opened'", async () => {
    const { engine } = reading(true);
    const looked = vi.fn();
    const fresh = {
      ...engine,
      doors: {
        ...engine.doors,
        looked,
        look: async () => ({
          ok: true as const,
          ...row(1, { lost: true, sent: { methods: ["card"], title: "B", return_to: "x", back_to: "y", locale: "th" } }),
        }),
      },
    };
    expect(await lookAtPage(fresh, row(1).page_id, { first: true })).toMatchObject({ reason: "not_understood" });
    expect(looked).not.toHaveBeenCalled();
  });

  it("a message about it is answered 'done': sending it again wouldn't help", async () => {
    const { told, engine } = reading(true);
    expect(await lookByRef(engine, ACCOUNT, "ref-1")).toBe("done");
    expect(told).toEqual([[{ account: ACCOUNT, ref: "ref-1" }]]);
  });

  it.each([
    ["not_genuine", "nothing_here", []],
    ["no_answer", "later", []],
    ["busy", "later", []],
    ["not_understood", "done", ["not_understood:message"]],
  ] as const)("a message that is itself %s: %s", async (code, heard, troubles) => {
    const engine = engineWith(newPretendWorld(), {});
    const paymentsFor = (() => ({ readMessage: async () => ({ ok: false, code }) })) as unknown as Engine["paymentsFor"];
    expect(await hearMessage({ ...engine, paymentsFor }, ACCOUNT, "{}", new Headers())).toBe(heard);
    expect(engine.troubles).toEqual(troubles);
  });

  it("the list of changes: one mail, and asked again an hour later", async () => {
    for (const stuck_since of [null, new Date().toISOString()]) {
      const { engine } = reading(true);
      const steps: unknown[] = [];
      engine.doors.accounts = async () => ({
        total: 1,
        due: [{ ...ACCOUNT, id: "a", live: false, since: new Date().toISOString(), stuck_since, gap_from: null }],
      });
      engine.doors.nextPage = async () => null;
      engine.doors.changesHeard = async (_id, _refs, then) => (steps.push(then), []);
      await runPaymentWork(engine);
      expect(steps).toEqual(["later"]);
      expect(engine.troubles).toEqual(stuck_since ? [] : ["not_understood:changes"]);
    }
  });
});

describe("a genuine message while the database is at fault", () => {
  const genuine = (engine: Engine, standing: () => Promise<unknown>) => ({
    ...engine,
    paymentsFor: (() => ({ readMessage: async () => ({ ok: true, about: "ref-1" }), standing })) as unknown as Engine["paymentsFor"],
  });
  const broken = async () => {
    throw new DoorError("broken", "XX000");
  };

  it("is 'later' (503), so that it is sent again: no door answers", async () => {
    const ours = { ok: true, standing: { reference: row(1).page_id } };
    const engine = engineWith(newPretendWorld(), { look: broken });
    expect(await hearMessage(genuine(engine, async () => ours), ACCOUNT, "{}", new Headers())).toBe("later");
    const unread = engineWith(newPretendWorld(), { notUnderstood: broken });
    const cant = async () => ({ ok: false, code: "not_understood" });
    expect(await hearMessage(genuine(unread, cant), ACCOUNT, "{}", new Headers())).toBe("later");
    expect(unread.troubles).toEqual(["books_refused:XX000"]);
  });

  it("whatever else breaks: 'later' too, and reported", async () => {
    const engine = engineWith(newPretendWorld(), {});
    const heard = hearMessage(genuine(engine, async () => Promise.reject(new TypeError(SECRET))), ACCOUNT, "{}", new Headers());
    expect(await heard).toBe("later");
    expect(engine.troubles).toEqual(["message_failed"]);
  });
});

describe("a gap longer than the provider remembers", () => {
  it("is reported when the database says so, and only then", async () => {
    for (const gap_from of ["2026-11-20", null]) {
      const engine = engineWith(newPretendWorld(), {
        accounts: async () => ({
          total: 1,
          due: [{ ...ACCOUNT, id: "a", live: false, since: new Date().toISOString(), stuck_since: null, gap_from }],
        }),
        nextPage: async () => null,
        changesHeard: async () => [],
      });
      await runPaymentWork(engine);
      expect(engine.troubles).toEqual(gap_from ? ["changes_gap:from 2026-11-20"] : []);
    }
  });
});

describe("a door that fails", () => {
  const failing = (error: { code?: string; message: string } | "throws"): PaymentsDb => ({
    rpc: async () => {
      if (error === "throws") throw new TypeError(`fetch failed ${SECRET}`);
      return { data: null, error };
    },
  });
  const failure = async (db: PaymentsDb, fn: "level" | "look") => {
    const doors = doorsOf(db, SECRET);
    const call = fn === "level" ? doors.level("p", "a", {} as never) : doors.look("p");
    return call.then(() => null, (e: DoorError) => e);
  };

  it.each([
    ["55P03", "level", "try_again"],
    ["57014", "level", "try_again"],
    ["40P01", "level", "try_again"],
    ["P0001", "level", "not_written"],
    ["P0001", "look", "broken"],
    ["22023", "level", "broken"],
    ["42501", "level", "broken"],
  ] as const)("%s from %s is %s, and the database's text goes no further", async (code, fn, is) => {
    const error = await failure(failing({ code, message: `secret ${SECRET}` }), fn);
    expect(error).toMatchObject({ code: is, detail: code });
    expect(`${error}${error?.stack}`).not.toContain(SECRET);
  });

  it("no answer at all is 'try again'", async () => {
    for (const db of [failing("throws"), failing({ message: "fetch failed" })])
      expect(await failure(db, "level")).toMatchObject({ code: "try_again" });
  });
});

describe("a payment that books the order", () => {
  /** One look: how the page stood, how the books have it now. */
  const look = async (before: PageRow["state"], state: string, order_status: string, booked: () => void) => {
    const engine = engineWith(newPretendWorld(), {
      look: async () => ({ ok: true, ...row(1, { provider_ref: "ref-1", state: before }) }),
      level: async () => ({ ok: true, state, order_status, written: true }) as never,
    });
    const paymentsFor: Engine["paymentsFor"] = (a) => ({
      ...newPretendWorld().paymentsFor(a),
      standing: async () => ({ ok: true, standing: {} }) as never,
    });
    return lookAtPage({ ...engine, paymentsFor, booked }, row(1).page_id);
  };

  it("starts the emails once: not at a second look, not for an order that isn't booked", async () => {
    const booked = vi.fn();
    await look("awaiting_customer", "paid", "booked", booked);
    expect(booked).toHaveBeenCalledTimes(1);
    await look("paid", "paid", "booked", booked);
    await look("awaiting_customer", "paid", "canceled", booked);
    await look(null, "awaiting_customer", "booked", booked);
    expect(booked).toHaveBeenCalledTimes(1);
  });
});
