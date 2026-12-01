import { describe, expect, it } from "vitest";
import { buildBoard } from "./dashboard";
import { overdueItems, type OverdueAlert } from "./overdue-alerts";

const alert = (over: Partial<OverdueAlert> = {}): OverdueAlert => ({
  order_id: "o1",
  order_number: 1042,
  rental_id: "r1",
  product_name: "Honda Click 125",
  plate: "AB-1",
  ends_at: "2035-03-24T10:00:00Z",
  overdue_at: "2035-03-24T23:30:00Z",
  timezone: "Asia/Bangkok",
  days_late: 2,
  alert_day: 1,
  alert_queued: true,
  ...over,
});

describe("late rentals on the Dashboard", () => {
  it("one item per rental in Late › Overdue vehicles, dated in the place's own calendar", () => {
    const items = overdueItems(
      [alert(), alert({ rental_id: "r2", plate: null })],
      "riverside",
      (a, item) => `${item} · #${a.order_number} · ${a.days_late}`,
    );
    expect(items[0]).toEqual({
      id: "overdue-r1",
      kind: "overdueBike",
      // 23:30 UTC on the 24th is the 25th in Bangkok.
      date: { year: 2035, month: 3, day: 25 },
      title: "Honda Click 125 (AB-1) · #1042 · 2",
      href: "/riverside/orders?filter=overdue&q=1042",
    });
    expect(items[1]!.title).toBe("Honda Click 125 · #1042 · 2");
    const board = buildBoard(items, { year: 2035, month: 3, day: 27 });
    expect(board.late.count).toBe(2);
    expect(board.late.sections.overdueBikes).toHaveLength(2);
  });
});
