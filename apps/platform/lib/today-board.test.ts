import { describe, expect, it } from "vitest";
import { buildBoard } from "./dashboard";
import type { OverdueAlert } from "./overdue-alerts";
import {
  atRiskPickups,
  boardItems,
  boardPlace,
  itemName,
  reasonsOf,
  type BoardItem,
  type TodayBoard,
} from "./today-board";

const BKK = "Asia/Bangkok";

function item(change: Partial<BoardItem>): BoardItem {
  return {
    tab: "today",
    kind: "pickup",
    reservation_id: "r1",
    rental_id: "n1",
    order_id: "o1",
    number: 12,
    product_id: "p1",
    product_name: "Honda Click 160",
    product_type: "vehicle",
    quantity: 1,
    location_id: "l1",
    starts_at: "2026-12-04T03:00:00Z",
    ends_at: "2026-12-06T03:00:00Z",
    state: "reserved",
    shortage: 0,
    overdue: false,
    units: [
      { unit_id: "u1", plate: "DEMO-008", label: null, status: "active" },
    ],
    at_risk: [],
    customer_name: "Somchai",
    customer_phone: "+66 81 234 5125",
    ...change,
  };
}

function board(items: BoardItem[]): TodayBoard {
  return {
    ok: true,
    date: "2026-12-04",
    time_zone: BKK,
    counts: { today: 0, tomorrow: 0, upcoming: 0, late: 0, at_risk: 0 },
    items,
  };
}

const words = {
  title: ({ product, number }: { product: string; number: number }) =>
    `${product} · #${number}`,
  when: (i: BoardItem, daysLate: number | null) =>
    `${i.kind}:${daysLate ?? "-"}`,
  who: (i: BoardItem) => i.customer_name ?? "",
};

describe("itemName", () => {
  it("names the plates, else the quantity", () => {
    expect(itemName(item({}))).toBe("Honda Click 160 (DEMO-008)");
    expect(
      itemName(
        item({
          product_name: "Demo helmet",
          units: [],
          quantity: 2,
        }),
      ),
    ).toBe("Demo helmet × 2");
    expect(
      itemName(
        item({
          units: [
            { unit_id: "a", plate: null, label: "H-01", status: "active" },
            { unit_id: "b", plate: "B-2", label: null, status: "active" },
          ],
        }),
      ),
    ).toBe("Honda Click 160 (H-01, B-2)");
  });
});

describe("boardPlace", () => {
  it("keeps the read's tab; late splits returns from missed pickups", () => {
    expect(boardPlace({ tab: "tomorrow", kind: "pickup" })).toEqual({
      tab: "tomorrow",
      section: "pickups",
    });
    expect(boardPlace({ tab: "upcoming", kind: "return" })).toEqual({
      tab: "upcoming",
      section: "returns",
    });
    expect(boardPlace({ tab: "late", kind: "return" })).toEqual({
      tab: "late",
      section: "overdueBikes",
    });
    expect(boardPlace({ tab: "late", kind: "pickup" })).toEqual({
      tab: "late",
      section: "missed",
    });
  });
});

describe("boardItems", () => {
  const alerts = [{ rental_id: "n-late", days_late: 3 } as OverdueAlert];

  it("each reservation once, opening its order, dated in the board's zone", () => {
    const [one] = boardItems(board([item({})]), [], "bsr", words);
    expect(one).toMatchObject({
      id: "board-pickup-r1",
      kind: "pickup",
      // 03:00 UTC is 10:00 in Bangkok on the 4th.
      date: { year: 2026, month: 12, day: 4 },
      at: "2026-12-04T03:00:00Z",
      place: { tab: "today", section: "pickups" },
      title: "Honda Click 160 (DEMO-008) · #12",
      who: "Somchai",
      href: "/bsr/orders/o1",
      flags: [],
    });
  });

  it("a late return past the grace has its days late; inside the grace none", () => {
    const items = boardItems(
      board([
        item({
          tab: "late",
          kind: "return",
          state: "out",
          overdue: true,
          rental_id: "n-late",
          reservation_id: "r-late",
        }),
        item({
          tab: "late",
          kind: "return",
          state: "out",
          overdue: true,
          rental_id: "n-grace",
          reservation_id: "r-grace",
        }),
      ]),
      alerts,
      "bsr",
      words,
    );
    expect(items.map((i) => i.when)).toEqual(["return:3", "return:-"]);
    expect(items.every((i) => i.place?.section === "overdueBikes")).toBe(true);
  });

  it("a pickup at risk or short is flagged with its reasons; a return is not", () => {
    const risk = [
      {
        reason: "overdue" as const,
        unit_id: "u1",
        since: null,
        other_order_id: "o9",
        short_by_minutes: null,
      },
    ];
    const [pickup, back] = boardItems(
      board([
        item({ at_risk: risk, shortage: 1 }),
        item({
          kind: "return",
          state: "out",
          at_risk: risk,
          reservation_id: "r2",
        }),
      ]),
      [],
      "bsr",
      words,
    );
    expect(pickup.flags).toEqual(["atRisk", "shortage"]);
    expect(pickup.risks).toEqual(["overdue"]);
    expect(back.flags).toEqual([]);
  });

  it("a mechanic's board (no customer) says no one", () => {
    const [one] = boardItems(
      board([item({ customer_name: undefined, customer_phone: undefined })]),
      [],
      "bsr",
      words,
    );
    expect(one.who).toBeUndefined();
  });

  it("buildBoard keeps the read's tabs and counts, sorted by moment", () => {
    const b = buildBoard(
      boardItems(
        board([
          item({ reservation_id: "b", starts_at: "2026-12-04T09:00:00Z" }),
          item({ reservation_id: "a", starts_at: "2026-12-04T02:00:00Z" }),
          item({
            reservation_id: "c",
            tab: "late",
            kind: "return",
            state: "out",
            overdue: true,
            ends_at: "2026-12-01T03:00:00Z",
          }),
          // Further out than Upcoming by date, but the read put it there.
          item({
            reservation_id: "d",
            tab: "upcoming",
            starts_at: "2026-12-13T02:00:00Z",
          }),
        ]),
        [],
        "bsr",
        words,
      ),
      { year: 2026, month: 12, day: 4 },
    );
    expect(b.today.count).toBe(2);
    expect(b.today.sections.pickups?.map((i) => i.id)).toEqual([
      "board-pickup-a",
      "board-pickup-b",
    ]);
    expect(b.late.count).toBe(1);
    expect(b.late.sections.overdueBikes?.[0].id).toBe("board-return-c");
    expect(b.upcoming.count).toBe(1);
  });
});

describe("atRiskPickups and reasonsOf", () => {
  it("only pickups with a reason; each reason once, in a fixed order", () => {
    const r = (reason: "lost" | "repair") => ({
      reason,
      unit_id: null,
      since: null,
      other_order_id: null,
      short_by_minutes: null,
    });
    const b = board([
      item({ reservation_id: "1", at_risk: [r("lost")] }),
      item({ reservation_id: "2", at_risk: [r("repair"), r("lost")] }),
      item({ reservation_id: "3" }),
      item({
        reservation_id: "4",
        kind: "return",
        state: "out",
        at_risk: [r("lost")],
      }),
    ]);
    const risky = atRiskPickups(b);
    expect(risky.map((i) => i.reservation_id)).toEqual(["1", "2"]);
    expect(reasonsOf(risky)).toEqual(["repair", "lost"]);
  });
});
