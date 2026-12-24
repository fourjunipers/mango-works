/**
 * Who gets into the reports (sales plan, section 6): owners and managers. The
 * pages, the list's next rows and the CSV's address each ask by themselves,
 * before they read anything: hiding a link is not a door. The database asks
 * again (tests/db/report-screens.test.ts), and a browser tries every address
 * as every role (e2e-built/sales.spec.ts).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { roles, type Role } from "@/lib/roles";

const state = vi.hoisted(() => ({ role: "owner" as string | null, rpc: [] as string[] }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => {
    // A removed member, or another shop: no membership, so no page.
    if (state.role === null) throw new Error("NOT_FOUND");
    return {
      user: { id: "u" },
      membership: { role: state.role, tenant: { id: "t", slug: "bsr", timezone: "Asia/Bangkok", currency: "THB" } },
    };
  },
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (fn: string) => {
      state.rpc.push(fn);
      return { data: null, error: { code: "XX000", message: "x" } };
    },
    from: () => {
      state.rpc.push("from");
      throw new Error("read");
    },
  }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
  getLocale: async () => "en",
}));

const { requireReports } = await import("@/lib/report-access");
const { moreSales } = await import("@/app/[tenant]/reports/sales/actions");
const { GET } = await import("@/app/[tenant]/reports/sales/export/route");

beforeEach(() => {
  state.rpc = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const dates = { from: "2026-12-01", to: "2026-12-23", compare_from: "2026-11-01", compare_to: "2026-11-23" };
const cursor = { at: "2026-12-23T05:00:00.123456Z", id: "0b7b2c52-5d0e-4a39-9a52-0a3a5f3a9a01" };
const get = (query = "period=own&from=2026-12-01&to=2026-12-23") =>
  GET(new Request(`http://localhost/bsr/reports/sales/export?${query}`) as never, {
    params: Promise.resolve({ tenant: "bsr" }),
  } as never);
const refused: (Role | null)[] = [...roles.filter((r) => r !== "owner" && r !== "manager"), null];

describe("who is let in", () => {
  it.each(["owner", "manager"] as const)("%s", async (role) => {
    state.role = role;
    expect((await requireReports("bsr")).tenantId).toBe("t");
  });
  it.each(refused)("%s: not found, and nothing read", async (role) => {
    state.role = role;
    await expect(requireReports("bsr")).rejects.toThrow("NOT_FOUND");
    await expect(get()).rejects.toThrow("NOT_FOUND");
    await expect(moreSales("bsr", dates, cursor)).rejects.toThrow("NOT_FOUND");
    expect(state.rpc).toEqual([]);
  });
});

describe("the next rows", () => {
  it.each([
    [{ ...dates, from: "x" }, cursor],
    [{ ...dates, method: "gold" }, cursor],
    [{ ...dates, location_id: "patong" }, cursor],
    [{ ...dates, recorded_by: "1" }, cursor],
    [dates, { at: "x".repeat(200), id: cursor.id }],
    [dates, { at: cursor.at, id: "1" }],
    [null, cursor],
    [dates, null],
  ])("a request that is no request reads nothing (%#)", async (filters, after) => {
    state.role = "owner";
    expect(await moreSales("bsr", filters as never, after as never)).toEqual({ kind: "invalid" });
    expect(state.rpc).toEqual([]);
  });
});

describe("the CSV's address", () => {
  it.each(["period=own&from=2026-12-05&to=2026-12-01", "method=gold", "place=x", "period=own", "period=own&from=2026-12-01&to=2026-12-23&method=cash&method=card", "period=own&from=2026-12-01&from=2026-12-02&to=2026-12-23"])(
    "%s is refused and is no file",
    async (query) => {
      state.role = "owner";
      const answer = await get(query);
      expect(answer.status).toBe(400);
      expect(answer.headers.get("content-type")).not.toContain("csv");
      expect(state.rpc).not.toContain("sales_rows");
    },
  );
  it("a read that fails is no file either, and is not kept", async () => {
    state.role = "owner";
    const answer = await get();
    expect(answer.status).toBe(503);
    expect(await answer.json()).toEqual({ reason: "failed" });
    expect(answer.headers.get("cache-control")).toBe("no-store");
  });
});

describe("every file of the reports asks first", () => {
  const dir = fileURLToPath(new URL("../app/[tenant]/reports", import.meta.url));
  const entries = (at: string): string[] =>
    readdirSync(at, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? entries(join(at, e.name)) : /^(page\.tsx|route\.ts|actions\.ts)$/.test(e.name) ? [join(at, e.name)] : [],
    );
  const all = entries(dir);
  it("there are six", () => expect(all).toHaveLength(6));
  it.each(all)("%s", (path) => {
    const code = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "");
    const body = code.slice(path.endsWith("page.tsx") ? code.indexOf("export default") : code.search(/export async function (GET|moreSales)/));
    const door = body.indexOf("await requireReports(slug)");
    expect(door).toBeGreaterThan(0);
    // Only the address is read before it.
    expect(body.slice(0, door).match(/await\s+[\w.(\[ ]+/g) ?? []).toEqual(
      expect.not.arrayContaining([expect.stringMatching(/get|read|sales|owed|cash|create/i)]),
    );
  });
});
