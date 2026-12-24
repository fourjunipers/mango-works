/**
 * The Dashboard's sales card (sales plan, section 6): today and this month,
 * as the Sales page asks for them. The page and the card meet in a browser
 * in e2e-built/sales.spec.ts.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { roles } from "@/lib/roles";
import { summary } from "@/lib/sales-fixtures";

const PATONG = { id: "11111111-1111-4111-8111-111111111111", name: "Patong", timezone: "Asia/Bangkok", is_default: true };
const AUCKLAND = { id: "22222222-2222-4222-8222-222222222222", name: "Auckland", timezone: "Pacific/Auckland", is_default: false };
const HONOLULU = { id: "33333333-3333-4333-8333-333333333333", name: "Honolulu", timezone: "Pacific/Honolulu", is_default: false };

type Filters = Record<string, string>;
const db = vi.hoisted(() => ({
  asked: [] as { fn: string; filters: Record<string, string> }[],
  read: 0,
  places: [] as unknown[] | null,
  fails: (() => null) as (filters: Record<string, string>) => string | null,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  useRouter: () => ({ refresh() {} }),
}));
vi.mock("@/lib/session", () => ({ requireMembership: async () => null }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => {
    db.read++;
    const answer = { data: db.places, error: db.places ? null : { code: "XX000" } };
    const query = { select: () => query, eq: () => query, order: () => query, then: (done: (a: unknown) => void) => done(answer) };
    return {
      from: () => query,
      rpc: async (fn: string, { p_filters }: { p_filters: Filters }) => {
        db.asked.push({ fn, filters: p_filters });
        const code = db.fails(p_filters);
        if (code) return { data: null, error: { code, message: "x" } };
        const made = summary();
        const sales = p_filters.from === p_filters.to ? 417_300 : 9_876_500;
        return { data: { ...made, totals: { ...made.totals, sales } }, error: null };
      },
    };
  },
}));
const { SalesCard, SalesCardFigures } = await import("./sales-card");

const tenant = { id: "t", slug: "bsr", timezone: "Asia/Bangkok" };
const html = (node: ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
const card = async () => html(await SalesCardFigures({ tenant }));
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  at("2026-12-24T03:00:00Z");
  Object.assign(db, { asked: [], read: 0, places: [PATONG], fails: () => null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("who gets it", () => {
  it.each(roles.filter((r) => r !== "owner" && r !== "manager"))("%s: neither the figure nor the read", (role) => {
    expect(html(<SalesCard tenant={tenant} role={role} />)).toBe("");
    expect(db).toMatchObject({ read: 0, asked: [] });
  });
  it.each(["owner", "manager"] as const)("%s: it stands there at once, with no figure until there is one", (role) => {
    const first = html(<SalesCard tenant={tenant} role={role} />);
    expect(words(first)).toMatch(/Sales .*Today .*This month/);
    expect(first).toContain('href="/bsr/reports/sales?period=month"');
    expect(first).not.toMatch(/฿|\d[.,]\d\d/);
  });
});

describe("the two figures", () => {
  it("are the summary's, and lead to the page with their period", async () => {
    const markup = await card();
    expect(words(markup)).toMatch(/Today .*฿4,173\.00 .*This month .*฿98,765\.00/);
    expect(markup).toContain('href="/bsr/reports/sales"');
    expect(markup).toContain('href="/bsr/reports/sales?period=month"');
  });
  it("ask for what the page asks for: today and this month, of every location and method", async () => {
    await card();
    expect(db.asked).toEqual([
      { fn: "sales_summary", filters: { from: "2026-12-24", to: "2026-12-24", compare_from: "2026-12-23", compare_to: "2026-12-23" } },
      { fn: "sales_summary", filters: { from: "2026-12-01", to: "2026-12-24", compare_from: "2026-11-01", compare_to: "2026-11-24" } },
    ]);
  });
  it("the day after midnight: a new day, and in a new month a new month", async () => {
    at("2026-12-31T16:59:00Z");
    expect(words(await card())).toMatch(/Today Thu, Dec 31, 2026 .*This month December 2026/);
    at("2026-12-31T17:00:00Z");
    expect(words(await card())).toMatch(/Today Fri, Jan 1, 2027 .*This month January 2027/);
    expect(db.asked.slice(2).map((a) => [a.filters.from, a.filters.to])).toEqual([
      ["2027-01-01", "2027-01-01"],
      ["2027-01-01", "2027-01-01"],
    ]);
  });
  it("several locations in two time zones: today is the default one's, as on the page, and none is left out", async () => {
    // Dec 24 in Patong, Dec 25 in Auckland, still Dec 23 in Honolulu.
    at("2026-12-24T11:00:00Z");
    db.places = [AUCKLAND, PATONG, HONOLULU];
    // The shop's own zone is its default location's.
    const read = html(await SalesCardFigures({ tenant: { ...tenant, timezone: AUCKLAND.timezone } }));
    expect(words(read)).toContain("Today Fri, Dec 25, 2026");
    for (const { filters } of db.asked) {
      expect(filters.to).toBe("2026-12-25");
      expect(filters).not.toHaveProperty("location_id");
    }
  });
});

describe("a read that fails", () => {
  const FIGURE = /฿|\d[.,]\d\d/;
  it("says so, shows no figure and offers to try again", async () => {
    db.fails = () => "XX000";
    const markup = await card();
    expect(words(markup).match(/This figure could not be read\./g)).toHaveLength(2);
    expect(markup).not.toMatch(FIGURE);
    expect(words(markup)).toContain("Try again");
  });
  it("one of the two: the other stands", async () => {
    db.fails = (f) => (f.from === f.to ? null : "57014");
    const markup = words(await card());
    expect(markup).toContain("฿4,173.00");
    expect(markup.match(/This figure could not be read\./g)).toHaveLength(1);
    expect(markup).not.toContain("0.00 This");
  });
  it("the locations: nobody knows which day it is there, so nothing is asked and nothing shown", async () => {
    db.places = null;
    const markup = await card();
    expect(markup).not.toMatch(FIGURE);
    expect(words(markup)).toContain("This figure could not be read.");
    expect(db.asked).toEqual([]);
  });
  it("an app ahead of its database says that it comes later", async () => {
    db.fails = () => "PGRST202";
    const markup = await card();
    expect(words(markup)).toContain("This report is not available yet.");
    expect(markup).not.toMatch(FIGURE);
    expect(words(markup)).not.toContain("Try again");
  });
});
