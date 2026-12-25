import { beforeEach, expect, it, vi } from "vitest";

/**
 * "Delete customer" and the photos (review of 25 Dec 2026, 1): right after
 * the database's yes our server removes them from the shop's Drive, as after
 * a single photo's delete. The file work itself is lib/files/work.test.ts
 * and the built app's test; here it is a stand-in.
 */
const state = vi.hoisted(() => ({ on: true, rpc: vi.fn(), work: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({ membership: { role: "owner", tenant: { id: "t1", slug: "bsr" } } }),
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({ rpc: state.rpc }) }));
vi.mock("@/lib/files/config", () => ({ filesConfig: () => (state.on ? { keys: [] } : null) }));
vi.mock("@/lib/files/requests", () => ({ serverDb: () => "server", memberDb: async () => ({}) }));
vi.mock("@/lib/files/work", () => ({ runFileWork: state.work }));
const { deleteCustomer } = await import("./actions");

const ID = "00000000-0000-4000-8000-0000000000c1";
const remove = () => deleteCustomer("bsr", { customerId: ID, expectedUpdatedAt: "x", accepted: null });
const says = (data: object) => state.rpc.mockResolvedValue({ data, error: null });
/** The work closes these files. */
const closes = (...ids: string[]) =>
  state.work.mockImplementation(async (_c, _f, _d, { closed }: { closed: Set<string> }) => ids.forEach((id) => closed.add(id)));

beforeEach(() => {
  state.on = true;
  state.rpc.mockReset();
  state.work.mockReset();
  says({ ok: true, id: ID, files_left: 2 });
});

it("runs the file work for this customer at once, and says only what is still left", async () => {
  closes("f1");
  expect(await remove()).toEqual({ ok: true, filesLeft: 1 });
  expect(state.work).toHaveBeenCalledTimes(1);
  const [, , db, what] = state.work.mock.calls[0];
  expect(db).toBe("server");
  expect(what).toMatchObject({ tenantId: "t1", recordKind: "customer", recordId: ID, budgetMs: 8_000 });
  closes("f1", "f2");
  expect(await remove()).toEqual({ ok: true });
});

it("the work fails: the customer is deleted all the same, and the photos are left to the timer", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  state.work.mockRejectedValue(new Error("Ann ZZ1"));
  expect(await remove()).toEqual({ ok: true, filesLeft: 2 });
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/Ann|ZZ1/);
  log.mockRestore();
});

it("how many are left isn't known: the work runs, and it is still not known", async () => {
  says({ ok: true, id: ID });
  closes("f1");
  expect(await remove()).toEqual({ ok: true, filesLeft: null });
  expect(state.work).toHaveBeenCalledTimes(1);
});

it("no photos, a refusal, or file storage off: no file work", async () => {
  says({ ok: true, id: ID, files_left: 0 });
  await remove();
  says({ ok: false, reason: "stale" });
  await remove();
  says({ ok: true, id: ID, files_left: 2 });
  state.on = false;
  expect(await remove()).toEqual({ ok: true });
  expect(state.work).not.toHaveBeenCalled();
});
