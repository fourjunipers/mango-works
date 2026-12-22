import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Customers screens' server actions: what is sent to the database,
 * whoever asks and whatever the browser sent, and what comes back. The
 * session and the database client are stand-ins.
 */
const state = vi.hoisted(() => ({ role: "staff" as string, rpc: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: state.role, tenant: { id: "t1", slug: "bsr", currency: "THB" } },
  }),
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({ rpc: state.rpc }) }));

const actions = await import("./actions");
const ID = "00000000-0000-4000-8000-0000000000c1";
const AT = "2026-12-22T03:00:00.123456+00:00";
const answer = (data: unknown) => state.rpc.mockResolvedValue({ data, error: null });
const raise = (code: string, message = "") =>
  state.rpc.mockResolvedValue({ data: null, error: { code, message } });

beforeEach(() => {
  state.role = "staff";
  state.rpc.mockReset();
});

const everyCall = () => ({
  list: actions.listCustomers("bsr", { q: "", show: "all", tag: "" }, null),
  orders: actions.moreCustomerOrders("bsr", ID, { created_at: AT, id: ID }),
  duplicates: actions.findDuplicates("bsr", { full_name: "Somchai", phone: "", email: "" }),
  save: actions.saveCustomer("bsr", { changes: { full_name: "A" } }),
  archive: actions.archiveCustomer("bsr", ID, true, AT),
  flag: actions.setCustomerFlag("bsr", ID, { on: true, reason: "x", expectedUpdatedAt: AT }),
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
