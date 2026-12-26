import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The passport number through the Customers screens' server actions (file
 * storage part 4b), with the real lock: what reaches the database, what comes
 * back to the browser, and what is logged. Every number here is made up.
 */
const state = vi.hoisted(() => ({
  role: "staff" as string,
  rpc: vi.fn(),
  rows: [] as Record<string, unknown>[],
  selected: [] as string[],
  readFails: false,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: state.role, tenant: { id: "t1", slug: "bsr", currency: "THB", timezone: "UTC" } },
  }),
}));
function table() {
  let ids: unknown[] = [];
  let asked: string[] = [];
  const builder = {
    select: (columns: string) => {
      state.selected.push(columns);
      asked = columns.split(", ");
      return builder;
    },
    eq: (column: string, value: unknown) => {
      if (column === "id") ids = [value];
      return builder;
    },
    in: (_: string, values: unknown[]) => {
      ids = values;
      return builder;
    },
    then: (resolve: (v: unknown) => unknown) =>
      resolve(
        state.readFails
          ? { data: null, error: { code: "57014", message: `timeout ${NUMBER}` } }
          : { data: state.rows
                .filter((r) => ids.includes(r.id))
                .map((r) => Object.fromEntries(asked.map((column) => [column, r[column]]))), error: null },
      ),
  };
  return builder;
}
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({ rpc: state.rpc, from: table }) }));

const actions = await import("./actions");
const { customerNumber } = await import("@/lib/files/customer-number");
const { filesConfig } = await import("@/lib/files/config");
const { lockPassportNumber, readPassportNumber } = await import("@/lib/files/passport-number");

const ID = "00000000-0000-4000-8000-0000000000c1";
const AT = "2026-12-22T03:00:00.123456+00:00";
const NUMBER = "ZZ 987-6543";
/** A locked number exactly as it is stored; anything else in a call stays to be searched. */
const LOCKED = /[0-9a-f]{32}:v1\.k\d\.[\w-]+:k\d\.[0-9a-f]{64}/g;
const key = (id: string) => `${id}:${randomBytes(32).toString("base64")}`;
const FIRST = key("k1");
const settings = (keys = FIRST) => {
  vi.stubEnv("FILES_GOOGLE_CLIENT_ID", "made-up");
  vi.stubEnv("FILES_GOOGLE_CLIENT_SECRET", "made-up");
  vi.stubEnv("FILES_KEYS", keys);
  vi.stubEnv("FILES_DB_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("MW_SITE_URL", "https://photos.test");
};
const stored = (number: string, tenant = "t1") => {
  const locked = lockPassportNumber(filesConfig()!.keys, tenant, number);
  if (!locked.ok) throw new Error(locked.reason);
  return locked.stored;
};
const row = (more: Record<string, unknown> = {}) => ({
  id: ID, full_name: "Made Up", phone: "+66812345678", email: null, line_id: null, nationality: null,
  language: null, local_address: null, notes: null, tags: [], do_not_rent: false, do_not_rent_reason: null,
  updated_at: AT, merged_into_id: null, anonymised_at: null, passport_number: null, ...more,
});
const log: unknown[][] = [];
beforeEach(() => {
  settings();
  state.role = "staff";
  state.rpc.mockReset().mockResolvedValue({ data: { ok: true, id: ID, created: false, updated_at: AT }, error: null });
  state.rows = [row()];
  state.selected = [];
  state.readFails = false;
  log.length = 0;
  for (const level of ["error", "warn", "info", "log"] as const)
    vi.spyOn(console, level).mockImplementation((...args) => void log.push(args));
});
afterEach(() => {
  // Whatever a test did: no number was logged, and none went to the database as typed.
  expect(inspect(log, { depth: 9 })).not.toContain("987");
  // A locked number is random letters and digits, which now and then hold "987" by chance: those are left out.
  expect(JSON.stringify(state.rpc.mock.calls).replace(LOCKED, "locked")).not.toContain("987");
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const save = (passport_number: string, more: Record<string, unknown> = {}) =>
  actions.saveCustomer("bsr", { id: ID, expectedUpdatedAt: AT, changes: { passport_number, ...more } });
const sent = () => state.rpc.mock.calls.at(-1)![1].p_customer as Record<string, unknown>;
const read = (value: unknown) => readPassportNumber(filesConfig()!.keys, "t1", value as string);

describe("saving the number", () => {
  it("it goes to the database locked, for this shop, with the copy the form was made on", async () => {
    expect(await save(` ${NUMBER} `)).toEqual({ ok: true, id: ID });
    expect(Object.keys(sent()).sort()).toEqual(["expected_updated_at", "id", "passport_number"]);
    expect(sent().expected_updated_at).toBe(AT);
    expect(read(sent().passport_number)).toEqual({ ok: true, number: NUMBER });
    expect(readPassportNumber(filesConfig()!.keys, "t2", sent().passport_number as string).ok).toBe(false);
  });

  it("a new customer's too", async () => {
    await actions.saveCustomer("bsr", { changes: { full_name: "Made Up", passport_number: NUMBER } });
    expect(read(sent().passport_number)).toEqual({ ok: true, number: NUMBER });
    // An empty one is no field at all.
    await actions.saveCustomer("bsr", { changes: { full_name: "Made Up", passport_number: " " } });
    expect(sent()).toEqual({ full_name: "Made Up" });
  });

  it("the number that is stored already is not sent again, so the history says nothing", async () => {
    state.rows = [row({ passport_number: stored(NUMBER) })];
    await save(NUMBER, { phone: "1" });
    expect(sent()).toEqual({ id: ID, expected_updated_at: AT, phone: "1" });
  });

  it("emptied by the person: cleared", async () => {
    state.rows = [row({ passport_number: stored(NUMBER) })];
    await save("");
    expect(sent()).toEqual({ id: ID, expected_updated_at: AT, passport_number: null });
  });

  it("one that can't be read any more is never cleared by an empty field; a number typed again replaces it", async () => {
    state.rows = [row({ passport_number: stored(NUMBER) })];
    settings(key("k2"));
    await save("");
    expect(sent()).toEqual({ id: ID, expected_updated_at: AT });
    await save(NUMBER);
    expect(read(sent().passport_number)).toEqual({ ok: true, number: NUMBER });
  });

  it("an old open form: the database's 'stale' is the answer, and nothing else is tried", async () => {
    state.rpc.mockResolvedValue({ data: { ok: false, reason: "stale" }, error: null });
    expect(await save(NUMBER)).toEqual({ ok: false, reason: "stale" });
    expect(state.rpc).toHaveBeenCalledTimes(1);
  });

  it("too long, or other letters: refused before the database is asked, and not repeated", async () => {
    for (const bad of [`987${"1".repeat(30)}`, "987é", "987<b>", "987\n1"]) {
      const answer = await save(bad);
      expect(answer).toEqual({ ok: false, reason: "invalid" });
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("the stored number can't be read from the database: nothing is saved, and only the code is logged", async () => {
    state.readFails = true;
    expect(await save(NUMBER)).toMatchObject({ ok: false });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("switched off meanwhile: refused, never dropped in silence; the rest of a form saves as before", async () => {
    vi.stubEnv("FILES_KEYS", "");
    expect(await save(NUMBER)).toEqual({ ok: false, reason: "not_available" });
    expect(state.rpc).not.toHaveBeenCalled();
    await actions.saveCustomer("bsr", { id: ID, expectedUpdatedAt: AT, changes: { phone: "1" } });
    expect(sent()).toEqual({ id: ID, expected_updated_at: AT, phone: "1" });
  });

  it("a mechanic and a driver: refused", async () => {
    for (const role of ["mechanic", "driver"]) {
      state.role = role;
      expect(await save(NUMBER)).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });
});

describe("someone who is a customer already", () => {
  const twin = { ok: true, rows: [{ id: ID, full_name: "Made Up", phone: "+66812345678", email: null, archived: false, matches: ["phone"] }] };
  const check = () => {
    state.rpc.mockResolvedValue({ data: twin, error: null });
    return actions.checkExisting("bsr", { full_name: "M", phone: "1", email: "" });
  };

  it("the browser is told only whether they have a number, never which", async () => {
    const none = await check();
    expect(none.ok && none.rows[0].empty).toContain("passport_number");
    state.rows = [row({ passport_number: stored(NUMBER) })];
    const has = await check();
    expect(has.ok && has.rows[0].empty).not.toContain("passport_number");
    expect(JSON.stringify(has)).not.toMatch(/987|v1\./);
  });

  it("'use and add': locked where they have none; stale where they have one", async () => {
    const add = () => actions.addCustomerDetails("bsr", { id: ID, expectedUpdatedAt: AT, details: { passport_number: NUMBER } });
    const answer = await add();
    expect(answer.ok).toBe(true);
    expect(JSON.stringify(answer)).not.toMatch(/987|v1\./);
    expect(read(sent().passport_number)).toEqual({ ok: true, number: NUMBER });
    state.rpc.mockClear();
    state.rows = [row({ passport_number: stored("AB1") })];
    expect(await add()).toEqual({ ok: false, reason: "stale" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("switched off: the column isn't even read", async () => {
    vi.stubEnv("FILES_KEYS", "");
    const answer = await check();
    expect(answer.ok && answer.rows[0].empty).not.toContain("passport_number");
    expect(state.selected.join()).not.toContain("passport_number");
  });
});

describe("what a page is given (customerNumber)", () => {
  const as = (role: string) => ({ role, tenant: { id: "t1" } }) as Parameters<typeof customerNumber>[0];

  it("the plain number for owner, manager and staff; never the stored text", async () => {
    state.rows = [row({ passport_number: stored(NUMBER) })];
    for (const role of ["owner", "manager", "staff"])
      expect(await customerNumber(as(role), ID)).toEqual({ number: NUMBER, unreadable: false });
  });

  it("none; not readable any more, or another shop's text", async () => {
    expect(await customerNumber(as("staff"), ID)).toEqual({ number: null, unreadable: false });
    state.rows = [row({ passport_number: stored(NUMBER, "t2") })];
    expect(await customerNumber(as("staff"), ID)).toEqual({ number: null, unreadable: true });
  });

  it("a mechanic, a driver, and a site with it switched off: nothing, and nothing is read", async () => {
    for (const role of ["mechanic", "driver"]) expect(await customerNumber(as(role), ID)).toBeNull();
    vi.stubEnv("FILES_KEYS", "");
    expect(await customerNumber(as("owner"), ID)).toBeNull();
    expect(state.selected).toEqual([]);
  });

  it("a failed read is 'failed', never 'none'", async () => {
    state.readFails = true;
    expect(await customerNumber(as("staff"), ID)).toBe("failed");
    state.readFails = false;
    state.rows = [];
    expect(await customerNumber(as("staff"), ID)).toBe("failed");
  });
});
