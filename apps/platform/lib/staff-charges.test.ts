import { describe, expect, it, vi } from "vitest";
import type { HistoryEntry } from "@/components/order/history-card";
import { returnedOrder } from "./order-view-fixtures";
import type { ChargeView, OrderView } from "./order-view";
import {
  chargeBikes,
  chargeRequest,
  saveUnitCharge,
  withStaffCharges,
  type StaffChargeRow,
  type UnitChargeTarget,
} from "./staff-charges";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("chargeBikes(): the vehicles a charge can be about", () => {
  const at = (h: number) => `2026-12-21T${String(h).padStart(2, "0")}:00:00.000Z`;
  const unit = (n: number) => ({ id: id(n), plate: `P-${n}`, label: null });
  const rental = (r: string, out: number, back: number | null) => ({
    id: r,
    pickedUpAt: at(out),
    returnedAt: back === null ? null : at(back),
  });

  it("one that is out: since the pickup; one that came back: from and to", () => {
    expect(
      chargeBikes(
        [
          { rental_id: "b", state: "returned", swapped_at: null, unit: unit(2), name: "Two" },
          { rental_id: "a", state: "out", swapped_at: null, unit: unit(1), name: "One" },
        ],
        [rental("a", 9, null), rental("b", 8, 12)],
      ),
    ).toEqual([
      { unitId: id(2), plate: "P-2", name: "Two", from: at(8), to: at(12) },
      { unitId: id(1), plate: "P-1", name: "One", from: at(9), to: null },
    ]);
  });

  it("after two swaps all three, each with its own time, whatever the order they were read in", () => {
    expect(
      chargeBikes(
        [
          { rental_id: "a", state: "out", swapped_at: null, unit: unit(3), name: "C" },
          { rental_id: "a", state: "returned", swapped_at: at(12), unit: unit(2), name: "B" },
          { rental_id: "a", state: "returned", swapped_at: at(10), unit: unit(1), name: "A" },
        ],
        [rental("a", 8, null)],
      ).map((b) => [b.plate, b.from, b.to]),
    ).toEqual([
      ["P-1", at(8), at(10)],
      ["P-2", at(10), at(12)],
      ["P-3", at(12), null],
    ]);
  });

  it("one vehicle on two rentals is listed once: the one out, else the one that came back last", () => {
    const twice = (second: string) => [
      { rental_id: "a", state: "returned", swapped_at: null, unit: unit(1), name: "A" },
      { rental_id: "b", state: second, swapped_at: null, unit: unit(1), name: "A" },
    ];
    for (const rentals of [
      [rental("a", 8, 9), rental("b", 10, 11)],
      [rental("b", 10, 11), rental("a", 8, 9)],
    ])
      expect(chargeBikes(twice("returned"), rentals).map((b) => [b.from, b.to])).toEqual([
        [at(10), at(11)],
      ]);
    expect(
      chargeBikes(twice("out"), [rental("b", 10, null), rental("a", 8, 9)]).map((b) => b.to),
    ).toEqual([null]);
  });

  it("no unit, no choice; a vehicle with no plate goes by its label", () => {
    expect(
      chargeBikes(
        [
          { rental_id: "a", state: "out", swapped_at: null, unit: null, name: "A" },
          {
            rental_id: "a",
            state: "out",
            swapped_at: null,
            unit: { id: id(4), plate: null, label: "Blue one" },
            name: "A",
          },
        ],
        [rental("a", 8, null)],
      ).map((b) => b.plate),
    ).toEqual(["Blue one"]);
  });
});

describe("withStaffCharges(): what was typed, beside each charge", () => {
  const charge = (n: number, status: ChargeView["status"]): ChargeView => ({
    id: id(n),
    kind: "staff_charge",
    name: { kind: "staff_charge" },
    dueAt: "2026-12-21T09:00:00Z",
    total: 80_000,
    status,
  });
  const row = (n: number, more: Partial<StaffChargeRow> = {}): StaffChargeRow => ({
    charge_id: id(n),
    reason: "damage",
    note: "Left mirror",
    created_at: "2026-12-21T09:00:00Z",
    voided_at: null,
    void_reason: null,
    plate: "P-1",
    ...more,
  });
  const event = (name: string, n: number, by: string | null): HistoryEntry => ({
    at: "2026-12-21T09:00:00Z",
    event: name,
    by,
    detail: { charge_id: id(n), reason: "damage", amount: 80_000 },
  });
  const due = { kind: "due", dueAt: "2026-12-21T09:00:00Z", when: "today", left: null } as const;
  const order: OrderView = {
    ...returnedOrder,
    charges: [...returnedOrder.charges, charge(1, due), charge(2, { kind: "void" })],
  };

  it("the reason, plate, note and who added it (from History, by the charge); the rest of the order is as it was", () => {
    const got = withStaffCharges(
      order,
      [row(1), row(2, { voided_at: "2026-12-21T10:00:00Z", void_reason: "Typed twice" })],
      [
        event("add_staff_charge", 2, "Ploy"),
        event("add_staff_charge", 1, "Korn"),
        event("void_staff_charge", 2, null),
      ],
    );
    expect(got.charges.slice(0, -2)).toEqual(order.charges.slice(0, -2));
    expect(got.charges.at(-2)).toEqual({
      ...order.charges.at(-2),
      staff: {
        reason: "damage",
        note: "Left mirror",
        plate: "P-1",
        by: "Korn",
        at: "2026-12-21T09:00:00Z",
        removed: null,
      },
    });
    // Somebody with no name: "", said as "No name yet".
    expect(got.charges.at(-1)?.staff).toMatchObject({
      by: "Ploy",
      removed: { by: "", why: "Typed twice" },
    });
  });

  it("whether it counts is the charge's status alone: void with a canceled order is not 'removed'; open is never 'removed'", () => {
    const got = withStaffCharges(
      order,
      [row(1, { voided_at: "2026-12-21T10:00:00Z", void_reason: "x" }), row(2)],
      [],
    );
    expect(got.charges.slice(-2).map((c) => [c.status.kind, c.staff?.removed])).toEqual([
      ["due", null],
      ["void", null],
    ]);
  });
});

describe("chargeRequest(): what is sent", () => {
  const typed = {
    unitId: id(1),
    reason: "fuel" as const,
    amount: 5_000,
    note: null,
    idempotencyKey: id(2),
  };
  it("the function's own keys, and nothing the browser adds", () => {
    expect(chargeRequest({ ...typed, tax: 7 } as never)).toEqual({
      unit_id: id(1),
      reason: "fuel",
      amount: 5_000,
      note: null,
      idempotency_key: id(2),
    });
  });
  it.each([
    ["no vehicle", { unitId: "" }],
    ["an unknown reason", { reason: "tip" }],
    ["zero", { amount: 0 }],
    ["below zero", { amount: -1 }],
    ["part of a satang", { amount: 1.5 }],
    ["text for an amount", { amount: "5000" }],
    ["a note too long", { note: "x".repeat(501) }],
    ["no key", { idempotencyKey: "" }],
  ])("%s: nothing is sent", (_, wrong) => {
    expect(chargeRequest({ ...typed, ...wrong } as never)).toBeNull();
  });
});

describe("saveUnitCharge(): one press of the mechanic's Save", () => {
  const next: UnitChargeTarget = {
    ok: true,
    state: "out",
    since: "2026-12-23T09:00:00Z",
    handover_id: id(9),
  };
  const refusedWith = (reason: string) => ({
    ok: false as const,
    refusal: { ok: false as const, reason },
  });

  it("the vehicle changed hands: the new hand-over is read, and nothing is sent again by itself", async () => {
    const save = vi.fn(async () => refusedWith("handover_changed"));
    const read = vi.fn(async () => next);
    expect(await saveUnitCharge(save, read)).toEqual({
      answer: refusedWith("handover_changed"),
      target: next,
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each(["no_answer", "try_again", "note_needed", "ask_owner_or_manager"])(
    "%s: the hand-over shown stays",
    async (reason) => {
      const read = vi.fn(async () => next);
      expect(await saveUnitCharge(async () => refusedWith(reason), read)).toEqual({
        answer: refusedWith(reason),
      });
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("saved: nothing more is read", async () => {
    const read = vi.fn(async () => next);
    expect(await saveUnitCharge(async () => ({ ok: true as const }), read)).toEqual({
      answer: { ok: true },
    });
    expect(read).not.toHaveBeenCalled();
  });
});
