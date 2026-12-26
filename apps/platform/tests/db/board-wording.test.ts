/**
 * The Today board's words for a late return, from the database's own
 * answers (review of PR 109, stage 10). overdue_alerts() lists vehicles
 * only, so a late bike's helmet has no alert of its own; the board gives it
 * the alert of the same order with the same end (lib/today-board.ts
 * latenessOf()), and never calls a rental days late "within the grace".
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, type TestTenant } from "./helpers";
import { answer, minutes, order, pickUpEnded, vehicle } from "./order-status";
import { gear } from "./rental-changes";
import { todayBoard } from "./order-reads";
import { boardItems, type Lateness, type TodayBoard } from "@/lib/today-board";
import type { OverdueAlert } from "@/lib/overdue-alerts";

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("board-words", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 90_000);
afterAll(async () => {
  await deleteTenant(shop);
});

const DAY = 24 * 60;
const said = (late: Lateness) =>
  late === null
    ? "-"
    : typeof late === "object"
      ? `${late.days} days late`
      : late;

describe("a late bike and its helmet", () => {
  it("picked up, three days past the end: both say the same days late", async () => {
    const bike = await vehicle(shop);
    const helmet = await gear(shop);
    const from = minutes(-4 * DAY);
    const to = minutes(-3 * DAY);
    const booked = await order(shop, [
      { product: bike.id, from, to, unit: bike.units[0] },
      { product: helmet, from, to, parent: 0, type: "gear" },
    ]);
    expect(
      (await answer(pickUpEnded(shop.members.staff.db, shop, booked.orderId))).ok,
    ).toBe(true);

    const owner = shop.members.owner.db;
    const board = (await todayBoard(owner, shop)) as unknown as TodayBoard;
    const alerts = await owner.rpc("overdue_alerts", { p_tenant_id: shop.id });
    expect(alerts.error).toBeNull();
    const listed = alerts.data as unknown as OverdueAlert[];
    // The read lists the bike only: the helmet's words must come from it.
    expect(listed.filter((a) => a.order_id === booked.orderId)).toHaveLength(1);

    const mine = board.items.filter((i) => i.order_id === booked.orderId);
    expect(mine.map((i) => [i.product_type, i.tab, i.kind]).sort()).toEqual([
      ["gear", "late", "return"],
      ["vehicle", "late", "return"],
    ]);
    const worded = boardItems(
      { ...board, items: mine },
      listed,
      "s",
      {
        title: ({ product }) => product,
        when: (_item, late) => said(late),
        who: () => "",
      },
      { now: new Date() },
    ).map((i) => i.when);
    // Counted from the end plus the order's grace, 0 by default since
    // charge rules CR2 (it was 60 minutes, which made this 2).
    expect(worded).toEqual(["3 days late", "3 days late"]);
  });
});
