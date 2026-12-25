import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Merging two customers who both have a passport number (file storage part
 * 4b): which one stays, with the real lock over a small stand-in that keeps
 * to the rules of merge_customers() and save_customer() (20270101003620).
 * tests/db/customer-merge-number.test.ts asks the real ones. Made-up numbers.
 */
vi.mock("server-only", () => ({}));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
const { sendMerge, readMergePair } = await import("./customer-merge-data");
const { mergeDetails, mergePlan } = await import("./customer-merge");
const { filesConfig } = await import("./files/config");
const { lockPassportNumber, readPassportNumber } = await import("./files/passport-number");

const [KEEP, MERGE] = ["00000000-0000-4000-8000-0000000000c1", "00000000-0000-4000-8000-0000000000c2"];
const key = (id: string) => `${id}:${randomBytes(32).toString("base64")}`;
const [K1, K2] = [key("k1"), key("k2")];
const keys = (value: string) => vi.stubEnv("FILES_KEYS", value);
const locked = (number: string) => {
  const made = lockPassportNumber(filesConfig()!.keys, "t1", number);
  if (!made.ok) throw new Error(made.reason);
  return made.stored;
};
const plain = (stored: unknown) => {
  const read = readPassportNumber(filesConfig()!.keys, "t1", stored as string);
  return read.ok ? read.number : null;
};

type Row = { id: string; updated_at: string; passport_number: string | null; phone: string | null; gone?: true };
let rows: Record<string, Row>;
let calls: string[];
/** What a call answers instead, by its place among the calls. */
let instead: Record<number, { data?: unknown; error?: { code: string; message: string } }>;
let clock: number;
const print = (stored: string) => stored.split(":")[2].split(".");
const db = {
  rpc: async (fn: string, args: { p_request?: Record<string, unknown>; p_customer?: Record<string, unknown> }) => {
    const r = args.p_request ?? args.p_customer!;
    calls.push(fn === "merge_customers" ? `merge accept=${r.accept_lost}` : `save ${plain(r.passport_number) ?? r.passport_number}`);
    const other = instead[calls.length];
    if (other) return { data: other.data ?? null, error: other.error ?? null };
    const answer = (data: unknown) => ({ data, error: null });
    if (fn === "save_customer") {
      const row = rows[r.id as string];
      if (row.updated_at !== r.expected_updated_at) return answer({ ok: false, reason: "stale" });
      row.passport_number = r.passport_number as string;
      row.updated_at = `t${++clock}`;
      return answer({ ok: true, id: row.id, updated_at: row.updated_at });
    }
    const [keep, merge] = [rows[r.keep_id as string], rows[r.merge_id as string]];
    if (merge.gone) return answer({ ok: false, reason: "merged", customer_id: merge.id, merged_into: keep.id });
    if (keep.updated_at !== r.keep_updated_at || merge.updated_at !== r.merge_updated_at) return answer({ ok: false, reason: "stale" });
    if (!r.accept_lost) {
      const lost: string[] = [];
      if (keep.phone && merge.phone && keep.phone !== merge.phone) lost.push("phone");
      if (keep.passport_number && merge.passport_number) {
        const [a, b] = [print(keep.passport_number), print(merge.passport_number)];
        if (a[0] !== b[0]) lost.push("passport_number_not_compared");
        else if (a[1] !== b[1]) lost.push("passport_number");
      }
      if (lost.length > 0) return answer({ ok: false, reason: "details_lost", fields: lost });
    }
    keep.passport_number ??= merge.passport_number;
    merge.gone = true;
    return answer({ ok: true, id: keep.id });
  },
  from: () => {
    let ids: string[] = [];
    const builder = {
      select: () => builder,
      eq: (column: string, value: string) => ((ids = column === "id" ? [value] : ids), builder),
      in: (_: string, values: string[]) => ((ids = values), builder),
      then: (resolve: (v: unknown) => unknown) => resolve({ data: ids.map((id) => ({ ...rows[id] })), error: null }),
    };
    return builder;
  },
} as never;
const send = (more: Partial<Parameters<typeof sendMerge>[2]> = {}) =>
  sendMerge(db, "t1", { keepId: KEEP, mergeId: MERGE, keepUpdatedAt: "a1", mergeUpdatedAt: "b1", accepted: [], ...more });

const log: unknown[][] = [];
beforeEach(() => {
  vi.stubEnv("FILES_GOOGLE_CLIENT_ID", "made-up");
  vi.stubEnv("FILES_GOOGLE_CLIENT_SECRET", "made-up");
  vi.stubEnv("FILES_DB_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("MW_SITE_URL", "https://photos.test");
  keys(K1);
  rows = {
    [KEEP]: { id: KEEP, updated_at: "a1", passport_number: locked("ZZ1"), phone: null },
    [MERGE]: { id: MERGE, updated_at: "b1", passport_number: locked("ZZ2"), phone: null },
  };
  calls = [];
  instead = {};
  clock = 0;
  log.length = 0;
  vi.spyOn(console, "error").mockImplementation((...args) => void log.push(args));
});
afterEach(() => {
  expect(inspect(log)).not.toMatch(/ZZ|v1\./);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("two different numbers", () => {
  it("not chosen yet: nothing is merged, and the page is told to ask", async () => {
    expect(await send()).toEqual({ ok: false, reason: "details_lost", fields: [], askNumber: true });
    expect(calls).toEqual(["merge accept=false"]);
    expect(await send({ numberOf: "someone else" })).toMatchObject({ askNumber: true });
  });

  it("the kept customer's stays: merged, and nothing is saved before", async () => {
    expect(await send({ numberOf: KEEP })).toEqual({ ok: true });
    expect(calls).toEqual(["merge accept=false", "merge accept=true"]);
    expect(plain(rows[KEEP].passport_number)).toBe("ZZ1");
  });

  it("the other one's stays: it is put on the kept customer first, then they are merged", async () => {
    expect(await send({ numberOf: MERGE })).toEqual({ ok: true });
    expect(calls).toEqual(["merge accept=false", "save ZZ2", "merge accept=true"]);
    expect(plain(rows[KEEP].passport_number)).toBe("ZZ2");
  });

  it("another detail would be lost and wasn't ticked: nothing is saved and nothing merged", async () => {
    rows[KEEP].phone = "1";
    rows[MERGE].phone = "2";
    expect(await send({ numberOf: MERGE })).toEqual({ ok: false, reason: "details_lost", fields: ["phone"] });
    expect(calls).toEqual(["merge accept=false"]);
    expect(await send({ numberOf: MERGE, accepted: ["phone"] })).toEqual({ ok: true });
  });

  it("the merge is refused after the number was put there: the kept customer's own comes back", async () => {
    instead = { 3: { error: { code: "55P03", message: "lock ZZ" } } };
    expect(await send({ numberOf: MERGE })).toEqual({ ok: false, reason: "try_again" });
    expect(calls).toEqual(["merge accept=false", "save ZZ2", "merge accept=true", "save ZZ1"]);
    expect(plain(rows[KEEP].passport_number)).toBe("ZZ1");
    expect(rows[MERGE].gone).toBeUndefined();
  });

  it("the kept customer's own can't be put back: the page is told that the number was changed", async () => {
    instead = { 3: { error: { code: "55P03", message: "lock ZZ" } }, 4: { data: { ok: false, reason: "stale" } } };
    expect(await send({ numberOf: MERGE })).toEqual({ ok: false, reason: "try_again", numberChanged: true });
    expect(plain(rows[KEEP].passport_number)).toBe("ZZ2");
    expect(rows[MERGE].gone).toBeUndefined();
  });

  it("no answer to the merge: it may be done, so the number that was chosen is left there", async () => {
    instead = { 3: { error: { code: "08006", message: "lost" } } };
    expect(await send({ numberOf: MERGE })).toEqual({ ok: false, reason: "no_answer" });
    expect(calls).toHaveLength(3);
    expect(plain(rows[KEEP].passport_number)).toBe("ZZ2");
  });

  it("no answer to the save of the number: nothing was merged, and that is known", async () => {
    instead = { 2: { error: { code: "08006", message: "lost" } } };
    expect(await send({ numberOf: MERGE })).toEqual({ ok: false, reason: "server_error" });
    expect(calls).toHaveLength(2);
  });

  it("someone changed the kept customer in between: stale, nothing merged", async () => {
    instead = { 2: { data: { ok: false, reason: "stale" } } };
    expect(await send({ numberOf: MERGE })).toEqual({ ok: false, reason: "stale" });
    expect(rows[MERGE].gone).toBeUndefined();
  });
});

describe("two keys (a key change is running)", () => {
  it("the same number is seen as the same by our server: no question", async () => {
    rows[KEEP].passport_number = locked("zz-1");
    keys(`${K2},${K1}`);
    rows[MERGE].passport_number = locked("ZZ1");
    expect(await send()).toEqual({ ok: true });
    expect(calls).toEqual(["merge accept=false", "merge accept=true"]);
  });

  it("another number, or one that can't be read: asked", async () => {
    keys(`${K2},${K1}`);
    rows[MERGE].passport_number = locked("ZZ2");
    expect(await send()).toMatchObject({ askNumber: true });
    keys(K2);
    expect(await send()).toMatchObject({ askNumber: true });
    expect(await send({ numberOf: MERGE })).toEqual({ ok: true });
    expect(plain(rows[KEEP].passport_number)).toBe("ZZ2");
  });
});

it("switched off for the site: a number is never lost in silence, it has to be ticked", async () => {
  keys("");
  expect(await send()).toEqual({ ok: false, reason: "details_lost", fields: ["passport_number"] });
  expect(await send({ accepted: ["passport_number"] })).toEqual({ ok: true });
});

describe("what the page works out", () => {
  const none7 = Object.fromEntries(mergeDetails.map((field) => [field, null]));
  const side = (id: string, number?: object, photos?: number) =>
    ({ id, updatedAt: "x", details: none7, shown: none7, archived: false, doNotRent: false, reason: null, hasNotes: false, hasTags: false, hasAccount: false, orders: 0, number, photos }) as unknown as Parameters<typeof mergePlan>[0];
  const read = (number: string) => ({ state: "read", number });
  const none = { state: "none" };
  const unreadable = { state: "unreadable" };

  it("asks only when both have one and they aren't the same", () => {
    const asks = (a?: object, b?: object) => mergePlan(side("a", a), side("b", b)).askNumber;
    expect(asks(read("ZZ1"), read("ZZ2"))).toBe(true);
    expect(asks(read("ZZ 1"), read("zz-1"))).toBe(false);
    expect(asks(read("ZZ1"), unreadable)).toBe(true);
    expect(asks(unreadable, unreadable)).toBe(true);
    for (const pair of [[none, read("ZZ1")], [read("ZZ1"), none], [none, none], [undefined, undefined]] as const)
      expect(asks(...pair)).toBe(false);
  });

  it("only the other has one: filled in; how many photos move", () => {
    const plan = mergePlan(side("a", none, 3), side("b", read("ZZ1"), 2));
    expect(plan.filled).toEqual(["passport_number"]);
    expect(plan.photos).toBe(2);
    expect(mergePlan(side("a", read("ZZ1")), side("b", none)).filled).toEqual([]);
  });

  it("named by the database while the page can't show it: a detail with no value", () => {
    expect(mergePlan(side("a"), side("b"), ["passport_number"]).lost).toEqual([{ field: "passport_number", value: null }]);
  });
});

describe("the page's read", () => {
  const ready = (id: string) => ({ id, state: "ready", problem: null });
  const client = (photos: unknown) => ({
    from: (name: string) => {
      const builder = {
        select: () => builder, eq: () => builder, in: () => builder,
        then: (resolve: (v: unknown) => unknown) =>
          resolve(name === "orders" ? { count: 0, error: null } : {
            data: Object.values(rows).map((row) => ({
              full_name: "Made Up", email: null, line_id: null, nationality: null, language: null, local_address: null, notes: null, tags: [],
              do_not_rent: false, do_not_rent_reason: null, archived_at: null, merged_into_id: null, anonymised_at: null, marketplace_account_id: null, ...row,
            })),
            error: null,
          }),
      };
      return builder;
    },
    rpc: async () => (photos === "error" ? { data: null, error: { message: "x" } } : { data: { ok: true, files: photos }, error: null }),
  }) as never;

  it("the plain numbers and how many photos each has; never the stored text", async () => {
    rows[MERGE].passport_number = null;
    const answer = await readMergePair(client([ready("f"), ready("g")]), "t1", KEEP, MERGE, "en");
    expect(answer).toMatchObject({ ok: true, sides: [{ number: { state: "read", number: "ZZ1" }, photos: 2 }, { number: { state: "none" }, photos: 2 }] });
    expect(JSON.stringify(answer)).not.toContain("v1.");
  });

  it("counts only photos that are in Drive: not one still being checked, that never arrived, or that Drive no longer has", async () => {
    const list = [ready("f"), { ...ready("g"), problem: "in_bin" }, { ...ready("h"), problem: "not_in_drive" }, { ...ready("i"), state: "uploading" }, { ...ready("j"), state: "failed" }];
    expect(await readMergePair(client(list), "t1", KEEP, MERGE, "en")).toMatchObject({ ok: true, sides: [{ photos: 2 }, { photos: 2 }] });
  });

  it("switched off: neither, and photos that can't be counted are a page that can't be read", async () => {
    expect(await readMergePair(client("error"), "t1", KEEP, MERGE, "en")).toEqual({ ok: false, reason: "read_failed" });
    keys("");
    const answer = await readMergePair(client("error"), "t1", KEEP, MERGE, "en");
    expect(answer.ok && answer.sides.map((s) => [s.number, s.photos])).toEqual([[undefined, undefined], [undefined, undefined]]);
  });
});
