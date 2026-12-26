/** What the order page shows of an undone payment, and what "Undo" is offered on. */
import { describe, expect, it } from "vitest";
import type { LedgerRow } from "./order-page";
import type { PaymentEntry } from "./order-view";
import { undoableFrom, withUndone } from "./undo-payment";

const at = "2026-12-25T07:02:00Z";
const entry = (id: string, kind: PaymentEntry["kind"] = "payment"): PaymentEntry => ({
  id, kind, method: "cash", amount: 500_000, receivedAt: at, recordedBy: "", vat: null,
});
const row = (id: string, more: Partial<LedgerRow> = {}): LedgerRow => ({
  id, kind: "payment", method: "cash", amount: 500_000,
  deposit_source_id: null, refunds_payment_id: null, received_at: at, ...more,
});

describe("withUndone()", () => {
  it("an undone payment stays, marked; the row that undid it goes", () => {
    const shown = withUndone(
      [entry("p1"), entry("r1", "refund"), entry("p2")],
      [row("p1"), row("r1", { kind: "refund", refunds_payment_id: "p1", typed_wrong: true }), row("p2")],
    );
    expect(shown.map((e) => [e.id, e.undone ?? false])).toEqual([["p1", true], ["p2", false]]);
  });
  it("an ordinary refund stays, and marks nothing", () => {
    const entries = [entry("p1"), entry("r1", "refund")];
    const rows = [row("p1"), row("r1", { kind: "refund", refunds_payment_id: "p1", typed_wrong: false })];
    expect(withUndone(entries, rows)).toEqual(entries);
  });
  it("an undone deposit marks no payment", () => {
    const rows = [row("d1", { kind: "deposit_in" }), row("o1", { kind: "deposit_out", deposit_source_id: "d1", typed_wrong: true })];
    expect(withUndone([entry("p1")], rows)).toEqual([entry("p1")]);
  });
});

describe("undoableFrom()", () => {
  it("reads the database's list", () => {
    expect(
      undoableFrom({
        ok: true,
        payments: [{ payment_id: "p1", kind: "deposit_in", method: "transfer", amount: 200_000, received_at: at, has_paper: true }],
      }),
    ).toEqual([{ id: "p1", kind: "deposit_in", method: "transfer", amount: 200_000, receivedAt: at, hasPaper: true }]);
  });
  it("a refusal or nothing: none", () => {
    expect(undoableFrom({ ok: false, reason: "not_allowed" })).toEqual([]);
    expect(undoableFrom(null)).toEqual([]);
  });
});
