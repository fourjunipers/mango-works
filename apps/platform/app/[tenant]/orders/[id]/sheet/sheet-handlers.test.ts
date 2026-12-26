/**
 * Every button, item of the dots and word of the new order page: each calls
 * today's window or action, once, for every state (sheet-samples.ts).
 */
import { describe, expect, it } from "vitest";
import { sheetSamples, type SampleName } from "@/components/order/sheet/sheet-samples";
import { sheetLines, sheetMain, sheetMenu, sheetSum, type SheetInput, type SheetMenuItem } from "@/lib/order-sheet";
import { sheetHandlers, type SheetPage } from "./sheet-handlers";

const names = Object.keys(sheetSamples) as SampleName[];

/** The page's behaviour, writing down what is asked of it. */
function recorder() {
  const calls: unknown[][] = [];
  const says = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
  const page = {
    confirm: says("confirm"),
    reserve: says("reserve"),
    openPickUp: says("pick_up"),
    openTake: says("take"),
    openChange: says("change"),
    openDialog: says("dialog"),
    openAddCustomer: says("add_customer"),
  } as unknown as SheetPage;
  return { calls, page };
}
function wired(input: SheetInput, over: Partial<Parameters<typeof sheetHandlers>[0]> = {}) {
  const { calls, page } = recorder();
  const handlers = sheetHandlers({
    page,
    input,
    booked: !["draft", "held", "canceled", "archived"].includes(input.order.status),
    chargeBikes: 1,
    cancelOrder: () => void calls.push(["cancel_order"]),
    ...over,
  });
  return { calls, handlers };
}

describe("the one button", () => {
  const opens: Partial<Record<SampleName, unknown[]>> = {
    draft: ["reserve"],
    held: ["confirm"],
    reserved: ["pick_up", "r1"],
    reserved_several: ["pick_up", "r1"],
    reserved_paid: ["pick_up", "r1"],
    out: ["change", { kind: "return", rentalId: "r1" }],
    out_due_back: ["change", { kind: "return", rentalId: "r1" }],
    out_monthly: ["take"],
    mixed: ["take"],
    returned_paid_too_much: ["dialog", { kind: "refund" }],
    canceled_paid: ["dialog", { kind: "refund" }],
  };
  it.each(names)("%s: one press, one call", (name) => {
    const main = sheetMain(sheetSamples[name]);
    const { calls, handlers } = wired(sheetSamples[name]);
    if (!main) return;
    handlers.onMain!(main);
    expect(calls).toHaveLength(1);
    if (opens[name]) expect(calls[0]).toEqual(opens[name]);
  });
  it("Keep from the deposit opens the deposit's window on that very charge", () => {
    const input = sheetSamples.returned_deposit;
    const { calls, handlers } = wired(input);
    handlers.onMain!(sheetMain(input)!);
    expect(calls).toEqual([
      ["dialog", { kind: "deposit_settle", rentalId: "", keep: input.order.charges.find((c) => c.id === "s1") }],
    ]);
  });
  it("Give back opens the deposit's window with the amount on the button", () => {
    const { calls, handlers } = wired(sheetSamples.returned_done);
    handlers.onMain!({ action: "give_back", amount: 150_000 });
    expect(calls).toEqual([["dialog", { kind: "deposit_settle", rentalId: "", giveBack: 150_000 }]]);
  });
});

describe("the dots", () => {
  it.each(names)("%s: each item, one call", (name) => {
    for (const item of sheetMenu(sheetSamples[name])) {
      const { calls, handlers } = wired(sheetSamples[name]);
      handlers.onMenu!(item);
      expect(calls, item.action).toHaveLength(1);
    }
  });
  it.each<[SheetMenuItem, unknown[]]>([
    [{ action: "hold" }, ["change", { kind: "hold", rentalId: null }]],
    [{ action: "coupon" }, ["change", { kind: "coupon", rentalId: null }]],
    [{ action: "unreserve" }, ["dialog", { kind: "confirm", step: "unreserve" }]],
    [{ action: "archive" }, ["dialog", { kind: "confirm", step: "archive" }]],
    [{ action: "unarchive" }, ["dialog", { kind: "confirm", step: "unarchive" }]],
    [{ action: "restore" }, ["dialog", { kind: "confirm", step: "restore" }]],
    [{ action: "revert", step: "both" }, ["dialog", { kind: "revert" }]],
    [{ action: "take_payment" }, ["take"]],
    [{ action: "refund" }, ["dialog", { kind: "refund" }]],
    [{ action: "return", rentalId: "r1" }, ["change", { kind: "return", rentalId: "r1" }]],
    [{ action: "return_early", rentalId: "r1" }, ["change", { kind: "return_early", rentalId: "r1" }]],
    [{ action: "give_back", amount: 5 }, ["dialog", { kind: "deposit_settle", rentalId: "", giveBack: 5 }]],
    [{ action: "cancel_order" }, ["cancel_order"]],
  ])("%o", (item, call) => {
    const { calls, handlers } = wired(sheetSamples.out);
    handlers.onMenu!(item);
    expect(calls).toEqual([call]);
  });
});

describe("the words on a line and in the sum", () => {
  it.each(names)("%s: every word of every bike, one call with that bike", (name) => {
    for (const b of sheetLines(sheetSamples[name]).bikes)
      for (const action of [...b.words, ...(b.assign ? (["assign_unit"] as const) : [])]) {
        const { calls, handlers } = wired(sheetSamples[name]);
        handlers.onRentalAction!(b.rental.id, action);
        expect(calls).toEqual([
          action === "pick_up" ? ["pick_up", b.rental.id] : ["change", { kind: action, rentalId: b.rental.id }],
        ]);
      }
  });
  it.each(names)("%s: Take payment is offered only where it opens", (name) => {
    const { handlers } = wired(sheetSamples[name]);
    if (sheetSum(sheetSamples[name]).takePayment) expect(handlers.onTakePayment).toBeDefined();
  });
  it("Keep from the deposit waits until all bikes are back", () => {
    const over = (name: SampleName) => wired(sheetSamples[name]).handlers.onKeepFromDeposit;
    expect(over("out")).toBeUndefined();
    expect(over("mixed")).toBeUndefined();
    expect(over("reserved_paid")).toBeUndefined();
    expect(over("returned_deposit")).toBeDefined();
  });
  it("the pencil: for who may change a price, not on a canceled or an archived order", () => {
    expect(wired(sheetSamples.reserved).handlers.onEditDeposit).toBeDefined();
    expect(wired(sheetSamples.canceled_paid).handlers.onEditDeposit).toBeUndefined();
    expect(wired(sheetSamples.archived).handlers.onEditDeposit).toBeUndefined();
    const { may } = sheetSamples.reserved;
    expect(
      wired({ ...sheetSamples.reserved, may: { ...may, change_price: false } }).handlers.onEditDeposit,
    ).toBeUndefined();
  });
  it("without the right to refund or to keep there is no word for it", () => {
    const input = sheetSamples.returned_paid_too_much;
    const no = wired({ ...input, may: { ...input.may, refund: false, write_off_credit: false } }).handlers;
    expect([no.onRefund, no.onKeep]).toEqual([undefined, undefined]);
  });
  it("an extra charge: added only when a bike went out, removed only on a booked order", () => {
    expect(wired(sheetSamples.out).handlers.onAddCharge).toBeDefined();
    expect(wired(sheetSamples.reserved, { chargeBikes: 0 }).handlers.onAddCharge).toBeUndefined();
    expect(wired(sheetSamples.returned_deposit).handlers.onRemoveCharge).toBeDefined();
    expect(wired(sheetSamples.archived).handlers.onRemoveCharge).toBeUndefined();
  });
});
