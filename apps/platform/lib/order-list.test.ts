import { describe, expect, it } from "vitest";
import {
  fullFilterCount,
  listFilters,
  listHref,
  pageCount,
  pageSize,
  listWhen,
  sameYear,
  parseListQuery,
} from "./order-list";

const BKK = "Asia/Bangkok";
// 4 Dec 2026, 15:00 in Bangkok.
const now = new Date("2026-12-04T08:00:00Z");
const UUID = "0b7c1f6e-3c1d-4f7a-9a51-1f2d3c4b5a69";

describe("parseListQuery", () => {
  it("keeps only what it knows", () => {
    const q = parseListQuery({
      q: "  DEMO-008 ",
      filter: "nope",
      status: ["reserved", "bogus", "picked_up"],
      pay: "unpaid",
      channel: ["walk_in", "fax"],
      atRisk: "1",
      shortage: "yes",
      place: "not-a-uuid",
      from: "2026-12-01",
      to: "2026-13-45",
      sort: "pickup",
      dir: "sideways",
      page: "0",
    });
    expect(q).toEqual({
      q: "DEMO-008",
      filter: "all",
      statuses: ["reserved", "picked_up"],
      payment: ["unpaid"],
      channels: ["walk_in"],
      atRisk: true,
      shortage: false,
      overdue: false,
      place: null,
      from: "2026-12-01",
      to: null,
      sort: "pickup",
      dir: null,
      page: 1,
    });
  });
  it("cuts a search to what the read takes", () => {
    expect(parseListQuery({ q: "x".repeat(300) }).q).toHaveLength(200);
  });
  it("a page number is a whole number from 1", () => {
    expect(parseListQuery({ page: "3" }).page).toBe(3);
    expect(parseListQuery({ page: "2.5" }).page).toBe(1);
    expect(parseListQuery({ page: "-2" }).page).toBe(1);
  });
});

describe("listFilters", () => {
  const base = parseListQuery({});

  it("no filter: newest first, one page of 25", () => {
    expect(listFilters(base, now, BKK)).toEqual({ page: 1, page_size: 25 });
    expect(pageSize).toBe(25);
  });

  it("today is the shop's day, not UTC's (review of PR 109)", () => {
    // 4 Dec 2026, 20:00 UTC is already 5 Dec, 03:00 in Bangkok.
    const late = new Date("2026-12-04T20:00:00Z");
    const f = listFilters(parseListQuery({ filter: "today" }), late, BKK);
    expect(f.from).toBe("2026-12-04T17:00:00.000Z");
    expect(f.to).toBe("2026-12-05T17:00:00.000Z");
    // And the other way: 4 Dec, 02:00 UTC is still 3 Dec in New York.
    const early = new Date("2026-12-04T02:00:00Z");
    const g = listFilters(
      parseListQuery({ filter: "today" }),
      early,
      "America/New_York",
    );
    expect(g.from).toBe("2026-12-03T05:00:00.000Z");
    expect(g.to).toBe("2026-12-04T05:00:00.000Z");
  });

  it("the search goes as typed (plate, phone, #number, name)", () => {
    for (const q of ["DEMO-008", "081 234 5125", "#12", "Somchai"])
      expect(listFilters(parseListQuery({ q }), now, BKK).q).toBe(q);
  });

  it("today: orders on the go during the shop's day", () => {
    const f = listFilters(parseListQuery({ filter: "today" }), now, BKK);
    expect(f.from).toBe("2026-12-03T17:00:00.000Z");
    expect(f.to).toBe("2026-12-04T17:00:00.000Z");
    expect(f.statuses).not.toContain("canceled");
    expect(f.statuses).not.toContain("archived");
  });

  it("upcoming, out now, overdue and unpaid", () => {
    const of = (filter: string) =>
      listFilters(parseListQuery({ filter }), now, BKK);
    expect(of("upcoming")).toMatchObject({
      statuses: ["held", "requested", "reserved"],
      from: now.toISOString(),
      sort: "pickup",
      direction: "asc",
    });
    expect(of("outNow").statuses).toEqual(["picked_up", "mixed"]);
    expect(of("overdue").overdue).toBe(true);
    expect(of("unpaid").payment_statuses).toEqual(["unpaid", "partly_paid"]);
  });

  it("the full filters go on top of the quick one", () => {
    const f = listFilters(
      parseListQuery({
        filter: "upcoming",
        status: "held",
        channel: "phone",
        atRisk: "1",
        overdue: "1",
        shortage: "1",
        place: UUID,
        sort: "number",
        dir: "desc",
        page: "2",
      }),
      now,
      BKK,
    );
    expect(f).toMatchObject({
      statuses: ["held"],
      channels: ["phone"],
      at_risk: true,
      overdue: true,
      shortage: true,
      location_id: UUID,
      sort: "number",
      direction: "desc",
      page: 2,
    });
  });

  it("dates are whole days in the shop's zone, the last day included", () => {
    const f = listFilters(
      parseListQuery({ from: "2026-12-10", to: "2026-12-12" }),
      now,
      BKK,
    );
    expect(f.from).toBe("2026-12-09T17:00:00.000Z");
    expect(f.to).toBe("2026-12-12T17:00:00.000Z");
  });

  it("a 'to' before 'from' is taken the other way round, never refused", () => {
    const f = listFilters(
      parseListQuery({ from: "2026-12-12", to: "2026-12-10" }),
      now,
      BKK,
    );
    expect(f.from).toBe("2026-12-09T17:00:00.000Z");
    expect(f.to).toBe("2026-12-12T17:00:00.000Z");
  });

  it("follows a time zone with daylight saving (a day of 23 hours)", () => {
    const f = listFilters(
      parseListQuery({ from: "2026-03-08", to: "2026-03-08" }),
      now,
      "America/New_York",
    );
    expect(Date.parse(f.to as string) - Date.parse(f.from as string)).toBe(
      23 * 3_600_000,
    );
  });
});

describe("listHref", () => {
  it("writes the query back, and a change goes back to page 1", () => {
    const q = parseListQuery({
      q: "DEMO",
      filter: "overdue",
      status: ["held", "reserved"],
      page: "3",
    });
    expect(listHref("bsr", q, { page: 3 })).toBe(
      "/bsr/orders?q=DEMO&filter=overdue&status=held&status=reserved&page=3",
    );
    expect(listHref("bsr", q, { filter: "all" })).toBe(
      "/bsr/orders?q=DEMO&status=held&status=reserved",
    );
    expect(
      parseListQuery(Object.fromEntries(new URLSearchParams("q=a"))),
    ).toMatchObject({ q: "a" });
  });
  it("an empty query is the bare list", () => {
    expect(listHref("bsr", parseListQuery({}))).toBe("/bsr/orders");
  });
});

describe("fullFilterCount and pageCount", () => {
  it("counts each full filter in use once", () => {
    expect(fullFilterCount(parseListQuery({}))).toBe(0);
    expect(
      fullFilterCount(
        parseListQuery({
          status: ["held", "draft"],
          from: "2026-12-01",
          to: "2026-12-02",
          atRisk: "1",
        }),
      ),
    ).toBe(3);
  });
  it("at least one page", () => {
    expect(pageCount({ total: 0, page_size: 25 })).toBe(1);
    expect(pageCount({ total: 25, page_size: 25 })).toBe(1);
    expect(pageCount({ total: 26, page_size: 25 })).toBe(2);
  });
});

describe("sameYear", () => {
  it("in the shop's zone: New Year's Eve evening in UTC is already next year in Bangkok", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    expect(sameYear("2026-12-31T16:59:00Z", now, BKK)).toBe(true);
    expect(sameYear("2026-12-31T17:00:00Z", now, BKK)).toBe(false);
    expect(sameYear("2025-12-31T23:00:00Z", now, BKK)).toBe(true);
  });
});

// Review of PR 109: the list says the year only for a date outside this one
// (in the shop's zone); the page uses listWhen() (kills "year format
// swapped in the page").
describe("listWhen", () => {
  const now = new Date("2026-12-04T05:00:00Z");
  it("no year this year, the year for another one", () => {
    const thisYear = listWhen("2026-03-05T03:00:00Z", now, "Asia/Bangkok", "en-GB");
    const lastYear = listWhen("2025-03-05T03:00:00Z", now, "Asia/Bangkok", "en-GB");
    const nextYear = listWhen("2027-01-02T03:00:00Z", now, "Asia/Bangkok", "en-GB");
    expect(thisYear).toContain("5 Mar");
    expect(thisYear).not.toMatch(/20\d\d/);
    expect(lastYear).toContain("2025");
    expect(nextYear).toContain("2027");
  });

  it("in the shop's zone: 31 Dec 17:00 UTC is next year in Bangkok", () => {
    expect(listWhen("2026-12-31T17:00:00Z", now, "Asia/Bangkok", "en-GB")).toContain("2027");
    expect(listWhen("2026-12-31T16:59:00Z", now, "Asia/Bangkok", "en-GB")).not.toMatch(/20\d\d/);
  });
});
