/**
 * The run that copies signed agreements into the shops' own Drives: which
 * shop it leaves alone, when it ends, and that a signature never feels it.
 * The database and Google are made up; the whole way is
 * tests/db/agreement-drive.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shortAgreement } from "../agreement/pdf-samples";
import { testConfig } from "@/tests/files-test-kit";
import type { FilesDb } from "./connect";

const world = vi.hoisted(() => ({ config: null as unknown, later: [] as (() => Promise<void>)[], after: true }));
vi.mock("next/server", () => ({
  after: (work: () => Promise<void>) => {
    if (!world.after) throw new Error("outside a request");
    world.later.push(work);
  },
}));
vi.mock("./requests", () => ({ serverDb: () => { throw new Error("no database"); } }));
vi.mock("./config", async (real) => ({ ...(await real<object>()), filesConfig: () => world.config }));
const { copyName, runAgreementCopies } = await import("./agreement-copy");
const { copyAgreementSoon } = await import("./agreement-copy-soon");
const { filesConfig: realConfig } = await vi.importActual<typeof import("./config")>("./config");

world.config = realConfig({
  FILES_GOOGLE_CLIENT_ID: "client-id.apps.example.test", FILES_GOOGLE_CLIENT_SECRET: "made-up-client-secret",
  FILES_KEYS: `k1:${Buffer.alloc(32, 7).toString("base64")}`, FILES_DB_SECRET: "ab".repeat(32), MW_SITE_URL: "http://localhost:3200",
});
const config = world.config as ReturnType<typeof testConfig>;
const never: typeof fetch = async () => { throw new TypeError("fetch failed"); };

/** Hands out the copies of `shops` in turn; every start is refused with `reason`. */
function database(shops: string[], reason: string) {
  const asked: { fn: string; args: Record<string, unknown> }[] = [];
  const waiting = [...shops];
  const db: FilesDb = {
    rpc: async (fn, args) => {
      asked.push({ fn, args });
      if (fn === "start_agreement_copy") return { data: { ok: false, reason }, error: null };
      const skip = (args.p_skip_tenant_ids ?? []) as string[];
      const at = waiting.findIndex((shop) => !skip.includes(shop));
      if (at === -1) return { data: { ok: true, copy: null }, error: null };
      const [shop] = waiting.splice(at, 1);
      return { data: { ok: true, copy: { tenant_id: shop, agreement_id: `a${asked.length}`, agreement: shortAgreement } }, error: null };
    },
  };
  return { db, asked, starts: () => asked.filter((a) => a.fn === "start_agreement_copy").map((a) => a.args.p_tenant_id) };
}
const run = (db: FilesDb, more: object = {}) => runAgreementCopies(config, never, db, more);

describe("the run", () => {
  it("a shop has its share, and then the next one gets its turn", async () => {
    const { db, starts } = database(["a", "a", "a", "b"], "try_again");
    expect(await run(db, { perShop: 2 })).toEqual({ tried: 3, copied: 0, notYet: 3, stopped: false });
    expect(starts()).toEqual(["a", "a", "b"]);
  });
  it("a shop that isn't connected any more is left alone for the rest of the run", async () => {
    const { db, starts } = database(["a", "a", "b"], "not_connected");
    await run(db);
    expect(starts()).toEqual(["a", "b"]);
  });
  it("shops whose Drive was silent earlier in the same run are not asked", async () => {
    const { db, starts } = database(["a", "b"], "try_again");
    await run(db, { silent: new Set(["a"]) });
    expect(starts()).toEqual(["b"]);
  });
  it("none is begun when the time is nearly up", async () => {
    const { db, asked } = database(["a"], "try_again");
    expect(await run(db, { until: Date.now() + 2_000 })).toMatchObject({ tried: 0 });
    expect(asked).toEqual([]);
  });
  it("the database refuses: it stops there", async () => {
    expect(await run({ rpc: async () => ({ data: null, error: { code: "42501", message: "m" } }) })).toMatchObject({ stopped: true });
  });
  it("the file's name: the day at the shop, not in UTC, and the order's number", () => {
    const agreement = { signed_at: "2026-12-24T18:30:00Z", content: { order: { number: 7, time_zone: "Asia/Tokyo" } } };
    expect(copyName(agreement)).toBe("2026-12-25 agreement 7.pdf");
  });
});

describe("right after a sign", () => {
  let said: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    said = vi.spyOn(console, "error").mockImplementation(() => {});
    Object.assign(world, { later: [], after: true, config });
  });
  afterEach(() => said.mockRestore());

  it("it runs after the answer, and what goes wrong there reaches nobody", async () => {
    copyAgreementSoon("t1", "a1");
    expect(world.later).toHaveLength(1);
    await expect(world.later[0]()).resolves.toBeUndefined();
  });
  it("it can't even be begun: the signature stands all the same", () => {
    world.after = false;
    expect(() => copyAgreementSoon("t1", "a1")).not.toThrow();
  });
  it("file storage off: nothing", () => {
    world.config = null;
    copyAgreementSoon("t1", "a1");
    expect(world.later).toEqual([]);
  });
});
