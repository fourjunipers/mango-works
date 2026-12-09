// waitForRestReady(): the test setup waits until PostgREST has loaded its
// schema cache with the schema as it is in the database (PR 2e: in CI the
// tests started while PostgREST was still in its reconnect back-off and got
// 503 PGRST002). A fake PostgREST and a fake clock: no stack needed.
import { describe, expect, it } from "vitest";
import { cacheFingerprint, waitForRestReady, type Fetch } from "./rest-ready.mts";

const ADMIN = "http://127.0.0.1:55535";

/** A schema cache as PostgREST's admin /schema_cache gives it. */
const cache = (tables: Record<string, string[]>, routines: string[]) => ({
  dbTables: Object.entries(tables).map(([name, cols]) => {
    const [qiSchema, qiName] = name.split(".");
    return [
      { qiSchema, qiName },
      { tableColumns: Object.fromEntries(cols.map((c) => [c, { colName: c }])) },
    ];
  }),
  dbRoutines: routines.map((name) => {
    const [qiSchema, qiName] = name.split(".");
    return [{ qiSchema, qiName }, []];
  }),
  dbRelationships: [],
  dbRepresentations: [],
  dbMediaHandlers: [],
});

const NOW = cache({ "public.shops": ["name", "id"], "platform.orders": ["id"] }, [
  "platform.create_order",
]);
const OLD = cache({ "public.shops": ["name", "id"] }, []);
const EXPECTED = [
  "F platform.create_order",
  "R platform.orders:id",
  "R public.shops:id,name",
];

/** PostgREST answering from a script: one entry per /ready call. */
function fakeRest(script: ("starting" | "down" | "old" | "now")[]) {
  let i = 0;
  let state = script[0];
  const calls: string[] = [];
  const fetchFn: Fetch = async (url) => {
    calls.push(url.replace(ADMIN, ""));
    if (url.endsWith("/ready")) state = script[Math.min(i++, script.length - 1)];
    if (state === "down") throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    if (url.endsWith("/ready"))
      return state === "starting"
        ? { status: 503, text: async () => "" }
        : { status: 200, text: async () => "" };
    return { status: 200, text: async () => JSON.stringify(state === "old" ? OLD : NOW) };
  };
  return { fetchFn, calls };
}

/** A clock that only moves when the wait sleeps. */
function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

describe("cacheFingerprint", () => {
  it("one line per relation with its columns in code-unit order, one per routine name", () => {
    expect(cacheFingerprint(NOW)).toEqual(EXPECTED);
  });
});

describe("waitForRestReady", () => {
  it("keeps waiting while /ready answers 503 (the cache not loaded), and returns once it is loaded with the schema as it is", async () => {
    const rest = fakeRest(["starting", "starting", "starting", "now"]);
    const clock = fakeClock();
    const { waitedMs } = await waitForRestReady({
      adminUrl: ADMIN, expected: EXPECTED, intervalMs: 250, ...clock, fetchFn: rest.fetchFn,
    });
    expect(rest.calls.filter((c) => c === "/ready")).toHaveLength(4);
    expect(rest.calls.at(-1)).toBe("/schema_cache");
    expect(waitedMs).toBe(750);
  });

  it("an old cache is not enough: /ready answers 200 but the cache lacks what the database has, so it keeps waiting", async () => {
    const rest = fakeRest(["old", "old", "now"]);
    const clock = fakeClock();
    const { waitedMs } = await waitForRestReady({
      adminUrl: ADMIN, expected: EXPECTED, intervalMs: 250, ...clock, fetchFn: rest.fetchFn,
    });
    expect(rest.calls.filter((c) => c === "/schema_cache")).toHaveLength(3);
    expect(waitedMs).toBe(500);
  });

  it("no answer at all (PostgREST not up yet) is waited through too", async () => {
    const rest = fakeRest(["down", "starting", "now"]);
    const { waitedMs } = await waitForRestReady({
      adminUrl: ADMIN, expected: EXPECTED, intervalMs: 250, ...fakeClock(), fetchFn: rest.fetchFn,
    });
    expect(waitedMs).toBe(500);
  });

  it("fails at its limit with a clear error that gives PostgREST's last answer (/ready 503)", async () => {
    const rest = fakeRest(["starting"]);
    await expect(
      waitForRestReady({
        adminUrl: ADMIN, expected: EXPECTED, limitMs: 60_000, intervalMs: 250, ...fakeClock(), fetchFn: rest.fetchFn,
      }),
    ).rejects.toThrow(
      /PostgREST was not ready with the schema as it is after 60 s \(http:\/\/127\.0\.0\.1:55535\)\. Its last answer: \/ready answered 503/,
    );
    // It asked all along, not once.
    expect(rest.calls.filter((c) => c === "/ready").length).toBeGreaterThan(200);
  });

  it("fails at its limit naming what the old cache lacks", async () => {
    await expect(
      waitForRestReady({
        adminUrl: ADMIN, expected: EXPECTED, limitMs: 2_000, intervalMs: 250, ...fakeClock(), fetchFn: fakeRest(["old"]).fetchFn,
      }),
    ).rejects.toThrow(
      /after 2 s .*\/ready answered 200, but its schema cache differs from the database: 2 missing \(F platform\.create_order; R platform\.orders:id\), 0 extra/,
    );
  });

  it("fails at its limit when nothing answers, with the connection error", async () => {
    await expect(
      waitForRestReady({
        adminUrl: ADMIN, expected: EXPECTED, limitMs: 1_000, intervalMs: 250, ...fakeClock(), fetchFn: fakeRest(["down"]).fetchFn,
      }),
    ).rejects.toThrow(/Its last answer: no answer from http:\/\/127\.0\.0\.1:55535\/ready \(ECONNREFUSED\)/);
  });
});
