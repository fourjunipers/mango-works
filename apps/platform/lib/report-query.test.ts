/**
 * What the address of a report asks for. A filter that can't be read is a
 * problem that is said, never left out: a page that dropped it would show
 * more than was asked for and look right.
 */
import { describe, expect, it } from "vitest";
import { parseReportQuery, reportHref } from "./report-query";

const id = "0b7b2c52-5d0e-4a39-9a52-0a3a5f3a9a01";
const parse = (text: string) => {
  const params: Record<string, string | string[]> = {};
  for (const key of new Set(new URLSearchParams(text).keys())) {
    const all = new URLSearchParams(text).getAll(key);
    params[key] = all.length > 1 ? all : all[0];
  }
  return parseReportQuery(params);
};

describe("parseReportQuery", () => {
  it("starts with today, every location, method and person", () => {
    expect(parse("")).toEqual({
      period: "today",
      from: "",
      to: "",
      place: null,
      method: null,
      who: null,
      drawer: null,
      page: 1,
      problem: false,
    });
  });
  it("reads what the filters send; an empty choice is all", () => {
    expect(
      parse(`period=own&from=2026-12-01&to=2026-12-23&place=${id}&method=cash&who=${id}`),
    ).toMatchObject({ period: "own", from: "2026-12-01", to: "2026-12-23", place: id, method: "cash", who: id, problem: false });
    expect(parse("method=terminal")).toMatchObject({ method: "terminal", problem: false });
    expect(parse("place=&method=&who=")).toMatchObject({ place: null, method: null, who: null, problem: false });
  });
  it.each([
    "period=decade",
    "place=patong",
    "method=gold",
    "who=1",
    "drawer=x",
    "page=0",
    "page=1.5",
    `place=${id}&place=${id}`,
  ])("%s is a problem, not no filter", (text) => {
    expect(parse(text).problem).toBe(true);
  });
});

describe("reportHref", () => {
  const q = parse(`period=own&from=2026-12-01&to=2026-12-23&place=${id}&method=cash`);
  it("keeps the query and changes what is asked", () => {
    expect(reportHref("bsr", "sales", q, { method: null })).toBe(
      `/bsr/reports/sales?period=own&from=2026-12-01&to=2026-12-23&place=${id}`,
    );
  });
  it("leaves own dates out of another period, and today out altogether", () => {
    expect(reportHref("bsr", "sales", q, { period: "month", place: null, method: null })).toBe(
      "/bsr/reports/sales?period=month",
    );
    expect(reportHref("bsr", "cash-out", parse(""))).toBe("/bsr/reports/cash-out");
  });
  it("what it writes reads back the same", () => {
    const text = reportHref("bsr", "sales", { ...q, page: 3, who: id, drawer: id }, {});
    expect(parse(text.split("?")[1])).toEqual({ ...q, page: 3, who: id, drawer: id });
  });
});
