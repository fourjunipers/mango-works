import { beforeEach, expect, it, vi } from "vitest";
import { deletesCustomers } from "./customers";
import { roles } from "./roles";

/** Who opens the delete page, and when the list says that a customer was deleted. */
const state = vi.hoisted(() => ({ role: "owner", list: vi.fn(), read: vi.fn(), was: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en", getTranslations: async () => (key: string) => key }));
vi.mock("./session", () => ({
  requireMembership: async () => ({ membership: { role: state.role, tenant: { id: "t1", slug: "bsr" } } }),
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("./customers-data", () => ({ readCustomerList: state.list }));
vi.mock("./customer-delete-data", () => ({ readDeleteCustomer: state.read, wasDeleted: state.was }));
vi.mock("@/app/[tenant]/customers/actions", () => ({}));
vi.mock("../app/[tenant]/customers/actions", () => ({}));

const { default: DeletePage } = await import("@/app/[tenant]/customers/[id]/delete/page");
const { default: CustomersPage } = await import("@/app/[tenant]/customers/page");
const ID = "00000000-0000-4000-8000-0000000000c1";
beforeEach(() => {
  state.role = "owner";
  for (const f of [state.list, state.read, state.was]) f.mockReset();
  state.list.mockResolvedValue({ ok: true, rows: [], next: null });
});

it("only the owner deletes", () => {
  expect(roles.filter(deletesCustomers)).toEqual(["owner"]);
});

it("every other role is refused at the address, and nothing is read; nor for an id that is none", async () => {
  const open = async (id = ID) =>
    JSON.stringify(await DeletePage({ params: Promise.resolve({ tenant: "bsr", id }), searchParams: Promise.resolve({}) } as never));
  for (const role of ["manager", "staff", "mechanic", "driver"]) {
    state.role = role;
    expect(await open(), role).toContain('"reason":"not_allowed"');
  }
  state.role = "owner";
  expect(await open("x")).toContain('"reason":"not_found"');
  expect(state.read).not.toHaveBeenCalled();
  state.read.mockResolvedValue({ ok: false, reason: "anonymised" });
  expect(await open()).toContain('"reason":"anonymised"');
  expect(state.read).toHaveBeenCalledWith({}, "t1", ID);
});

it("the list's line is the database's word, never the address's", async () => {
  const list = async (deleted?: unknown) =>
    JSON.stringify(
      await CustomersPage({ params: Promise.resolve({ tenant: "bsr" }), searchParams: Promise.resolve({ deleted }) } as never),
      // A component can hold itself.
      (key, value) => (key === "type" ? undefined : value),
    );
  expect(await list()).not.toContain("customer-deleted");
  for (const made of ["1", "Ann", [ID, ID]]) expect(await list(made)).not.toContain("customer-deleted");
  expect(state.was).not.toHaveBeenCalled();
  state.was.mockResolvedValue(false);
  expect(await list(ID)).not.toContain("customer-deleted");
  state.was.mockResolvedValue(true);
  expect(await list(ID)).toContain("customer-deleted");
  state.role = "driver";
  expect(await list(ID)).not.toContain("customer-deleted");
});
