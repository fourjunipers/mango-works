import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The merge page's read when it fails, and the merge call's errors, with a stand-in client. */
vi.mock("server-only", () => ({}));
const { readMergePair, sendMerge } = await import("./customer-merge-data");
const { nothingWritten } = await import("./customer-merge");

const [ONE, TWO] = ["00000000-0000-4000-8000-0000000000c1", "00000000-0000-4000-8000-0000000000c2"];
const row = (id: string, more: Record<string, unknown> = {}) => ({
  id, full_name: "Ann Demo", phone: null, email: null, line_id: null, nationality: null, language: null,
  local_address: null, notes: null, tags: [], do_not_rent: false, do_not_rent_reason: null, archived_at: null,
  updated_at: "x", merged_into_id: null, anonymised_at: null, marketplace_account_id: null, ...more,
});
type Answer = { data?: unknown; count?: number | null; error: { code?: string; message: string } | null };
const client = (customers: Answer, orders: Answer) => {
  const from = (table: string) => {
    const builder = {
      select: () => builder, eq: () => builder, in: () => builder,
      then: (resolve: (v: unknown) => unknown) => resolve(table === "customers" ? customers : orders),
    };
    return builder;
  };
  return { from } as unknown as Parameters<typeof readMergePair>[0];
};
const read = (customers: Answer, orders: Answer) => readMergePair(client(customers, orders), "t1", ONE, TWO, "en");
const both: Answer = { data: [row(ONE), row(TWO)], error: null };
const none: Answer = { count: 0, error: null };
const failed = (code?: string): Answer => ({ data: null, count: null, error: { code, message: "boom Ann" } });

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  expect(JSON.stringify(log.mock.calls)).not.toContain("Ann");
  log.mockRestore();
});

it("a read that fails knows nothing of a merge: read_failed, for the customers and for the order counts", async () => {
  for (const code of [undefined, "", "08006", "57014", "55P03", "XX000", "PGRST000"]) {
    expect(await read(failed(code), none), `customers ${code}`).toEqual({ ok: false, reason: "read_failed" });
    expect(await read(both, failed(code)), `orders ${code}`).toEqual({ ok: false, reason: "read_failed" });
  }
  expect(await read(both, { count: null, error: null })).toEqual({ ok: false, reason: "read_failed" });
  expect(log).toHaveBeenCalled();
  expect(await read(both, none)).toMatchObject({ ok: true });
});

it("a role taken away and a database without the columns keep their own words; two that are merged are so without a count", async () => {
  expect(await read(failed("42501"), none)).toEqual({ ok: false, reason: "not_allowed" });
  expect(await read(failed("42703"), none)).toEqual({ ok: false, reason: "not_available" });
  const merged: Answer = { data: [row(ONE), row(TWO, { merged_into_id: ONE })], error: null };
  expect(await read(merged, failed("08006"))).toEqual({ ok: false, reason: "merged_here", mergedInto: ONE });
});

it("which of the two has a Moto Mangos account, never whose", async () => {
  const answer = await read({ data: [row(ONE), row(TWO, { marketplace_account_id: "secret" })], error: null }, none);
  expect(answer).toMatchObject({ ok: true, sides: [{ hasAccount: false }, { hasAccount: true }] });
  expect(JSON.stringify(answer)).not.toContain("secret");
});

it("the merge call: only the codes in the one list say that nothing was written; every other error, and an empty answer, is no answer", async () => {
  expect(nothingWritten).toEqual({
    "55P03": "try_again", "57014": "try_again", "40P01": "try_again",
    "42501": "not_allowed", "22023": "invalid", P0001: "server_error",
    PGRST202: "not_available", "42883": "not_available",
  });
  const call = (answer: { data: unknown; error: unknown }) =>
    sendMerge({ rpc: async () => answer } as never, "t1", {
      keepId: ONE, mergeId: TWO, keepUpdatedAt: "x", mergeUpdatedAt: "x", accepted: [],
    });
  const raised = (code: string | undefined, message = "boom Ann") => call({ data: null, error: { code, message } });
  for (const [code, reason] of Object.entries(nothingWritten))
    expect(await raised(code), code).toEqual({ ok: false, reason });
  // The guards' own words, under P0001.
  for (const [message, reason] of [["customer_merged", "merged"], ["customer_anonymised", "anonymised"], ["try_again", "try_again"]])
    expect(await raised("P0001", message), message).toEqual({ ok: false, reason });
  for (const code of [undefined, "", "08006", "08P01", "57P01", "XX000", "42703", "23503", "PGRST000", "PGRST001", "PGRST003", "PGRST301", "502", "toString"])
    expect(await raised(code), String(code)).toEqual({ ok: false, reason: "no_answer" });
  for (const data of [null, "", "<html>", []])
    expect(await call({ data, error: null }), JSON.stringify(data)).toEqual({ ok: false, reason: "no_answer" });
});
