import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Customers screens' server actions: what is sent to the database,
 * whoever asks and whatever the browser sent, and what comes back. The
 * session and the database client are stand-ins.
 */
const state = vi.hoisted(() => ({
  role: "staff" as string,
  rpc: vi.fn(),
  /** The customers table, for the reads that go to it. */
  rows: [] as Record<string, unknown>[],
  readFails: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: state.role, tenant: { id: "t1", slug: "bsr", currency: "THB" } },
  }),
}));
function table() {
  let ids: unknown[] = [];
  const builder = {
    select: () => builder,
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
          ? { data: null, error: { code: "57014", message: "timeout Ann" } }
          : { data: state.rows.filter((r) => ids.includes(r.id)), error: null },
      ),
  };
  return builder;
}
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({ rpc: state.rpc, from: table }),
}));

const actions = await import("./actions");
const ID = "00000000-0000-4000-8000-0000000000c1";
const AT = "2026-12-22T03:00:00.123456+00:00";
const answer = (data: unknown) => state.rpc.mockResolvedValue({ data, error: null });
const raise = (code: string, message = "") =>
  state.rpc.mockResolvedValue({ data: null, error: { code, message } });

beforeEach(() => {
  state.role = "staff";
  state.rpc.mockReset();
  state.rows = [];
  state.readFails = false;
});

const everyCall = () => ({
  list: actions.listCustomers("bsr", { q: "", show: "all", tag: "" }, null),
  orders: actions.moreCustomerOrders("bsr", ID, { created_at: AT, id: ID }),
  duplicates: actions.findDuplicates("bsr", { full_name: "Somchai", phone: "", email: "" }),
  details: actions.addCustomerDetails("bsr", { id: ID, expectedUpdatedAt: AT, details: { email: "a@b.c" } }),
  save: actions.saveCustomer("bsr", { changes: { full_name: "A" } }),
  archive: actions.archiveCustomer("bsr", ID, true, AT),
  flag: actions.setCustomerFlag("bsr", ID, { on: true, reason: "x", expectedUpdatedAt: AT }),
  merge: actions.mergeCustomers("bsr", {
    keepId: ID, mergeId: "00000000-0000-4000-8000-0000000000c2", keepUpdatedAt: AT, mergeUpdatedAt: AT, accepted: [],
  }),
  delete: actions.deleteCustomer("bsr", { customerId: ID, expectedUpdatedAt: AT, accepted: null }),
});

it("a mechanic and a driver are refused by every action, and the database is never asked", async () => {
  for (const role of ["mechanic", "driver"]) {
    state.role = role;
    for (const [name, call] of Object.entries(everyCall()))
      expect(await call, `${role} ${name}`).toEqual({ ok: false, reason: "not_allowed" });
  }
  expect(state.rpc).not.toHaveBeenCalled();
});

it("staff can't set or clear Do not rent; an owner and a manager can", async () => {
  const flag = (on: boolean) =>
    actions.setCustomerFlag("bsr", ID, { on, reason: on ? " Unpaid damage " : "", expectedUpdatedAt: AT });
  expect(await flag(true)).toEqual({ ok: false, reason: "not_allowed" });
  expect(await flag(false)).toEqual({ ok: false, reason: "not_allowed" });
  expect(state.rpc).not.toHaveBeenCalled();
  for (const role of ["owner", "manager"]) {
    state.role = role;
    answer({ ok: true, id: ID, do_not_rent: true, updated_at: AT });
    expect(await flag(true)).toEqual({ ok: true });
    expect(state.rpc).toHaveBeenLastCalledWith("set_customer_flag", {
      p_tenant_id: "t1",
      p_request: { customer_id: ID, do_not_rent: true, reason: "Unpaid damage", expected_updated_at: AT },
    });
    await flag(false);
    expect(state.rpc).toHaveBeenLastCalledWith("set_customer_flag", {
      p_tenant_id: "t1",
      p_request: { customer_id: ID, do_not_rent: false, expected_updated_at: AT },
    });
  }
});

describe("cursors and updated_at go back exactly as they came", () => {
  it("the orders' cursor and the form's updated_at keep their microseconds", async () => {
    answer({ ok: true, rows: [], next: { created_at: AT, id: ID } });
    const page = await actions.moreCustomerOrders("bsr", ID, { created_at: AT, id: ID });
    expect(page).toEqual({ ok: true, rows: [], next: { created_at: AT, id: ID } });
    expect(state.rpc).toHaveBeenLastCalledWith("customer_orders", {
      p_tenant_id: "t1",
      p_customer_id: ID,
      p_page: { after: { created_at: AT, id: ID }, page_size: 50 },
    });
    answer({ ok: true, id: ID, created: false, updated_at: AT });
    await actions.saveCustomer("bsr", { id: ID, expectedUpdatedAt: AT, changes: { phone: "" } });
    expect(state.rpc).toHaveBeenLastCalledWith("save_customer", {
      p_tenant_id: "t1",
      p_customer: { id: ID, expected_updated_at: AT, phone: "" },
    });
    await actions.archiveCustomer("bsr", ID, true, AT);
    expect(state.rpc).toHaveBeenLastCalledWith("save_customer", {
      p_tenant_id: "t1",
      p_customer: { id: ID, expected_updated_at: AT, archived: true },
    });
  });
});

describe("saveCustomer()", () => {
  it("sends only the fields a form has: anything else the browser adds is left out", async () => {
    answer({ ok: true, id: ID, created: true, updated_at: AT });
    expect(
      await actions.saveCustomer("bsr", {
        changes: { full_name: "A", tags: ["x"], do_not_rent: true, archived: true, id: "z" } as never,
      }),
    ).toEqual({ ok: true, id: ID });
    expect(state.rpc).toHaveBeenCalledWith("save_customer", {
      p_tenant_id: "t1",
      p_customer: { full_name: "A", tags: ["x"] },
    });
  });

  it("an edit with no copy of updated_at is refused: it could overwrite someone else's save", async () => {
    expect(await actions.saveCustomer("bsr", { id: ID, changes: { phone: "1" } })).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("stale, merged (with where to), anonymised, a busy row, a role taken away: each its own reason", async () => {
    const save = () => actions.saveCustomer("bsr", { id: ID, expectedUpdatedAt: AT, changes: { phone: "1" } });
    answer({ ok: false, reason: "stale" });
    expect(await save()).toEqual({ ok: false, reason: "stale" });
    answer({ ok: false, reason: "merged", merged_into: "k1" });
    expect(await save()).toEqual({ ok: false, reason: "merged", mergedInto: "k1" });
    answer({ ok: false, reason: "anonymised" });
    expect(await save()).toEqual({ ok: false, reason: "anonymised" });
    raise("55P03");
    expect(await save()).toEqual({ ok: false, reason: "try_again" });
    raise("42501");
    expect(await save()).toEqual({ ok: false, reason: "not_allowed" });
  });
});

describe("before PR 1's migration is on the database", () => {
  it("the list answers not available, with no error thrown", async () => {
    raise("PGRST202", "Could not find the function platform.customer_list");
    expect(await actions.listCustomers("bsr", { q: "a", show: "all", tag: "" }, null)).toEqual({
      ok: false,
      reason: "not_available",
    });
  });
});

it("the list's rows carry the country's name, and the cursor as it came", async () => {
  const next = { name_key: "somchai demo", id: ID };
  answer({
    ok: true,
    rows: [
      {
        id: ID, full_name: "Somchai Demo", phone: null, email: null, nationality: "TH", tags: [],
        do_not_rent: true, do_not_rent_reason: "x", archived: false, name_key: "somchai demo",
      },
    ],
    next,
  });
  const got = await actions.listCustomers("bsr", { q: "", show: "all", tag: "" }, next);
  expect(got).toMatchObject({ ok: true, next, rows: [{ id: ID, country: "Thailand", do_not_rent: true }] });
  expect(state.rpc.mock.calls[0][1].p_filters.after).toBe(next);
});

describe("adding someone who may be a customer already", () => {
  const TWO = "00000000-0000-4000-8000-0000000000c2";
  const row = (more: Record<string, unknown> = {}) => ({
    id: ID, full_name: "Ann Demo", phone: "+66812345678", email: null, line_id: "", nationality: "TH",
    language: null, local_address: null, notes: null, tags: [], do_not_rent: true,
    do_not_rent_reason: "Unpaid", updated_at: AT, merged_into_id: null, anonymised_at: null, ...more,
  });
  const twin = (more: Record<string, unknown> = {}) => ({
    id: ID, full_name: "Ann Demo", phone: "+66812345678", email: null, archived: false, matches: ["phone"], ...more,
  });
  const typed = { full_name: "Ann", phone: "081 234 5678", email: "" };
  const ann = { id: ID, name: "Ann Demo", phone: "+66812345678", email: null, doNotRent: true, reason: "Unpaid" };

  it("each comes with the flag, its reason, which fields are empty and updated_at to the microsecond", async () => {
    state.rows = [row(), row({ id: TWO, do_not_rent: false, do_not_rent_reason: null, tags: ["vip"] })];
    answer({ ok: true, rows: [twin({ id: TWO, archived: true, matches: ["name"] }), twin()] });
    expect(await actions.findExisting("bsr", typed)).toEqual([
      expect.objectContaining({ id: TWO, doNotRent: false, archived: true, matches: ["name"] }),
      {
        ...ann, archived: false, matches: ["phone"], updatedAt: AT,
        empty: ["email", "line_id", "language", "local_address", "notes", "tags"],
      },
    ]);
    expect(state.rpc).toHaveBeenCalledExactlyOnceWith("customer_duplicates", {
      p_tenant_id: "t1",
      p_customer: typed,
    });
  });

  it("nothing typed, a mechanic or driver, or a database without the function: no hint", async () => {
    expect(await actions.findExisting("bsr", { full_name: " ", phone: "", email: "" })).toEqual([]);
    for (const role of ["mechanic", "driver"]) {
      state.role = role;
      expect(await actions.findExisting("bsr", typed)).toEqual([]);
    }
    expect(state.rpc).not.toHaveBeenCalled();
    state.role = "staff";
    raise("PGRST202");
    expect(await actions.findExisting("bsr", typed)).toEqual([]);
  });

  it("one whose flag can't be read is not offered, so no warning is lost, and nothing typed is logged", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    answer({ ok: true, rows: [twin()] });
    expect(await actions.findExisting("bsr", typed)).toEqual([]);
    state.readFails = true;
    expect(await actions.findExisting("bsr", typed)).toEqual([]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("Ann");
    log.mockRestore();
  });

  it("the check before Save: who it found, or that it failed, never an empty answer for a failure", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    state.rows = [row()];
    answer({ ok: true, rows: [twin()] });
    expect(await actions.checkExisting("bsr", typed)).toMatchObject({ ok: true, rows: [{ id: ID, matches: ["phone"] }] });
    answer({ ok: true, rows: [] });
    expect(await actions.checkExisting("bsr", typed)).toEqual({ ok: true, rows: [] });
    // The database refuses, the customer can't be read, or is not there to read.
    raise("57014");
    expect(await actions.checkExisting("bsr", typed)).toMatchObject({ ok: false });
    answer({ ok: true, rows: [twin()] });
    state.readFails = true;
    expect(await actions.checkExisting("bsr", typed)).toMatchObject({ ok: false });
    state.readFails = false;
    state.rows = [];
    answer({ ok: true, rows: [twin()] });
    expect(await actions.checkExisting("bsr", typed)).toMatchObject({ ok: false });
    state.role = "mechanic";
    expect(await actions.checkExisting("bsr", typed)).toEqual({ ok: false, reason: "not_allowed" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("Ann");
    log.mockRestore();
  });

  it("a database that says the check is missing is a failed check, never \"nobody found\"", async () => {
    for (const code of ["PGRST202", "42883", "42703"]) {
      raise(code);
      expect(await actions.checkExisting("bsr", typed), code).toMatchObject({ ok: false });
    }
  });

  const add = (details: Record<string, unknown>, expectedUpdatedAt = AT) =>
    actions.addCustomerDetails("bsr", { id: ID, expectedUpdatedAt, details: details as never });

  it("adds what is empty there, on the copy that was shown, and answers the customer with the flag", async () => {
    state.rows = [row()];
    answer({ ok: true, id: ID, created: false, updated_at: AT });
    expect(await add({ email: " ann@demo.test ", tags: ["vip"] })).toEqual({
      ok: true,
      customer: { ...ann, email: "ann@demo.test" },
    });
    expect(state.rpc).toHaveBeenCalledExactlyOnceWith("save_customer", {
      p_tenant_id: "t1",
      p_customer: { id: ID, expected_updated_at: AT, email: "ann@demo.test", tags: ["vip"] },
    });
  });

  it("never overwrites: a field that has a value, or a customer changed since, is stale and nothing is sent", async () => {
    state.rows = [row({ email: "old@demo.test" })];
    expect(await add({ email: "ann@demo.test" })).toEqual({ ok: false, reason: "stale" });
    expect(await add({ email: "ann@demo.test", notes: "x" })).toEqual({ ok: false, reason: "stale" });
    expect(await add({ phone: "+66899999999" })).toEqual({ ok: false, reason: "stale" });
    state.rows = [row()];
    // One microsecond apart.
    expect(await add({ email: "ann@demo.test" }, AT.replace("123456", "123455"))).toEqual({ ok: false, reason: "stale" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("the name and anything a form does not have are never sent; with nothing left there is nothing to save", async () => {
    state.rows = [row()];
    expect(await add({ full_name: "Other", do_not_rent: false, archived: true, email: " " })).toEqual({ ok: false, reason: "invalid" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("merged, anonymised, gone, and saved by someone else in between: each its own reason", async () => {
    state.rows = [row({ merged_into_id: TWO })];
    expect(await add({ email: "a@b.c" })).toEqual({ ok: false, reason: "merged", mergedInto: TWO });
    state.rows = [row({ anonymised_at: AT })];
    expect(await add({ email: "a@b.c" })).toEqual({ ok: false, reason: "anonymised" });
    state.rows = [];
    expect(await add({ email: "a@b.c" })).toEqual({ ok: false, reason: "not_found" });
    state.rows = [row()];
    answer({ ok: false, reason: "stale" });
    expect(await add({ email: "a@b.c" })).toEqual({ ok: false, reason: "stale" });
  });
});

describe("merging two customers", () => {
  const TWO = "00000000-0000-4000-8000-0000000000c2";
  const OTHER = "00000000-0000-4000-8000-0000000000c3";
  const AT2 = "2026-12-22T04:00:00.654321+00:00";
  const merge = (more: Record<string, unknown> = {}) =>
    actions.mergeCustomers("bsr", {
      keepId: ID, mergeId: TWO, keepUpdatedAt: AT, mergeUpdatedAt: AT2, accepted: [], ...more,
    } as never);
  const sent = (accept_lost: boolean) => ({
    p_tenant_id: "t1",
    p_request: { keep_id: ID, merge_id: TWO, keep_updated_at: AT, merge_updated_at: AT2, accept_lost },
  });
  const done = { ok: true, id: ID, orders_moved: 1, updated_at: AT };
  const lost = (...fields: string[]) => ({ ok: false, reason: "details_lost", fields });
  const answers = (...all: unknown[]) => {
    for (const data of all) state.rpc.mockResolvedValueOnce({ data, error: null });
  };

  it("staff can't: the database is never asked. An owner and a manager can", async () => {
    expect(await merge()).toEqual({ ok: false, reason: "not_allowed" });
    expect(state.rpc).not.toHaveBeenCalled();
    for (const role of ["owner", "manager"]) {
      state.role = role;
      answers(done);
      expect(await merge()).toEqual({ ok: true });
      expect(state.rpc).toHaveBeenLastCalledWith("merge_customers", sent(false));
    }
  });

  it("both updated_at go back to the microsecond; the database is asked what is lost before anything is accepted", async () => {
    state.role = "owner";
    answers(lost("full_name", "phone"), done);
    expect(await merge({ accepted: ["phone", "full_name"] })).toEqual({ ok: true });
    expect(state.rpc.mock.calls).toEqual([
      ["merge_customers", sent(false)],
      ["merge_customers", sent(true)],
    ]);
  });

  it("a detail that would be lost and was not ticked: nothing is accepted, and it is named", async () => {
    state.role = "owner";
    answers(lost("full_name", "email"));
    expect(await merge({ accepted: ["full_name"] })).toEqual({
      ok: false, reason: "details_lost", fields: ["full_name", "email"],
    });
    expect(state.rpc).toHaveBeenCalledTimes(1);
    // One this screen has no name for can't be shown, so it is never accepted.
    answers(lost("full_name", "shoe_size"));
    expect(await merge({ accepted: ["full_name", "shoe_size"] })).toEqual({ ok: false, reason: "server_error" });
    expect(state.rpc).toHaveBeenCalledTimes(2);
  });

  it("each refusal is its own reason, and a merged one says where they went", async () => {
    state.role = "owner";
    for (const reason of ["two_accounts", "notes_too_long", "reason_too_long", "too_many_tags", "try_again", "same_customer"]) {
      answers({ ok: false, reason });
      expect(await merge(), reason).toEqual({ ok: false, reason });
    }
    for (const reason of ["stale", "not_found", "anonymised"]) {
      answers({ ok: false, reason, customer_id: TWO });
      expect(await merge(), reason).toEqual({ ok: false, reason });
    }
    answers({ ok: false, reason: "merged", customer_id: TWO, merged_into: OTHER });
    expect(await merge()).toEqual({ ok: false, reason: "merged", mergedInto: OTHER });
    answers({ ok: false, reason: "never heard of" });
    expect(await merge()).toEqual({ ok: false, reason: "server_error" });
  });

  it("a busy row is try again; a role taken away; a database without the merge", async () => {
    state.role = "owner";
    for (const code of ["55P03", "57014", "40P01"]) {
      raise(code);
      expect(await merge(), code).toEqual({ ok: false, reason: "try_again" });
    }
    raise("42501");
    expect(await merge()).toEqual({ ok: false, reason: "not_allowed" });
    raise("PGRST202");
    expect(await merge()).toEqual({ ok: false, reason: "not_available" });
  });

  it("pressed again after a lost answer: merged into the very customer that was kept is done, not a refusal", async () => {
    state.role = "owner";
    answers({ ok: false, reason: "merged", customer_id: TWO, merged_into: ID });
    expect(await merge()).toEqual({ ok: true });
    // The other way round: they are one already, but not as asked.
    answers({ ok: false, reason: "merged", customer_id: ID, merged_into: TWO });
    expect(await merge()).toEqual({ ok: false, reason: "merged_here", mergedInto: TWO });
  });

  it("no answer from the database is never \"nothing changed\": it may have been merged", async () => {
    state.role = "owner";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const code of ["", undefined, "08006", "PGRST000", "PGRST001", "XX000"]) {
      state.rpc.mockResolvedValueOnce({ data: null, error: { code, message: "TypeError: fetch failed Ann" } });
      expect(await merge(), String(code)).toEqual({ ok: false, reason: "no_answer" });
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain("Ann");
    log.mockRestore();
  });

  it("anything the browser made up is refused before the database is asked", async () => {
    state.role = "owner";
    for (const bad of [{ keepId: "x" }, { mergeId: "" }, { keepUpdatedAt: "" }, { mergeUpdatedAt: undefined }, { accepted: "full_name" }])
      expect(await merge(bad), JSON.stringify(bad)).toEqual({ ok: false, reason: "invalid" });
    expect(state.rpc).not.toHaveBeenCalled();
  });
});

describe("deleting a customer", () => {
  const remove = (more: Record<string, unknown> = {}) =>
    actions.deleteCustomer("bsr", { customerId: ID, expectedUpdatedAt: AT, accepted: null, ...more } as never);

  it("the owner only: for every other role the database is never asked", async () => {
    for (const role of ["manager", "staff", "mechanic", "driver"]) {
      state.role = role;
      expect(await remove(), role).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(state.rpc).not.toHaveBeenCalled();
    state.role = "owner";
    answer({ ok: true, id: ID });
    expect(await remove()).toEqual({ ok: true });
    expect(state.rpc.mock.calls).toEqual([
      ["anonymise_customer", { p_tenant_id: "t1", p_request: { customer_id: ID, expected_updated_at: AT, acknowledge_money: false } }],
    ]);
  });

  it("anything the browser made up is refused before the database is asked", async () => {
    state.role = "owner";
    for (const bad of [{ customerId: "x" }, { customerId: undefined }, { expectedUpdatedAt: "" }, { expectedUpdatedAt: 5 }, { accepted: true }])
      expect(await remove(bad), JSON.stringify(bad)).toEqual({ ok: false, reason: "invalid" });
    expect(state.rpc).not.toHaveBeenCalled();
  });
});
