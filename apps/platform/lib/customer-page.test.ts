import { beforeEach, expect, it, vi } from "vitest";
import { canSeeCustomers, managesCustomers } from "./customers";
import { roles } from "./roles";

/** Who gets into a customer's page, and where a merged one leads. */
const state = vi.hoisted(() => ({ role: "owner", read: vi.fn(), list: vi.fn(), ready: vi.fn(), pair: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({}),
}));
vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () => (key: string) => key,
}));
vi.mock("./session", () => ({
  requireMembership: async () => ({ membership: { role: state.role, tenant: { id: "t1", slug: "bsr" } } }),
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("./customers-data", () => ({
  readCustomer: state.read,
  readCustomerList: state.list,
  customersReady: state.ready,
}));
vi.mock("./customer-merge-data", () => ({ readMergePair: state.pair }));
vi.mock("@/app/[tenant]/customers/actions", () => ({}));
vi.mock("../app/[tenant]/customers/actions", () => ({}));

const { customerForPage } = await import("./customer-page");
const { default: CustomersPage } = await import("@/app/[tenant]/customers/page");
const { default: NewCustomerPage } = await import("@/app/[tenant]/customers/new/page");
const { default: MergePage } = await import("@/app/[tenant]/customers/[id]/merge/[other]/page");
const ID = "00000000-0000-4000-8000-0000000000c1";

beforeEach(() => {
  state.role = "owner";
  for (const f of [state.read, state.list, state.ready, state.pair]) f.mockReset();
});

it("owners, managers and staff see customers; owners and managers set the flag", () => {
  expect(roles.filter(canSeeCustomers)).toEqual(["owner", "manager", "staff"]);
  expect(roles.filter(managesCustomers)).toEqual(["owner", "manager"]);
});

it("a mechanic and a driver are refused at every address, and nothing is read", async () => {
  const props = { params: Promise.resolve({ tenant: "bsr" }), searchParams: Promise.resolve({}) };
  for (const role of ["mechanic", "driver"]) {
    state.role = role;
    expect((await customerForPage("bsr", ID)).read).toEqual({ ok: false, reason: "not_allowed" });
    for (const Page of [CustomersPage, NewCustomerPage])
      expect(JSON.stringify(await Page(props as never)), role).toContain('"reason":"not_allowed"');
  }
  for (const f of [state.read, state.list, state.ready]) expect(f).not.toHaveBeenCalled();
});

it("a merged customer's address opens the one it became; a bad id asks the database nothing", async () => {
  state.read.mockResolvedValue({ ok: true, merged_into: "k1" });
  await expect(customerForPage("bsr", ID)).rejects.toThrow("redirect /bsr/customers/k1");
  state.read.mockClear();
  expect((await customerForPage("bsr", "x' or 1")).read).toEqual({ ok: false, reason: "not_found" });
  expect(state.read).not.toHaveBeenCalled();
});

it("before PR 1's migration the list says not available yet", async () => {
  state.list.mockResolvedValue({ ok: false, reason: "not_available" });
  const page = await CustomersPage({
    params: Promise.resolve({ tenant: "bsr" }),
    searchParams: Promise.resolve({}),
  } as never);
  expect(JSON.stringify(page)).toContain('"reason":"not_available"');
});

it("the merge page: only an owner and a manager; for anyone else nothing is read", async () => {
  const TWO = "00000000-0000-4000-8000-0000000000c2";
  const open = async (id = ID, other = TWO) =>
    JSON.stringify(await MergePage({ params: Promise.resolve({ tenant: "bsr", id, other }), searchParams: Promise.resolve({}) } as never));
  for (const role of ["staff", "mechanic", "driver"]) {
    state.role = role;
    expect(await open(), role).toContain('"reason":"not_allowed"');
  }
  state.role = "owner";
  expect(await open("x")).toContain('"reason":"not_found"');
  expect(await open(ID, "y")).toContain('"reason":"not_found"');
  expect(await open(ID, ID.toUpperCase())).toContain('"reason":"same_customer"');
  expect(state.pair).not.toHaveBeenCalled();
  state.pair.mockResolvedValue({ ok: false, reason: "try_again" });
  for (const role of ["owner", "manager"]) {
    state.role = role;
    await open();
  }
  expect(state.pair).toHaveBeenCalledTimes(2);
  expect(state.pair).toHaveBeenLastCalledWith({}, "t1", ID, TWO, "en");
});
